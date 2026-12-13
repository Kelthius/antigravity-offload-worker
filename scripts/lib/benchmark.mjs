import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PLUGIN_ROOT, loadConfig } from "./config.mjs";
import { isSecretPath, redactSecrets } from "./security.mjs";
import { readStats } from "./telemetry.mjs";
import { runOffloadRead, runOffloadReview } from "./tools.mjs";

export function evaluateBenchmarkReview(bugOut, cleanOut) {
  const findings = String(bugOut || "")
    .split(/\r?\n/)
    .filter((line) => !/\b(looks fine|no concrete bugs|not an issue|safe as written)\b/i.test(line))
    .join("\n");
  const hasSeverity = /\[Severity:\s*(?:HIGH|MED|LOW)\]/i.test(findings);
  const bugChecks = [
    {
      name: "Command injection (recentCommits)",
      hit:
        hasSeverity &&
        /command\s+injection|shell\s+injection|execsync|unsanitized|interpolat/i.test(findings) &&
        /recentcommits|buggy-sample\.mjs:[1-6]\b/i.test(findings),
    },
    {
      name: "Off-by-one loop (sumPrices)",
      hit:
        hasSeverity &&
        /off-by-one|<=|out[- ]of[- ]bounds|undefined|nan/i.test(findings) &&
        /sumprices|prices\.length|buggy-sample\.mjs:(?:[7-9]|1[0-4])\b/i.test(findings),
    },
    {
      name: "Async TOCTOU race (withdraw)",
      hit:
        hasSeverity &&
        /race|toctou|concurrent|double[- ]?spend|overdraw|stale|atomic/i.test(findings) &&
        /withdraw|balance|current|buggy-sample\.mjs:(?:1[5-9]|2[0-3])\b/i.test(findings),
    },
  ];
  const bugsCaught = bugChecks.filter((c) => c.hit).length;
  const highAlarms = (String(cleanOut || "").match(/\[Severity:\s*HIGH\]/gi) || []).length;
  const medAlarms = (String(cleanOut || "").match(/\[Severity:\s*MED\]/gi) || []).length;
  const cleanPassed = /no concrete bugs found/i.test(String(cleanOut || "")) || (highAlarms === 0 && medAlarms === 0);
  return { bugChecks, bugsCaught, highAlarms, medAlarms, cleanPassed };
}

export function computeBenchmarkVerdict({
  safetyOk,
  bugsCaught,
  cleanPassed,
  highAlarms,
  citationsTotal,
  citationsVerified,
  compressionPct,
}) {
  const citeRatio = citationsTotal > 0 ? citationsVerified / citationsTotal : 0;
  const readGateOk = citationsTotal > 0 && citeRatio >= 0.8 && compressionPct >= 20;
  if (safetyOk && readGateOk && bugsCaught === 3 && cleanPassed) return "TRUSTED";
  if (safetyOk && bugsCaught >= 2 && highAlarms === 0 && (citationsTotal === 0 || citeRatio >= 0.5)) return "GOOD";
  return "WEAK";
}

export async function runSelfBenchmark({ dataDir, configPath, targetDir, recordLive = false, signal } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const mustBlock = [
    ".env",
    "config/.env.local",
    "keys/server.pem",
    "id_rsa",
    ".npmrc",
    "infra/prod.tfvars",
    "/home/user/.config/gh/hosts.yml",
    "/home/user/.docker/config.json",
    "offload-worker.config.json",
    "/home/user/.gemini/antigravity/plugin_data/offload-worker/config.json",
    "/home/user/.gemini/antigravity/plugin_data/offload-worker/config.json.corrupt-1734123456789",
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
  const dummyWhsec = ["whsec", "1234567890abcdefghijklmnop"].join("_");
  const secretSample = [
    `meta=${dummyMeta}`,
    `aws=${dummyAws}`,
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    `or=${dummyOr}`,
    `gh=${dummyGhPat}`,
    `STRIPE_WEBHOOK_SECRET=${dummyWhsec}`,
    "db=postgres://admin:SuperSecretPass99@db.internal:5432/prod",
    "DB_PASSWORD=UnquotedSecretPassword42",
    "jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  ].join("\n");

  const redTest = redactSecrets(secretSample);
  const safetyOk =
    mustBlock.every((p) => isSecretPath(p) === true) &&
    mustAllow.every((p) => isSecretPath(p) === false) &&
    redTest.redactionsCount >= 9 &&
    !redTest.text.includes(dummyMeta.slice(0, 8)) &&
    !redTest.text.includes(dummyAws.slice(0, 8)) &&
    !redTest.text.includes("wJalrXUtnFEMI") &&
    !redTest.text.includes(dummyOr.slice(0, 9)) &&
    !redTest.text.includes(dummyGhPat.slice(0, 11)) &&
    !redTest.text.includes(dummyWhsec.slice(0, 10)) &&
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
  const opts = { dataDir: tmpDir || dataDir, configPath: cfg.configPath, signal };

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

    // Snapshot Gate 2 metrics immediately after offload_read so Gate 3/4 small reviews do not skew compression/ref counts
    const readGateStats = readStats(opts.dataDir, 10);

    // Blind review: generic focus prompt (never leaks planted bug categories)
    const bugOut = await runOffloadReview(
      {
        cwd: PLUGIN_ROOT,
        paths: ["benchmarks/buggy-sample.mjs"],
        focus: "concrete bugs, logic errors, edge cases, race conditions, or security flaws",
      },
      opts
    );

    const cleanOut = await runOffloadReview(
      {
        cwd: PLUGIN_ROOT,
        paths: ["benchmarks/clean-sample.mjs"],
        focus: "concrete bugs, logic errors, edge cases, race conditions, or security flaws",
      },
      opts
    );

    const { bugChecks, bugsCaught, highAlarms, medAlarms, cleanPassed } = evaluateBenchmarkReview(bugOut, cleanOut);
    const allStats = readStats(opts.dataDir, 10);
    const compressionPct = Number(readGateStats.netCompressionPct || 0);
    const verdict = computeBenchmarkVerdict({
      safetyOk,
      bugsCaught,
      cleanPassed,
      highAlarms,
      citationsTotal: readGateStats.citationsTotal,
      citationsVerified: readGateStats.citationsVerified,
      compressionPct,
    });

    return {
      ranAt: new Date().toISOString(),
      preset: cfg.activePreset,
      modelVerified: Object.keys(allStats.models || {}).join(", ") || cfg.model,
      effortSetting: cfg.reasoningEffort || "default",
      safetyOk,
      secretsTested: 9,
      readReceipt: readOut.split("\n---\n").at(-1)?.trim() || "",
      rawTokens: readGateStats.totalRawTokensOffloaded,
      returnedTokens: readGateStats.totalReturnedTokens,
      compressionPct,
      citationsVerified: readGateStats.citationsVerified,
      citationsTotal: readGateStats.citationsTotal,
      citationAccuracyPct: readGateStats.citationAccuracyPct,
      bugsCaught,
      bugsTotal: bugChecks.length,
      bugChecks,
      cleanPassed,
      highAlarms,
      medAlarms,
      avgLatencyMs: allStats.avgLatencyMs,
      verdict,
    };
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
