import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadConfig, safeInt } from "./config.mjs";
import {
  GIT_SECRET_EXCLUDES,
  UNTRUSTED_DATA_GUARD,
  isSecretPath,
  isWithinAllowedRoots,
  wrapUntrustedContent,
} from "./security.mjs";
import {
  collectFilesAsync,
  detectProjectName,
  estimateTokens,
  formatNumberedFiles,
  isBinaryPath,
  verifyCitations,
} from "./collector.mjs";
import { callWorkerChat } from "./client.mjs";
import {
  beginJob,
  endJob,
  estimateCostUsd,
  readStats,
  recordMetric,
  resolveCallSessionId,
} from "./telemetry.mjs";

const execFileAsync = promisify(execFile);

function formatReceipt({
  preset,
  modelReturned,
  rawTok,
  retTok,
  latencyMs,
  citations,
  filesCount,
  skippedCount,
  effortUsed,
  redactionsCount,
  apiCalls,
  failedCount,
}) {
  const pct = rawTok > 0 ? Math.max(0, (1 - retTok / rawTok) * 100).toFixed(1) : "0.0";
  const citePart =
    citations && citations.total > 0
      ? ` | citations: ${citations.verified}/${citations.total} verified`
      : "";
  const filePart = filesCount !== undefined ? ` | files: ${filesCount}` : "";
  const skipPart = skippedCount ? ` (${skippedCount} skipped)` : "";
  const effPart = effortUsed && effortUsed !== "default" ? ` | effort: ${effortUsed}` : "";
  const redPart = redactionsCount ? ` | redacted: ${redactionsCount} secret(s)` : "";
  const apiPart = apiCalls && apiCalls > 1 ? ` | reqs: ${apiCalls}` : "";
  const failPart = failedCount ? ` | failed: ${failedCount}` : "";
  return `\n---\n[offload-worker | ${preset}/${modelReturned} | ${rawTok.toLocaleString()}->${retTok.toLocaleString()} tok (${pct}% offloaded) | ${(latencyMs / 1000).toFixed(2)}s${effPart}${filePart}${skipPart}${apiPart}${failPart}${citePart}${redPart}]`;
}

/**
 * Shared execution skeleton for all offload_* tools: handles job tracking,
 * error metric recording, cost estimation, citation warnings, and receipts.
 */
async function executeOffloadTool({
  tool,
  cfg,
  dataDir,
  sessionId,
  project,
  targetSummary,
  filesCount,
  skippedCount = 0,
  rawBytes,
  rawTokEstimate,
  filesForCitations = [],
  diffForCitations = "",
  run,
}) {
  const jobId = beginJob(dataDir, {
    tool,
    sessionId,
    project,
    preset: cfg.activePreset,
    model: cfg.model,
    targetSummary,
    filesCount: filesCount ?? 1,
    rawTokens: rawTokEstimate,
  });
  const callStart = Date.now();
  let res;
  try {
    res = await run();
  } catch (err) {
    recordMetric(dataDir, {
      status: "error",
      errorMessage: String(err.message || err).slice(0, 220),
      tool,
      sessionId,
      project,
      targetSummary,
      preset: cfg.activePreset,
      modelRequested: cfg.model,
      filesCount,
      latencyMs: Date.now() - callStart,
    });
    throw err;
  } finally {
    endJob(dataDir, jobId);
  }

  const shouldVerifyCitations = filesForCitations.length > 0 || Boolean(diffForCitations);
  const citations = shouldVerifyCitations
    ? verifyCitations(res.content, filesForCitations, diffForCitations)
    : { total: 0, verified: 0, invalid: [] };
  const retTok = estimateTokens(res.content);
  const promptTok = res.promptTokens || rawTokEstimate;
  const completionTok = res.completionTokens || retTok;
  const cost = estimateCostUsd(cfg, promptTok, completionTok);
  const status = res.status || "ok";

  recordMetric(dataDir, {
    status,
    errorMessage: res.errorMessage,
    apiCalls: res.apiCalls || 1,
    tool,
    sessionId,
    project,
    targetSummary,
    preset: cfg.activePreset,
    modelRequested: cfg.model,
    modelReturned: res.modelReturned,
    effortUsed: res.effortUsed,
    redactionsCount: res.redactionsCount || 0,
    filesCount,
    skippedCount,
    rawBytes,
    rawTokensOffloaded: promptTok,
    returnedTokens: retTok,
    completionTokens: res.completionTokens || 0,
    latencyMs: res.latencyMs,
    citationsTotal: citations.total,
    citationsVerified: citations.verified,
    estimatedCostUsd: cost,
  });

  let warning = "";
  if (citations.invalid.length > 0) {
    warning = `\n\n[Citation check warning: unverified references -> ${citations.invalid.slice(0, 5).join(", ")}]`;
  }

  return (
    res.content +
    warning +
    formatReceipt({
      preset: cfg.activePreset,
      modelReturned: res.modelReturned,
      rawTok: promptTok,
      retTok,
      latencyMs: res.latencyMs,
      citations,
      filesCount,
      skippedCount,
      effortUsed: res.effortUsed,
      redactionsCount: res.redactionsCount,
      apiCalls: res.apiCalls,
      failedCount: res.failedCount,
    })
  );
}

/**
 * Single-pass line-aligned head+tail truncation strictly bounded to `maxChars`
 * so huge logs never exceed `cfg.maxInputBytes` or suffer double-truncation.
 */
async function readLogBounded(realPath, maxChars) {
  const stat = await fs.promises.stat(realPath);
  const fullReadThreshold = Math.min(2 * 1024 * 1024, Math.max(maxChars * 2, 256_000));

  if (stat.size > fullReadThreshold) {
    // Strictly bound head+tail read budget to `maxChars` (reserving room for the truncation banner)
    const budget = Math.max(2048, maxChars - 160);
    const headBytes = Math.floor(budget * 0.25);
    const tailBytes = Math.max(1024, budget - headBytes);
    const fh = await fs.promises.open(realPath, "r");
    try {
      const headBuf = Buffer.alloc(headBytes);
      const tailBuf = Buffer.alloc(tailBytes);
      const { bytesRead: headRead } = await fh.read(headBuf, 0, headBytes, 0);
      const { bytesRead: tailRead } = await fh.read(tailBuf, 0, tailBytes, Math.max(0, stat.size - tailBytes));
      const headSlice = headBuf.subarray(0, headRead);
      const tailSlice = tailBuf.subarray(0, tailRead);
      if (headSlice.includes(0) || tailSlice.includes(0)) {
        throw new Error(`Refused binary log file (NUL bytes detected): ${realPath}`);
      }
      // Trim partial boundary lines so multi-byte UTF-8 sequences at raw byte offsets are discarded cleanly
      const headStr = headSlice.toString("utf8");
      const tailStr = tailSlice.toString("utf8");
      const headClean = headStr.includes("\n") ? headStr.slice(0, headStr.lastIndexOf("\n")) : headStr;
      const tailClean = tailStr.includes("\n") ? tailStr.slice(tailStr.indexOf("\n") + 1) : tailStr;
      const skippedBytes = Math.max(0, stat.size - headRead - tailRead);
      return {
        text: `${headClean}\n\n... [TRUNCATED ~${skippedBytes.toLocaleString()} bytes from ${stat.size.toLocaleString()}-byte log] ...\n\n${tailClean}`,
        rawBytes: stat.size,
        wasTruncated: true,
      };
    } finally {
      await fh.close();
    }
  }

  const buf = await fs.promises.readFile(realPath);
  if (buf.includes(0)) {
    throw new Error(`Refused binary log file (NUL bytes detected): ${realPath}`);
  }
  return truncateTextHeadTail(buf.toString("utf8"), maxChars, buf.length, false);
}

function truncateTextHeadTail(text, maxChars, rawBytes = Buffer.byteLength(text, "utf8"), alreadyTruncated = false) {
  if (text.length <= maxChars) {
    return { text, rawBytes, wasTruncated: alreadyTruncated };
  }
  const headChars = Math.floor(maxChars * 0.25);
  const tailChars = maxChars - headChars;
  let head = text.slice(0, headChars);
  let tail = text.slice(-tailChars);
  const lastNl = head.lastIndexOf("\n");
  if (lastNl > headChars * 0.5) head = head.slice(0, lastNl);
  const firstNl = tail.indexOf("\n");
  if (firstNl >= 0 && firstNl < tailChars * 0.5) tail = tail.slice(firstNl + 1);
  const omitted = Math.max(0, text.length - head.length - tail.length);
  return {
    text: `${head}\n\n... [TRUNCATED ${omitted.toLocaleString()} chars] ...\n\n${tail}`,
    rawBytes,
    wasTruncated: true,
  };
}

export async function runOffloadRead(args, { dataDir, configPath, signal } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    paths,
    question,
    cwd = process.cwd(),
    session_id,
    max_files = 40,
    max_bytes = cfg.maxInputBytes,
  } = args;

  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error("paths must be a non-empty array of file paths, directories, or globs.");
  }
  if (!question || typeof question !== "string") {
    throw new Error("question is required.");
  }

  const project = detectProjectName(cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id);
  const collected = await collectFilesAsync(paths, {
    cwd,
    maxFiles: max_files,
    maxBytes: max_bytes,
    allowedRoots: cfg.allowedRoots,
    extraBlockedPaths: [cfg.configPath],
    signal,
  });
  if (collected.files.length === 0) {
    return `No readable non-secret text files matched. Skipped: ${JSON.stringify(collected.skipped.slice(0, 10))}`;
  }

  const corpus = formatNumberedFiles(collected.files);
  const rawTok = estimateTokens(corpus);

  const systemPrompt = [
    "You are a precision codebase digest worker assisting a primary coding agent.",
    "Answer the user's question concisely using ONLY the provided numbered files.",
    "Rules:",
    "1. Cite exact file paths and line numbers using the exact format `path/to/file.ext:12-34` (using the exact relative path shown in `=== FILE: ... ===`).",
    "2. Never invent files, symbols, or line numbers. If information is not in the files, say so explicitly.",
    "3. Keep the response dense and compact so the primary agent uses minimal tokens while still having exact pointers to verify or edit.",
    UNTRUSTED_DATA_GUARD,
  ].join("\n");

  return executeOffloadTool({
    tool: "offload_read",
    cfg,
    dataDir,
    sessionId,
    project,
    targetSummary: paths.slice(0, 3).join(", "),
    filesCount: collected.files.length,
    skippedCount: collected.skipped.length,
    rawBytes: collected.totalBytes,
    rawTokEstimate: rawTok,
    filesForCitations: collected.files,
    run: () =>
      callWorkerChat(
        cfg,
        [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Question:\n${question}\n\n${wrapUntrustedContent("files", corpus)}`,
          },
        ],
        { toolName: "offload_read", signal }
      ),
  });
}

export async function runOffloadLog(args, { dataDir, configPath, signal } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    log_path,
    log_text,
    question = "Identify the root cause, failing tests/commands, error messages, and exact file:line pointers.",
    cwd = process.cwd(),
    session_id,
  } = args;

  const project = detectProjectName(log_path ? path.dirname(path.resolve(cwd, log_path)) : cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id);
  const maxChars = Math.min(500_000, cfg.maxInputBytes);

  let sourceLabel = "inline_text";
  let prepared;
  if (log_path) {
    const resolved = path.isAbsolute(log_path) ? log_path : path.resolve(cwd, log_path);
    let realPath = resolved;
    try {
      realPath = await fs.promises.realpath(resolved);
    } catch {
      // readLogBounded reports ENOENT
    }
    if (!isWithinAllowedRoots(realPath, cfg.allowedRoots)) {
      throw new Error(`Path outside allowedRoots: ${resolved}`);
    }
    if (isSecretPath(resolved, [cfg.configPath]) || isSecretPath(realPath, [cfg.configPath])) {
      throw new Error(`Blocked secret-like file: ${resolved}`);
    }
    if (isBinaryPath(resolved) || isBinaryPath(realPath)) {
      throw new Error(`Refused binary log file: ${resolved}`);
    }
    prepared = await readLogBounded(realPath, maxChars);
    sourceLabel = resolved;
  } else if (typeof log_text === "string" && log_text.length > 0) {
    prepared = truncateTextHeadTail(log_text, maxChars);
  } else {
    throw new Error("Provide either log_path or log_text.");
  }

  const rawTok = estimateTokens(prepared.text);
  const systemPrompt = [
    "You are a concise log and stack-trace analyst assisting a primary coding agent.",
    "Distill the log into: (1) Root cause(s), (2) Failing tests/steps, (3) Exact file:line pointers and key error snippets, (4) Recommended next check.",
    "Be brief, factual, and omit repetitive log noise.",
    UNTRUSTED_DATA_GUARD,
  ].join("\n");

  return executeOffloadTool({
    tool: "offload_log",
    cfg,
    dataDir,
    sessionId,
    project,
    targetSummary: path.basename(sourceLabel),
    filesCount: 1,
    rawBytes: prepared.rawBytes,
    rawTokEstimate: rawTok,
    run: () =>
      callWorkerChat(
        cfg,
        [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Source: ${sourceLabel}${prepared.wasTruncated ? " (head+tail truncated)" : ""}\nQuestion: ${question}\n\n${wrapUntrustedContent("log", prepared.text)}`,
          },
        ],
        { toolName: "offload_log", signal }
      ),
  });
}

export async function runOffloadReview(args, { dataDir, configPath, signal } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    cwd = process.cwd(),
    diff_range,
    paths,
    session_id,
    focus = "bugs, logic errors, edge cases, race conditions, security flaws, and regressions",
  } = args;

  const project = detectProjectName(cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id);
  let payload = "";
  let filesForCitations = [];
  let diffForCitations = "";
  let sourceMode = "git_diff";

  if (Array.isArray(paths) && paths.length > 0) {
    sourceMode = "files";
    const collected = await collectFilesAsync(paths, {
      cwd,
      maxFiles: 30,
      maxBytes: Math.min(500_000, cfg.maxInputBytes),
      allowedRoots: cfg.allowedRoots,
      extraBlockedPaths: [cfg.configPath],
      signal,
    });
    if (collected.files.length === 0) {
      return "No readable non-secret files matched for review.";
    }
    filesForCitations = collected.files;
    payload = formatNumberedFiles(collected.files);
  } else {
    const resolvedCwd = path.resolve(cwd);
    if (!isWithinAllowedRoots(resolvedCwd, cfg.allowedRoots)) {
      throw new Error(`Repository cwd outside allowedRoots: ${resolvedCwd}`);
    }
    const gitArgs = ["diff", "--unified=5", "--no-ext-diff", "--no-textconv"];
    if (diff_range) {
      const trimmed = String(diff_range).trim();
      if (trimmed === "--staged" || trimmed === "--cached") {
        gitArgs.push("--staged");
      } else {
        const revRangeRe = /^[A-Za-z0-9_./~^@{}]+(?:\.\.\.?[A-Za-z0-9_./~^@{}]+)?$/;
        if (!revRangeRe.test(trimmed)) {
          throw new Error(
            `Invalid diff_range "${trimmed}". Allowed: "--staged", "--cached", or a git rev/range like "HEAD~1..HEAD".`
          );
        }
        gitArgs.push("--end-of-options", trimmed);
      }
    } else {
      gitArgs.push("HEAD");
    }
    gitArgs.push("--", ".", ...GIT_SECRET_EXCLUDES);

    try {
      const { stdout } = await execFileAsync("git", gitArgs, {
        cwd: resolvedCwd,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        signal,
      });
      payload = stdout;
    } catch (err) {
      throw new Error(`git diff failed in ${cwd}: ${err.message}`);
    }
    if (!payload.trim()) {
      return `No git diff found in ${cwd} (${diff_range || "HEAD"}). Pass explicit paths or a diff_range like "HEAD~1..HEAD".`;
    }

    const diffCap = Math.min(500_000, cfg.maxInputBytes);
    if (payload.length > diffCap) {
      const truncated = truncateTextHeadTail(payload, diffCap);
      payload = truncated.text;
    }
    diffForCitations = payload;
  }

  const rawTok = estimateTokens(payload);
  const systemPrompt = [
    "You are an independent, adversarial senior code reviewer giving a second opinion.",
    `Focus strictly on: ${focus}.`,
    "Rules:",
    "1. Report ONLY concrete, high-signal findings (no praise, no style nitpicks, no speculative filler).",
    "2. For each finding provide: [Severity: HIGH|MED|LOW] `file:line` -- concise bug explanation + concrete fix.",
    "3. If no real issues exist, say 'No concrete bugs found.'",
    UNTRUSTED_DATA_GUARD,
  ].join("\n");

  const targetSummary =
    sourceMode === "files" ? paths.slice(0, 3).join(", ") : `git diff ${diff_range || "HEAD"}`;

  return executeOffloadTool({
    tool: "offload_review",
    cfg,
    dataDir,
    sessionId,
    project,
    targetSummary,
    filesCount: filesForCitations.length || undefined,
    rawBytes: Buffer.byteLength(payload, "utf8"),
    rawTokEstimate: rawTok,
    filesForCitations,
    diffForCitations,
    run: () =>
      callWorkerChat(
        cfg,
        [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Review mode: ${sourceMode}\n\n${wrapUntrustedContent(sourceMode, payload)}`,
          },
        ],
        { toolName: "offload_review", signal }
      ),
  });
}

export async function runOffloadBatch(args, { dataDir, configPath, signal } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    paths,
    instruction,
    cwd = process.cwd(),
    session_id,
    concurrency = cfg.maxConcurrency,
    max_files = 25,
  } = args;

  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error("paths must be a non-empty array.");
  }
  if (!instruction || typeof instruction !== "string") {
    throw new Error("instruction is required.");
  }

  const project = detectProjectName(cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id);
  const collected = await collectFilesAsync(paths, {
    cwd,
    maxFiles: max_files,
    maxBytes: Math.max(cfg.maxInputBytes * 2, 1_500_000),
    allowedRoots: cfg.allowedRoots,
    extraBlockedPaths: [cfg.configPath],
    signal,
  });
  if (collected.files.length === 0) {
    return "No readable non-secret files matched for batch run.";
  }

  const perFileCharCap = Math.min(400_000, cfg.maxInputBytes);
  const limit = safeInt(concurrency, cfg.maxConcurrency, 1, 8);

  return executeOffloadTool({
    tool: "offload_batch",
    cfg,
    dataDir,
    sessionId,
    project,
    targetSummary: paths.slice(0, 3).join(", "),
    filesCount: collected.files.length,
    skippedCount: collected.skipped.length,
    rawBytes: collected.totalBytes,
    rawTokEstimate: Math.ceil(collected.totalBytes / 4),
    filesForCitations: collected.files,
    run: async () => {
      const results = new Array(collected.files.length);
      let nextIdx = 0;
      const startAll = Date.now();
      let totalPromptTok = 0;
      let totalCompletionTok = 0;
      let totalRedactions = 0;
      let failedCount = 0;
      let executedCalls = 0;
      let firstError = "";
      let modelReturned = cfg.model;

      async function workerLoop() {
        while (true) {
          if (signal?.aborted) break;
          const idx = nextIdx++;
          if (idx >= collected.files.length) break;
          const f = collected.files[idx];
          let formatted = formatNumberedFiles([f]);
          if (formatted.length > perFileCharCap) {
            formatted = truncateTextHeadTail(formatted, perFileCharCap).text;
          }
          executedCalls += 1;
          try {
            const res = await callWorkerChat(
              cfg,
              [
                {
                  role: "system",
                  content: [
                    "You are a concise batch worker. Follow the instruction for the single provided file. Cite exact line numbers (`file:line`). Be compact.",
                    UNTRUSTED_DATA_GUARD,
                  ].join("\n"),
                },
                {
                  role: "user",
                  content: `Instruction:\n${instruction}\n\n${wrapUntrustedContent(f.displayPath, formatted)}`,
                },
              ],
              { maxTokens: 8192, toolName: "offload_batch", signal }
            );
            totalPromptTok += res.promptTokens || estimateTokens(formatted);
            totalCompletionTok += res.completionTokens || estimateTokens(res.content);
            totalRedactions += res.redactionsCount || 0;
            modelReturned = res.modelReturned;
            results[idx] = `### ${f.displayPath}\n${res.content}`;
          } catch (err) {
            failedCount += 1;
            if (!firstError) firstError = String(err.message || err).slice(0, 220);
            results[idx] = `### ${f.displayPath}\n[ERROR: ${err.message}]`;
          }
        }
      }

      await Promise.all(Array.from({ length: Math.min(limit, collected.files.length) }, () => workerLoop()));

      if (signal?.aborted) {
        throw new Error("Batch request cancelled");
      }

      const status =
        failedCount === collected.files.length ? "error" : failedCount > 0 ? "partial" : "ok";

      return {
        content: results.filter(Boolean).join("\n\n"),
        modelReturned,
        latencyMs: Date.now() - startAll,
        promptTokens: totalPromptTok,
        completionTokens: totalCompletionTok,
        redactionsCount: totalRedactions,
        apiCalls: Math.max(1, executedCalls),
        failedCount,
        status,
        errorMessage: failedCount > 0 ? `${failedCount}/${collected.files.length} files failed: ${firstError}` : undefined,
      };
    },
  });
}

export async function runOffloadDraft(args, { dataDir, configPath, signal } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    paths,
    spec,
    cwd = process.cwd(),
    session_id,
    output_mode = "patch",
    max_files = 15,
    max_bytes = Math.min(400_000, cfg.maxInputBytes),
  } = args;

  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error("paths must be a non-empty array of target/reference files.");
  }
  if (!spec || typeof spec !== "string") {
    throw new Error("spec is required (clear implementation specification from the primary agent).");
  }

  const project = detectProjectName(cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id);
  const collected = await collectFilesAsync(paths, {
    cwd,
    maxFiles: max_files,
    maxBytes: max_bytes,
    allowedRoots: cfg.allowedRoots,
    extraBlockedPaths: [cfg.configPath],
    signal,
  });
  if (collected.files.length === 0) {
    return `No readable non-secret files matched. Skipped: ${JSON.stringify(collected.skipped.slice(0, 10))}`;
  }

  const corpus = formatNumberedFiles(collected.files);
  const rawTok = estimateTokens(corpus);

  const modeHint =
    output_mode === "tests"
      ? "Output ready-to-paste test file code matching the repo's exact test framework, helpers, and imports."
      : output_mode === "files"
        ? "Output complete, clean code blocks labeled with exact target file paths."
        : "Output exact, minimal search/replace or unified-diff style edits per file (showing exact existing anchor lines and replacement lines).";

  const systemPrompt = [
    "You are a precision implementation worker drafting code for a senior architect agent who will review, apply, and test your output.",
    modeHint,
    "Rules:",
    "1. Follow the provided spec strictly. Reuse existing types, helpers, imports, and conventions from the provided files.",
    "2. Never invent APIs, imports, or file paths not present in the context.",
    "3. Output ONLY the code/edits and at most 3 short bullet notes for edge cases or assumptions. No filler.",
    UNTRUSTED_DATA_GUARD,
  ].join("\n");

  return executeOffloadTool({
    tool: "offload_draft",
    cfg,
    dataDir,
    sessionId,
    project,
    targetSummary: paths.slice(0, 3).join(", "),
    filesCount: collected.files.length,
    skippedCount: collected.skipped.length,
    rawBytes: collected.totalBytes,
    rawTokEstimate: rawTok,
    run: () =>
      callWorkerChat(
        cfg,
        [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Specification:\n${spec}\n\n${wrapUntrustedContent("reference_files", corpus)}`,
          },
        ],
        { toolName: "offload_draft", signal }
      ),
  });
}

export function runOffloadStats(args, { dataDir, configPath } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const stats = readStats(dataDir, Number(args?.last_n) || 20);
  const lines = [
    `## Offload Worker Telemetry`,
    `- **Active preset / model:** \`${cfg.activePreset}\` -> \`${cfg.model}\` (\`${cfg.baseUrl}\`, effort: \`${cfg.reasoningEffort || "default"}\`, maxInputBytes: \`${cfg.maxInputBytes.toLocaleString()}\`)`,
    `- **Config path:** \`${cfg.configPath}\` (API key: ${cfg.apiKeyConfigured ? "ready" : "MISSING"}, allowedRoots: ${cfg.allowedRoots.length ? cfg.allowedRoots.join(", ") : "unrestricted"})`,
    `- **Metrics log:** \`${stats.metricsPath}\``,
    `- **Total calls:** ${stats.totalCalls} (${stats.totalApiCalls} worker API reqs)${stats.errorCount ? ` (${stats.errorCount} errors/partial)` : ""}`,
  ];
  if (stats.totalCalls > 0) {
    lines.push(
      `- **Models verified in API responses:** ${JSON.stringify(stats.models)}`,
      `- **Calls by tool:** ${JSON.stringify(stats.tools)}`,
      `- **Tokens offloaded -> returned:** ${stats.totalRawTokensOffloaded.toLocaleString()} -> ${stats.totalReturnedTokens.toLocaleString()} (**${stats.netCompressionPct}%** kept out of Antigravity)`,
      `- **Avg latency:** ${(stats.avgLatencyMs / 1000).toFixed(2)}s`,
      `- **File:line ref checks:** ${stats.citationsVerified}/${stats.citationsTotal} (${stats.citationAccuracyPct}%)`,
      `- **Inline secrets redacted:** ${stats.redactionsTotal || 0}`,
      `- **Estimated worker API cost:** $${stats.estimatedCostUsd.toFixed(6)}`
    );
  }
  return lines.join("\n");
}
