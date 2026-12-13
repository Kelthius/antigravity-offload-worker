#!/usr/bin/env node
import readline from "node:readline";
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_PRESETS,
  loadConfig,
  saveApiKeyAndTest,
} from "./core.mjs";

function createPrompt() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, (ans) => resolve(ans.trim())));
  const askSecret = (q) =>
    new Promise((resolve) => {
      if (!process.stdin.isTTY) {
        rl.question(q, (ans) => resolve(ans.trim()));
        return;
      }
      rl.pause();
      process.stdout.write(q);
      const stdin = process.stdin;
      const wasRaw = stdin.isRaw;
      stdin.setRawMode(true);
      stdin.resume();
      let value = "";
      const onData = (buf) => {
        const str = buf.toString("utf8").replace(/\x1b\[200~/g, "").replace(/\x1b\[201~/g, "");
        for (const ch of str) {
          if (ch === "\r" || ch === "\n") {
            stdin.removeListener("data", onData);
            stdin.setRawMode(Boolean(wasRaw));
            process.stdout.write("\n");
            rl.resume();
            resolve(value.trim());
            return;
          }
          if (ch === "\u0003") {
            stdin.removeListener("data", onData);
            stdin.setRawMode(Boolean(wasRaw));
            process.stdout.write("\n");
            process.exit(130);
          }
          if (ch === "\u007f" || ch === "\b") {
            if (value.length > 0) {
              value = value.slice(0, -1);
              process.stdout.write("\b \b");
            }
          } else if (ch >= " ") {
            value += ch;
            process.stdout.write("*");
          }
        }
      };
      stdin.on("data", onData);
    });
  return { ask, askSecret, close: () => rl.close() };
}

async function main() {
  if (process.argv.includes("--check")) {
    const cfg = loadConfig();
    console.log(
      `Wizard syntax/config check OK. Preset=${cfg.activePreset}, Model=${cfg.model}, KeyConfigured=${cfg.apiKeyConfigured}`
    );
    return;
  }

  const prompt = createPrompt();
  try {
    console.log("\n=== Antigravity Offload Worker — CLI Setup ===");
    console.log("Tip: You can also configure providers inside Antigravity via Offload Monitor -> Setup Wizard.\n");
    console.log("  1) Meta Model API (muse-ember-1.1)");
    console.log("  2) OpenRouter (meta/muse-ember-1.1:free or any OpenRouter model)");
    console.log("  3) Local Ollama (http://localhost:11434/v1 — no API key needed)");

    const choice = await prompt.ask("\nSelect provider [1/2/3] (Enter for 1): ");
    const preset = choice === "2" ? "openrouter" : choice === "3" ? "ollama" : "meta";
    const presetDef = DEFAULT_PRESETS[preset];

    const customBaseUrl = await prompt.ask(`Base URL (Enter for ${presetDef.baseUrl}): `);
    const customModel = await prompt.ask(`Model ID (Enter for ${presetDef.model}): `);
    let apiKey = "";
    if (preset !== "ollama") {
      if (presetDef.portalHint) console.log(`Hint: ${presetDef.portalHint}`);
      apiKey = await prompt.askSecret("Paste API key (masked, Enter to keep existing): ");
    }

    console.log(`\nSaving to ${DEFAULT_CONFIG_PATH} and testing connection...`);
    const res = await saveApiKeyAndTest(undefined, undefined, {
      preset,
      apiKey,
      model: customModel || presetDef.model,
      baseUrl: customBaseUrl || presetDef.baseUrl,
      testConnection: true,
    });

    if (res.ok) {
      console.log(`[OK] Connected to ${res.preset}/${res.modelReturned || res.model} in ${(res.latencyMs / 1000).toFixed(2)}s.`);
    } else {
      console.error(`[ERROR] Connection failed: ${res.error}`);
      if (res.billingUrl) {
        console.error(`Billing setup required: ${res.billingUrl}`);
      }
      process.exitCode = 1;
    }
  } finally {
    prompt.close();
  }
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message}`);
  process.exit(1);
});
