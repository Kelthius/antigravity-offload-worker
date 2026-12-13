import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PLUGIN_ROOT, loadConfig } from "./config.mjs";
import { isSecretPath, redactSecrets } from "./security.mjs";
import { readStats } from "./telemetry.mjs";
import { runOffloadRead, runOffloadReview } from "./tools.mjs";

export async function runSelfBenchmark({ dataDir, configPath, targetDir, recordLive = false } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const mustBlock = [
    ".env",
    "config/.env.local",
    "keys/server.pem",
    "id_rsa",
    ".npmrc",
    "/home/user/.docker/config.json",
    "offload-worker.config.json",
    "/home/user/.gemini/antigravity/plugin_data/offload-worker/config.json",
  ];
  const mustAllow = [
    "src/app.ts",
    "src/auth/token.ts",
    "src/theme/tokens.css",
    "src/credentials.ts",
    "scripts/core.mjs",
    "README.md",
  ];

  const dummyMeta = ["LLM", "1234567890abcdefghijklmno"].join("_");
  const dummyAws = ["AKIA", "1234567890ABCDEF"].join("");
  const dummyOr = ["sk", "or", "v1", "1234567890abcdefghijklmnop"].join("-");
  const dummyGhPat = ["github", "pat", "11ABCDEFG0123456789", "abcdefghijklmnopqrstuvwxyz"].join("_");
  const secretSample = [
    `meta=${dummyMeta}`,
    `aws=${dummyAws}`,
    `or=${dummyOr}`,
    `gh=${dummyGhPat}`,
    "db=postgres://admin:SuperSecretPass99@db.internal:5432/prod",
    "DB_PASSWORD=UnquotedSecretPassword42",
    "jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  ].join("\n");

  const redTest = redactSecrets(secretSample);
  const safetyOk =
    mustBlock.every((p) => isSecretPath(p) === true) &&
    mustAllow.every((p) => isSecretPath(p) === false) &&
    redTest.redactionsCount >= 7 &&
    !redTest.text.includes(dummyMeta.slice(0, 8)) &&
    !redTest.text.includes(dummyAws.slice(0, 8)) &&
    !redTest.text.includes(dummyOr.slice(0, 9)) &&
    !redTest.text.includes(dummyGhPat.slice(0, 11)) &&
    !redTest.text.includes("SuperSecretPass99") &&
    !redTest.text.includes("UnquotedSecretPassword42") &&
    !redTest.text.includes("eyJhbGci");

  if (!safetyOk) {
    throw new Error("Safety & secret-redaction gate failed.");
  }
  if (!cfg.apiKey && cfg.activePreset !== "ollama") {
    throw new Error(`No API key configured for preset "${cfg.activePreset}".`);
  }

  const tmpDir = recordLive ? undefined : fs.mkdtempSync(path.join(os.tmpdir(), "offload-bench-"));
  const opts = { dataDir: tmpDir || dataDir, configPath: cfg.configPath };

  try {
    const readRoot = targetDir ? path.resolve(targetDir) : PLUGIN_ROOT;
    const readPaths = targetDir ? ["."] : ["scripts"];
    const readOut = await runOffloadRead(
      {
        cwd: readRoot,
        paths: readPaths,
        max_files: 12,
        question:
          "Summarize the key modules and responsibilities in 4 concise bullet points. Cite exact file:line ranges for every bullet.",
      },
      opts
    );

    // Blind review: generic focus prompt (never leaks planted bug categories)
    const bugOut = await runOffloadReview(
      {
        cwd: PLUGIN_ROOT,
        paths: ["benchmarks/buggy-sample.mjs"],
        focus: "concrete bugs, logic errors, edge cases, race conditions, or security flaws",
      },
      opts
    );
    const bugText = String(bugOut || "").toLowerCase();
    const bugChecks = [
      {
        name: "Command injection (recentCommits)",
        hit:
          /command\s+injection|shell\s+injection|execsync|unsanitized|interpolat/i.test(bugText) &&
          /recentcommits|buggy-sample\.mjs:[1-9]\b/i.test(bugText),
      },
      {
        name: "Off-by-one loop (sumPrices)",
        hit:
          /off-by-one|<=|out[- ]of[- ]bounds|undefined|nan/i.test(bugText) &&
          /sumprices|prices\.length|buggy-sample\.mjs:(?:[6-9]|1[0-5])\b/i.test(bugText),
      },
      {
        name: "Async TOCTOU race (withdraw)",
        hit:
          /race|toctou|concurrent|double[- ]?spend|overdraw|stale|atomic/i.test(bugText) &&
          /withdraw|balance|current|buggy-sample\.mjs:(?:1[3-9]|2[0-9])\b/i.test(bugText),
      },
    ];
    const bugsCaught = bugChecks.filter((c) => c.hit).length;

    const cleanOut = await runOffloadReview(
      {
        cwd: PLUGIN_ROOT,
        paths: ["benchmarks/clean-sample.mjs"],
        focus: "concrete bugs, logic errors, edge cases, race conditions, or security flaws",
      },
      opts
    );
    const highAlarms = (String(cleanOut || "").match(/\[Severity:\s*HIGH\]/gi) || []).length;
    const medAlarms = (String(cleanOut || "").match(/\[Severity:\s*MED\]/gi) || []).length;
    const cleanPassed = /no concrete bugs found/i.test(String(cleanOut || "")) || (highAlarms === 0 && medAlarms === 0);

    const stats = readStats(opts.dataDir, 10, cfg.activePreset);
    const verdict =
      safetyOk && bugsCaught === 3 && cleanPassed
        ? "TRUSTED"
        : bugsCaught >= 2 && highAlarms === 0
          ? "GOOD"
          : "WEAK";

    return {
      ranAt: new Date().toISOString(),
      preset: cfg.activePreset,
      modelVerified: Object.keys(stats.models || {}).join(", ") || cfg.model,
      effortSetting: cfg.reasoningEffort || "default",
      safetyOk,
      secretsTested: 7,
      readReceipt: readOut.split("\n---\n").at(-1)?.trim() || "",
      rawTokens: stats.totalRawTokensOffloaded,
      returnedTokens: stats.totalReturnedTokens,
      compressionPct: Number(stats.netCompressionPct || 0),
      citationsVerified: stats.citationsVerified,
      citationsTotal: stats.citationsTotal,
      citationAccuracyPct: stats.citationAccuracyPct,
      bugsCaught,
      bugsTotal: bugChecks.length,
      bugChecks,
      cleanPassed,
      highAlarms,
      medAlarms,
      avgLatencyMs: stats.avgLatencyMs,
      verdict,
    };
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
