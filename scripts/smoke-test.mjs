#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  collectFiles,
  isSecretPath,
  isAllowedBaseUrl,
  redactSecrets,
  resolveReasoningEffort,
  verifyCitations,
  beginJob,
  endJob,
  readActiveJobs,
  recordMetric,
  getMonitorSnapshot,
  computeRateUsage,
  callWorkerChat,
  runOffloadRead,
  runOffloadLog,
  runOffloadReview,
  runOffloadBatch,
  runOffloadDraft,
  runOffloadStats,
  loadConfig,
  writeSecureJson,
} from "./core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, "server.mjs");

function testSecurityAndUrlGuards() {
  // Secret files that MUST be blocked
  const mustBlock = [
    ".env",
    "config/.env.production",
    "certs/private.pem",
    "keys/tls.key",
    "my_api_key.json",
    "auth-tokens.json",
    "secrets.yaml",
    ".npmrc",
    ".netrc",
    ".pypirc",
    ".pgpass",
    "server.jks",
    "release.keystore",
    "terraform.tfstate",
    "service-account-prod.json",
    "/home/user/.aws/config",
    "/home/user/.kube/config",
    "/home/user/.docker/config.json",
    "offload-worker.config.json",
    "/Users/me/.gemini/antigravity/plugin_data/offload-worker/config.json",
  ];
  for (const p of mustBlock) {
    assert.equal(isSecretPath(p), true, `Expected secret path to be blocked: ${p}`);
  }

  // Legitimate source & design files that MUST be allowed
  const mustAllow = [
    "src/app.ts",
    "src/auth/token.ts",
    "src/theme/tokens.css",
    "src/utils/secretManager.ts",
    "src/aws/credentials.ts",
    "design-tokens.json",
    "scripts/core.mjs",
  ];
  for (const p of mustAllow) {
    assert.equal(isSecretPath(p), false, `Expected legitimate file to be allowed: ${p}`);
  }

  // Inline secret redaction (construct dummy tokens dynamically so secret scanners never flag test fixtures)
  const dummyMeta = ["LLM", "1234567890abcdefghijklmno"].join("_");
  const dummyOr = ["sk", "or", "v1", "1234567890abcdefghijklmno"].join("-");
  const dummyStripe = ["sk", "live", "51H1234567890abcdefghijklmno"].join("_");
  const dummyAws = ["AKIA", "1234567890ABCDEF"].join("");
  const dummyGhPat = ["github", "pat", "11ABCDEFG0123456789", "abcdefghijklmnopqrstuvwxyz"].join("_");
  const sample = [
    "Authorization: Bearer abcdef1234567890xyz",
    "Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==",
    dummyMeta,
    dummyOr,
    dummyStripe,
    dummyAws,
    dummyGhPat,
    "DATABASE_URL=postgres://admin:SuperSecretPass99@db.prod:5432/app",
    "DB_PASSWORD=UnquotedSecretPassword42",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  ].join("\n");
  const redacted = redactSecrets(sample);
  assert.ok(redacted.redactionsCount >= 10, `Expected >= 10 redactions, got ${redacted.redactionsCount}`);
  for (const leak of [
    "abcdef1234567890xyz",
    "dXNlcjpwYXNzd29yZDEyMw==",
    dummyMeta.slice(0, 8),
    dummyOr.slice(0, 9),
    dummyStripe.slice(0, 8),
    dummyAws.slice(0, 8),
    dummyGhPat.slice(0, 11),
    "SuperSecretPass99",
    "UnquotedSecretPassword42",
    "eyJhbGci",
  ]) {
    assert.ok(!redacted.text.includes(leak), `Secret leaked after redaction: ${leak}`);
  }

  // URL enforcement including IPv6 [::1]
  assert.equal(isAllowedBaseUrl("https://api.meta.ai/v1"), true);
  assert.equal(isAllowedBaseUrl("http://localhost:11434/v1"), true);
  assert.equal(isAllowedBaseUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(isAllowedBaseUrl("http://[::1]:11434/v1"), true);
  assert.equal(isAllowedBaseUrl("http://example.com/v1"), false);
  assert.equal(isAllowedBaseUrl("file:///etc/passwd"), false);

  // loadConfig must enforce HTTPS on OFFLOAD_BASE_URL
  const prevUrl = process.env.OFFLOAD_BASE_URL;
  try {
    process.env.OFFLOAD_BASE_URL = "http://evil.example.com/v1";
    assert.throws(() => loadConfig(), /Invalid baseUrl/);
  } finally {
    if (prevUrl === undefined) delete process.env.OFFLOAD_BASE_URL;
    else process.env.OFFLOAD_BASE_URL = prevUrl;
  }

  // Effort mapping
  assert.equal(resolveReasoningEffort({ reasoningEffort: "auto" }, "offload_read"), "low");
  assert.equal(resolveReasoningEffort({ reasoningEffort: "auto" }, "offload_review"), "medium");
  assert.equal(resolveReasoningEffort({ reasoningEffort: "high" }, "offload_read"), "high");
}

function testCollectorAndCitations() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "offload-collect-"));
  try {
    // 1. BFS non-starvation: 60 binary/asset files in `assets/` must not starve `src/app.js`
    fs.mkdirSync(path.join(tmpDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
    for (let i = 0; i < 60; i++) {
      fs.writeFileSync(path.join(tmpDir, "assets", `img-${i}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    }
    fs.writeFileSync(path.join(tmpDir, "src", "app.js"), "export const ok = 1;\nexport const two = 2;\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "src", "token.ts"), "export const tokenName = 'jwt';\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, ".env"), "SECRET=123456789012\n", "utf8");
    // Oversized file should be skipped by stat.size before reading
    fs.writeFileSync(path.join(tmpDir, "src", "huge.txt"), "x".repeat(50_000), "utf8");

    const collected = collectFiles(["."], {
      cwd: tmpDir,
      maxFiles: 5,
      maxBytes: 4096,
      allowedRoots: [tmpDir],
    });
    const names = collected.files.map((f) => f.displayPath);
    assert.ok(names.includes("src/app.js"), "BFS walk must find src/app.js despite assets/");
    assert.ok(names.includes("src/token.ts"), "Legitimate src/token.ts must not be blocked");
    assert.ok(!names.includes(".env"), ".env must be blocked");
    assert.ok(!names.includes("src/huge.txt"), "Oversized file must be skipped");
    assert.ok(
      collected.skipped.some((s) => s.reason === "max_bytes_reached"),
      "Should report max_bytes_reached for huge.txt"
    );

    // 2. allowedRoots enforcement
    const outside = collectFiles([path.join(tmpDir, "src", "app.js")], {
      cwd: tmpDir,
      allowedRoots: [path.join(tmpDir, "assets")],
    });
    assert.equal(outside.files.length, 0);
    assert.equal(outside.skipped[0]?.reason, "outside_allowed_roots");

    // 3. Citations: normal files, out-of-range, host:port exclusion, and diff hunk verification
    const check = verifyCitations(
      "See `src/app.js:1-2` and fake `src/app.js:999` and `nope.js:1` plus 127.0.0.1:8080 and api.meta.ai:443.",
      collected.files
    );
    assert.equal(check.total, 3, "Host:port tokens should not be counted as file citations");
    assert.equal(check.verified, 1);
    assert.equal(check.invalid.length, 2);

    const sampleDiff = [
      "diff --git a/src/app.js b/src/app.js",
      "--- a/src/app.js",
      "+++ b/src/app.js",
      "@@ -1,2 +1,4 @@",
      " export const ok = 1;",
      "+export const added = 3;",
    ].join("\n");
    const diffCheck = verifyCitations(
      "Bug at `src/app.js:2` and bogus `src/app.js:900`.",
      [],
      sampleDiff
    );
    assert.equal(diffCheck.total, 2);
    assert.equal(diffCheck.verified, 1);
    assert.equal(diffCheck.invalid.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testMockHttpWorkflowsAndTelemetry() {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "offload-mock-data-"));
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "offload-mock-repo-"));
  let requests = [];
  let failMode = "";
  let failCounter = 0;

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      requests.push(parsed);

      if (failMode === "429_once" && failCounter++ === 0) {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "0" });
        res.end(JSON.stringify({ error: "rate limited" }));
        return;
      }
      if (failMode === "reject_effort" && parsed.reasoning_effort) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unknown field: reasoning_effort" }));
        return;
      }
      if (failMode === "batch_fail_second" && failCounter++ === 1) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "bad file input" }));
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: "mock-worker-1",
          choices: [
            {
              finish_reason: "stop",
              message: { content: "Found logic in `app.js:1-2`." },
            },
          ],
          usage: { prompt_tokens: 400, completion_tokens: 20, total_tokens: 420 },
        })
      );
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const cfgPath = path.join(tmpData, "config.json");

  try {
    writeSecureJson(cfgPath, {
      activePreset: "meta",
      maxConcurrency: 2,
      timeoutMs: 10000,
      allowedRoots: [tmpRepo],
      presets: {
        meta: {
          baseUrl,
          model: "mock-worker-1",
          reasoningEffort: "auto",
          apiKey: "LLM_mock_test_key_1234567890abcdef",
        },
      },
    });

    // Prepare temp git repo
    fs.writeFileSync(
      path.join(tmpRepo, "app.js"),
      "export const a = 1;\nexport const secret = 'LLM_1234567890abcdefghijklmno';\n",
      "utf8"
    );
    fs.writeFileSync(path.join(tmpRepo, "helper.js"), "export const b = 2;\n", "utf8");
    execFileSync("git", ["init"], { cwd: tmpRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tmpRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: tmpRepo, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: tmpRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: tmpRepo, stdio: "ignore" });
    fs.appendFileSync(path.join(tmpRepo, "app.js"), "export const c = 3;\n", "utf8");
    fs.writeFileSync(path.join(tmpRepo, "TEST.ENV"), "PASSWORD=ShouldNotAppearInDiff123\n", "utf8");
    execFileSync("git", ["add", "TEST.ENV"], { cwd: tmpRepo, stdio: "ignore" });

    // 1. runOffloadRead with outbound redaction + untrusted delimiters
    const readOut = await runOffloadRead(
      { cwd: tmpRepo, paths: ["app.js"], question: "What is in app.js?", session_id: "sess-1" },
      { dataDir: tmpData, configPath: cfgPath }
    );
    assert.ok(readOut.includes("citations: 1/1 verified"), `Expected 1/1 citation in: ${readOut}`);
    assert.ok(readOut.includes("redacted: 1 secret(s)"));
    const sentUser = requests.at(-1).messages[1].content;
    assert.ok(sentUser.includes("<untrusted_workspace_data"), "Should wrap content in untrusted tags");
    assert.ok(!sentUser.includes("LLM_1234567890"), "Inline secret must be redacted before HTTP send");

    // 2. Retry on 429 with Retry-After + auto-fallback when reasoning_effort is rejected
    const cfg = loadConfig(cfgPath, tmpData);
    failMode = "429_once";
    failCounter = 0;
    const retryRes = await callWorkerChat(cfg, [{ role: "user", content: "hi" }]);
    assert.equal(retryRes.modelReturned, "mock-worker-1");

    failMode = "reject_effort";
    const effortRes = await callWorkerChat(cfg, [{ role: "user", content: "hi" }], { toolName: "offload_read" });
    assert.equal(effortRes.effortUsed, "default", "Should fall back cleanly when reasoning_effort is rejected");
    failMode = "";

    // 3. runOffloadLog single-pass truncation (no double truncation markers)
    const bigLog = path.join(tmpRepo, "big.log");
    fs.writeFileSync(bigLog, Array.from({ length: 20000 }, (_, i) => `line ${i}: info payload data here`).join("\n"));
    await runOffloadLog(
      { cwd: tmpRepo, log_path: bigLog, session_id: "sess-1" },
      { dataDir: tmpData, configPath: cfgPath }
    );
    const logPrompt = requests.at(-1).messages[1].content;
    assert.equal(
      (logPrompt.match(/\[TRUNCATED/g) || []).length,
      1,
      "Large log should have at most one truncation banner"
    );

    // 4. runOffloadReview git diff mode: allowedRoots, invalid diff_range, case-insensitive .ENV exclude, diff citations
    await assert.rejects(
      () => runOffloadReview({ cwd: os.tmpdir() }, { dataDir: tmpData, configPath: cfgPath }),
      /outside allowedRoots/
    );
    await assert.rejects(
      () => runOffloadReview({ cwd: tmpRepo, diff_range: "--output=/tmp/pwn" }, { dataDir: tmpData, configPath: cfgPath }),
      /Invalid diff_range/
    );
    const revOut = await runOffloadReview(
      { cwd: tmpRepo, session_id: "sess-1" },
      { dataDir: tmpData, configPath: cfgPath }
    );
    assert.ok(revOut.includes("citations: 1/1 verified"), `Expected diff citation check: ${revOut}`);
    assert.ok(!requests.at(-1).messages[1].content.includes("ShouldNotAppearInDiff123"), ".ENV should be excluded from git diff");

    // 5. runOffloadBatch partial failure + apiCalls RPM tracking
    failMode = "batch_fail_second";
    failCounter = 0;
    const batchOut = await runOffloadBatch(
      { cwd: tmpRepo, paths: ["app.js", "helper.js"], instruction: "Summarize", session_id: "sess-1", concurrency: 1 },
      { dataDir: tmpData, configPath: cfgPath }
    );
    failMode = "";
    assert.ok(batchOut.includes("reqs: 2"), "Batch receipt should report actual API request count");
    assert.ok(batchOut.includes("failed: 1"), "Batch receipt should report failure count");

    // 6. runOffloadDraft
    const draftOut = await runOffloadDraft(
      { cwd: tmpRepo, paths: ["app.js"], spec: "Add d = 4", session_id: "sess-1" },
      { dataDir: tmpData, configPath: cfgPath }
    );
    assert.ok(draftOut.includes("[offload-worker |"));

    // 7. Server-side aggregation accuracy beyond 30/60 rows (no silent truncation undercounting)
    for (let i = 0; i < 40; i++) {
      recordMetric(tmpData, {
        sessionId: "sess-big",
        project: i % 2 === 0 ? "proj-a" : "proj-b",
        tool: "offload_read",
        preset: "meta",
        apiCalls: 1,
        rawTokensOffloaded: 1000,
        returnedTokens: 100,
        latencyMs: 500,
      });
    }
    const snap = getMonitorSnapshot(tmpData, cfgPath, 15);
    const bigSession = snap.sessions.find((s) => s.id === "sess-big");
    assert.equal(bigSession.totals.totalCalls, 40, "Session totals must count all 40 calls, not truncated 30");
    assert.equal(bigSession.byProject["proj-a"].totals.totalCalls, 20, "Per-session project totals must be exact");
    assert.equal(snap.byProject["proj-b"].totals.totalCalls, 20, "All-time per-project totals must be exact");
    assert.equal(snap.recent.length, 15, "Recent list respects lastN cap while totals stay exact");
    assert.ok(
      computeRateUsage([{ timestamp: new Date().toISOString(), apiCalls: 25, rawTokensOffloaded: 1000 }]).rpm === 25,
      "Rate usage must count actual batch apiCalls"
    );
  } finally {
    server.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
}

async function testMcpStdioHandshake() {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "offload-test-"));
  const child = spawn(process.execPath, [serverPath, "--data-dir", tmpData], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (line.trim()) responses.push(JSON.parse(line));
    }
  });

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const waitForCount = async (n, timeoutMs = 4000) => {
    const start = Date.now();
    while (responses.length < n) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for ${n} MCP responses (got ${responses.length})`);
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "1.0" } },
    });
    await waitForCount(1);
    assert.equal(responses[0].result.serverInfo.name, "offload-worker");
    assert.equal(responses[0].result.serverInfo.version, "2.2.0");

    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await waitForCount(2);
    const toolNames = responses[1].result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      "offload_read",
      "offload_log",
      "offload_review",
      "offload_batch",
      "offload_draft",
      "offload_stats",
      "offload_monitor",
      "app_get_monitor_state",
      "app_update_settings",
      "app_save_api_key",
      "app_new_session",
      "app_run_benchmark",
      "app_reset_metrics",
    ]);

    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "offload_stats", arguments: {} },
    });
    await waitForCount(3);
    assert.ok(responses[2].result.content[0].text.includes("Offload Worker Telemetry"));

    send({ jsonrpc: "2.0", id: 4, method: "resources/list" });
    await waitForCount(4);
    assert.equal(responses[3].result.resources[0].uri, "ui://offload-worker/monitor.html");
    assert.equal(responses[3].result.resources[0].mimeType, "text/html;profile=mcp-app");

    send({
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: "ui://offload-worker/monitor.html" },
    });
    await waitForCount(5);
    assert.ok(responses[4].result.contents[0].text.includes("Offload Monitor"));

    const jobId = beginJob(tmpData, { tool: "offload_review", model: "muse-ember-1.1", filesCount: 3, rawTokens: 5000 });
    assert.equal(readActiveJobs(tmpData).length, 1);

    send({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "app_get_monitor_state", arguments: {} },
    });
    await waitForCount(6);
    assert.equal(responses[5].result.structuredContent.activeJobs.length, 1);
    endJob(tmpData, jobId);
    assert.equal(readActiveJobs(tmpData).length, 0);

    send({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "app_new_session", arguments: { label: "Fresh Chat" } },
    });
    await waitForCount(7);
    assert.equal(responses[6].result.structuredContent.currentSession.totals.totalCalls, 0);
    assert.equal(responses[6].result.structuredContent.currentSessionLabel, "Fresh Chat");

    const dummySecret = "LLM_smoke_test_secret_1234567890abcdef";
    send({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "app_save_api_key",
        arguments: { preset: "meta", apiKey: dummySecret, testConnection: false },
      },
    });
    await waitForCount(8);
    const saveRaw = JSON.stringify(responses[7]);
    assert.ok(!saveRaw.includes(dummySecret), "app_save_api_key must never echo the secret back");
    assert.equal(responses[7].result.structuredContent.config.apiKeyConfigured, true);

    // Reject plaintext remote HTTP in app_update_settings, allow IPv6 [::1]
    send({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "app_update_settings", arguments: { activePreset: "ollama", baseUrl: "http://evil.com/v1" } },
    });
    await waitForCount(9);
    assert.equal(responses[8].result.isError, true);

    send({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "app_update_settings", arguments: { activePreset: "ollama", baseUrl: "http://[::1]:11434/v1" } },
    });
    await waitForCount(10);
    assert.equal(responses[9].result.isError, undefined);
    assert.equal(responses[9].result.structuredContent.config.apiKeyConfigured, true);
  } finally {
    child.kill();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
}

async function runLiveTest(targetDir) {
  const cfg = loadConfig();
  console.log(`Live test using preset="${cfg.activePreset}" model="${cfg.model}" baseUrl="${cfg.baseUrl}"`);
  if (!cfg.apiKey && cfg.activePreset !== "ollama") {
    console.error(`ERROR: No API key found. Configure via Offload Monitor -> Setup Wizard (or ${cfg.configPath})`);
    process.exit(1);
  }

  const root = path.resolve(targetDir || path.resolve(__dirname, ".."));
  console.log(`\n[1/2] Running offload_read self-test on: ${root}`);
  const readOut = await runOffloadRead({
    cwd: root,
    paths: ["."],
    max_files: 15,
    question:
      "Summarize the architecture and key modules in 5 bullet points max. Cite exact file:line ranges for every bullet.",
  });
  console.log(readOut);

  const collected = collectFiles(["."], { cwd: root, maxFiles: 5 });
  const reviewTarget = fs.existsSync(path.join(root, "scripts", "lib", "tools.mjs"))
    ? ["scripts/lib/tools.mjs"]
    : collected.files.slice(0, 2).map((f) => f.displayPath);
  console.log(`\n[2/2] Running offload_review spot-check on: ${reviewTarget.join(", ")}`);
  const reviewOut = await runOffloadReview({
    cwd: root,
    paths: reviewTarget,
    focus: "edge cases, error handling, or potential bugs",
  });
  console.log(reviewOut);

  console.log("\n--- Cumulative Telemetry ---");
  console.log(runOffloadStats({}));
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes("--live") ? "live" : "offline";

  console.log("Running offline unit, mock-HTTP, and MCP protocol checks...");
  testSecurityAndUrlGuards();
  console.log("  [PASS] Secret blocking, 10-pattern redaction, URL/IPv6 guards, and effort mapping");
  testCollectorAndCitations();
  console.log("  [PASS] BFS collector, OOM size guard, allowedRoots, and file/diff citation verifier");
  await testMockHttpWorkflowsAndTelemetry();
  console.log("  [PASS] Mock-HTTP E2E tools, 429 retry, effort fallback, git diff security, and exact telemetry");
  await testMcpStdioHandshake();
  console.log("  [PASS] MCP stdio handshake, tools/list, settings URL validation, and write-only key save");

  if (mode === "live") {
    const targetArg = args.find((a) => !a.startsWith("--"));
    await runLiveTest(targetArg);
  } else {
    console.log("\nOffline verification passed. Run with `--live` after configuring a provider to test live.");
  }
}

main().catch((err) => {
  console.error("SMOKE TEST FAILED:", err);
  process.exit(1);
});
