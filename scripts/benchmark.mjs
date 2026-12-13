#!/usr/bin/env node
import { loadConfig, runSelfBenchmark } from "./core.mjs";

async function main() {
  const args = process.argv.slice(2);
  const recordLive = args.includes("--record");
  const targetArg = args.find((a) => !a.startsWith("--"));
  const cfg = loadConfig();

  console.log("=== Offload Worker Self-Benchmark ===");
  console.log(`Preset : ${cfg.activePreset}`);
  console.log(`Model  : ${cfg.model}`);
  console.log(`URL    : ${cfg.baseUrl}`);
  console.log(`Effort : ${cfg.reasoningEffort || "default"}\n`);
  console.log("Running 4 gates: (1) Safety & secret redaction, (2) Compression & citations, (3) 3 planted bugs, (4) Clean control...\n");

  const r = await runSelfBenchmark({ targetDir: targetArg, recordLive });

  console.log(`[1/4] Safety & secret-redaction gate : ${r.safetyOk ? "PASS" : "FAIL"}`);
  console.log(`[2/4] Compression & citations        : ${r.readReceipt}`);
  console.log("[3/4] Planted-bug recall:");
  for (const c of r.bugChecks) {
    console.log(`      ${c.hit ? "[CAUGHT]" : "[MISSED]"} ${c.name}`);
  }
  console.log(
    `[4/4] Clean-control false positives  : ${r.cleanPassed ? "PASS" : "WARN"} (HIGH: ${r.highAlarms}, MED: ${r.medAlarms})`
  );

  console.log("\n=== Benchmark Scorecard ===");
  console.log("| Check | Result |");
  console.log("| :--- | :--- |");
  console.log(`| Model Verified | ${r.modelVerified} |`);
  console.log(`| Secret & Redaction Gate | ${r.safetyOk ? "PASS" : "FAIL"} |`);
  console.log(`| Context Compression | ${r.rawTokens.toLocaleString()} -> ${r.returnedTokens.toLocaleString()} tok (${r.compressionPct}% offloaded) |`);
  console.log(`| Citation Accuracy | ${r.citationsVerified}/${r.citationsTotal} (${r.citationAccuracyPct}%) |`);
  console.log(`| Planted-Bug Recall | ${r.bugsCaught}/${r.bugsTotal} caught |`);
  console.log(`| Clean Control (FP) | ${r.cleanPassed ? "PASS (0 HIGH/MED false alarms)" : `${r.highAlarms} HIGH / ${r.medAlarms} MED alarms`} |`);
  console.log(`| Avg Latency | ${(r.avgLatencyMs / 1000).toFixed(2)}s |`);
  console.log(`\nVerdict: ${r.verdict}`);
}

main().catch((err) => {
  console.error("BENCHMARK FAILED:", err.message);
  process.exit(1);
});
