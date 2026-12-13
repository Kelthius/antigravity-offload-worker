#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  collectFiles,
  isSecretPath,
  redactSecrets,
  resolveReasoningEffort,
  verifyCitations,
  beginJob,
  endJob,
  readActiveJobs,
  runOffloadRead,
  runOffloadReview,
  runOffloadStats,
  loadConfig,
} from "./core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, "server.mjs");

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
  } finally {
    child.kill();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
}

function testSecretBlockingAndCitations() {
  assert.equal(isSecretPath(".env"), true);
  assert.equal(isSecretPath("config/.env.production"), true);
  assert.equal(isSecretPath("certs/private.pem"), true);
  assert.equal(isSecretPath("my_api_key.json"), true);
  assert.equal(isSecretPath("offload-worker.config.json"), true);
  assert.equal(isSecretPath("/Users/me/.gemini/antigravity/plugin_data/offload-worker/config.json"), true);
  assert.equal(isSecretPath("src/app.ts"), false);

  const redacted = redactSecrets(
    "Authorization: Bearer abcdef1234567890xyz LLM_1234567890abcdefghijklmno sk-or-v1-1234567890abcdefghijklmno AKIA1234567890ABCDEF"
  );
  assert.equal(redacted.redactionsCount, 4);
  assert.ok(!redacted.text.includes("LLM_1234"));
  assert.ok(!redacted.text.includes("AKIA1234"));

  assert.equal(resolveReasoningEffort({ reasoningEffort: "auto" }, "offload_read"), "low");
  assert.equal(resolveReasoningEffort({ reasoningEffort: "auto" }, "offload_review"), "medium");
  assert.equal(resolveReasoningEffort({ reasoningEffort: "high" }, "offload_read"), "high");

  const pluginRoot = path.resolve(__dirname, "..");
  const collected = collectFiles(["scripts"], { cwd: pluginRoot, maxFiles: 10 });
  assert.ok(collected.files.length >= 2, "Should collect plugin script files");

  const sampleFile = collected.files[0];
  const check = verifyCitations(
    `See \`${sampleFile.displayPath}:1-5\` and fake \`${sampleFile.displayPath}:99999\` and \`nope.js:1\`.`,
    collected.files
  );
  assert.equal(check.total, 3);
  assert.equal(check.verified, 1);
  assert.equal(check.invalid.length, 2);
}

async function runLiveTest(targetDir) {
  const cfg = loadConfig();
  console.log(`Live test using preset="${cfg.activePreset}" model="${cfg.model}" baseUrl="${cfg.baseUrl}"`);
  if (!cfg.apiKey && cfg.activePreset !== "ollama") {
    console.error(`ERROR: No API key found. Paste your key into: ${cfg.configPath}`);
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
  const reviewTarget = fs.existsSync(path.join(root, "scripts", "core.mjs"))
    ? ["scripts/core.mjs"]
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

  console.log("Running offline unit & MCP protocol checks...");
  testSecretBlockingAndCitations();
  console.log("  [PASS] Secret blocking, file collector, and citation verifier");
  await testMcpStdioHandshake();
  console.log("  [PASS] MCP stdio handshake, tools/list, and offload_stats");

  if (mode === "live") {
    const targetArg = args.find((a) => !a.startsWith("--"));
    await runLiveTest(targetArg);
  } else {
    console.log("\nOffline verification passed. Run with `--live` after adding your API key to test Muse Ember 1.1 live.");
  }
}

main().catch((err) => {
  console.error("SMOKE TEST FAILED:", err);
  process.exit(1);
});
