#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_PRESETS,
  loadConfig,
  writeSecureJson,
  callWorkerChat,
  collectFiles,
  runOffloadRead,
  runOffloadReview,
  runOffloadStats,
} from "./core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
};

function banner(title) {
  console.log(`\n${C.cyan}${C.bold}=== ${title} ===${C.reset}`);
}

function ok(msg) {
  console.log(`${C.green}[OK]${C.reset} ${msg}`);
}

function warn(msg) {
  console.log(`${C.yellow}[!]${C.reset} ${msg}`);
}

function fail(msg) {
  console.log(`${C.red}[ERROR]${C.reset} ${msg}`);
}

function maskKey(key) {
  if (!key) return "(not set)";
  if (key.length <= 8) return "*".repeat(key.length);
  return `${key.slice(0, 4)}...${key.slice(-4)} (${key.length} chars)`;
}

function createPrompt() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const ask = (question) =>
    new Promise((resolve) => {
      rl.question(question, (ans) => resolve(ans.trim()));
    });

  const askSecret = (question) =>
    new Promise((resolve) => {
      if (!process.stdin.isTTY) {
        rl.question(question, (ans) => resolve(ans.trim()));
        return;
      }
      rl.pause();
      process.stdout.write(question);
      const stdin = process.stdin;
      const wasRaw = stdin.isRaw;
      stdin.setRawMode(true);
      stdin.resume();

      let value = "";
      const onData = (buf) => {
        // Strip bracketed paste sequences (\x1b[200~ ... \x1b[201~) sent by Windows Terminal
        const str = buf
          .toString("utf8")
          .replace(/\x1b\[200~/g, "")
          .replace(/\x1b\[201~/g, "");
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

  const close = () => rl.close();
  return { ask, askSecret, close };
}

function openUrlInBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

function readRawConfigFile() {
  if (fs.existsSync(DEFAULT_CONFIG_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, "utf8"));
    } catch {
      // fall through to defaults
    }
  }
  return {
    activePreset: "meta",
    maxConcurrency: 4,
    timeoutMs: 90000,
    presets: structuredClone(DEFAULT_PRESETS),
  };
}

function saveRawConfigFile(cfgObj) {
  writeSecureJson(DEFAULT_CONFIG_PATH, cfgObj);
}

const PROVIDER_INFO = {
  meta: {
    label: "Direct Meta Model API — Muse Ember 1.1 (Free until Dec 15, 2026)",
    portalUrl: "https://dev.meta.ai",
    portalSteps: [
      "1. Open https://dev.meta.ai and sign in.",
      "2. Go to API Keys / Dashboard.",
      "3. Click Create / Generate API Key and copy it.",
    ],
  },
  openrouter: {
    label: "OpenRouter — meta/muse-ember-1.1:free (or any model after Dec 15)",
    portalUrl: "https://openrouter.ai/keys",
    portalSteps: [
      "1. Open https://openrouter.ai/keys and sign in.",
      "2. Click Create Key and copy it.",
    ],
  },
  ollama: {
    label: "Local Ollama (http://localhost:11434/v1 — no API key required)",
    portalUrl: "",
    portalSteps: ["Make sure Ollama is running locally (`ollama serve`)."],
  },
};

async function main() {
  if (process.argv.includes("--check")) {
    const cfg = loadConfig();
    console.log(
      `Wizard syntax/config check OK. Preset=${cfg.activePreset}, Model=${cfg.model}, KeyConfigured=${Boolean(cfg.apiKey)}`
    );
    return;
  }

  const prompt = createPrompt();
  try {
    console.log(`${C.bold}${C.cyan}`);
    console.log("╔══════════════════════════════════════════════════════════╗");
    console.log("║       Antigravity Offload Worker — Setup Wizard          ║");
    console.log("╚══════════════════════════════════════════════════════════╝");
    console.log(`${C.reset}This wizard configures your worker API, verifies the live connection,`);
    console.log("and runs a small real test with verifiable token & citation metrics.");

    const rawCfg = readRawConfigFile();
    rawCfg.presets = {
      ...structuredClone(DEFAULT_PRESETS),
      ...(rawCfg.presets || {}),
    };

    // STEP 1: Choose provider
    banner("Step 1/5 — Choose Your Worker Provider");
    console.log(`  1) ${PROVIDER_INFO.meta.label} ${C.green}(Recommended until Dec 15)${C.reset}`);
    console.log(`  2) ${PROVIDER_INFO.openrouter.label}`);
    console.log(`  3) ${PROVIDER_INFO.ollama.label}`);
    console.log(`${C.dim}Current preset: ${rawCfg.activePreset || "meta"}${C.reset}`);

    const choice = await prompt.ask("\nSelect provider [1/2/3] (Enter for 1): ");
    let presetName = "meta";
    if (choice === "2") presetName = "openrouter";
    else if (choice === "3") presetName = "ollama";

    rawCfg.activePreset = presetName;
    const preset = rawCfg.presets[presetName];
    const info = PROVIDER_INFO[presetName];
    ok(`Selected: ${info.label}`);

    // STEP 2: API key & optional model override
    banner("Step 2/5 — Configure API Key (Stored Locally Only)");
    if (presetName !== "ollama") {
      console.log("How to get your key:");
      for (const line of info.portalSteps) {
        console.log(`  ${line}`);
      }
      if (info.portalUrl) {
        const openAns = await prompt.ask(`\nOpen ${info.portalUrl} in your browser now? [y/N]: `);
        if (/^y(es)?$/i.test(openAns)) {
          if (openUrlInBrowser(info.portalUrl)) {
            ok(`Opened ${info.portalUrl} in your browser.`);
          } else {
            warn(`Could not auto-open browser. Please open ${info.portalUrl} manually.`);
          }
        }
      }

      console.log(`\nCurrent saved key: ${C.dim}${maskKey(preset.apiKey)}${C.reset}`);
      let entered = "";
      if (process.platform === "win32") {
        const modeAns = await prompt.ask(
          "How do you want to enter the key? [1] Read from Windows clipboard (easiest after copying)  [2] Type/paste masked  [Enter] Keep current: "
        );
        if (modeAns === "1") {
          try {
            entered = execFileSync(
              "powershell",
              ["-NoProfile", "-Command", "Get-Clipboard -Raw"],
              { encoding: "utf8" }
            )
              .trim()
              .replace(/^["']|["']$/g, "");
          } catch (err) {
            warn(`Could not read clipboard (${err.message}); falling back to manual paste.`);
          }
        } else if (modeAns === "2") {
          entered = (
            await prompt.askSecret("Paste your API key here (right-click to paste in cmd/PowerShell, masked with *): ")
          ).replace(/^["']|["']$/g, "");
        }
      } else {
        const keyPrompt = preset.apiKey
          ? "Paste new API key (masked), or press Enter to keep current: "
          : "Paste your API key here (input is masked with *): ";
        entered = (await prompt.askSecret(keyPrompt)).replace(/^["']|["']$/g, "");
      }
      if (entered) {
        preset.apiKey = entered;
        ok(`API key updated: ${maskKey(entered)}`);
      } else if (!preset.apiKey) {
        warn("No API key entered yet. You can re-run this wizard anytime once you copy your key.");
      } else {
        ok(`Keeping existing key: ${maskKey(preset.apiKey)}`);
      }
    } else {
      console.log(`Default Ollama model: ${preset.model}`);
      const customModel = await prompt.ask("Enter Ollama model name (or press Enter to keep default): ");
      if (customModel) preset.model = customModel;
    }

    saveRawConfigFile(rawCfg);
    ok(`Saved config to ${DEFAULT_CONFIG_PATH}`);
    console.log(`${C.dim}(Stored outside the plugin repository in plugin_data, and blocked by secret-filtering.)${C.reset}`);

    // STEP 3: Live connection test
    banner("Step 3/5 — Live Connection Test");
    const cfg = loadConfig();
    if (!cfg.apiKey && cfg.activePreset !== "ollama") {
      fail("Skipping live test because no API key is saved yet. Re-run setup once you have your key.");
      return;
    }

    console.log(`Calling ${cfg.baseUrl}/chat/completions with model "${cfg.model}"...`);
    let connected = false;
    try {
      const ping = await callWorkerChat(
        cfg,
        [{ role: "user", content: 'Reply with exactly the two words: "CONNECTION OK"' }],
        { maxTokens: 512, temperature: 0.2, reasoningEffort: cfg.reasoningEffort ? "minimal" : "" }
      );
      connected = true;
      ok(`Live API responded in ${(ping.latencyMs / 1000).toFixed(2)}s!`);
      console.log(`  Model returned by API : ${C.bold}${ping.modelReturned}${C.reset}`);
      console.log(`  Reply                 : ${ping.content}`);
      console.log(`  Tokens (in / out)     : ${ping.promptTokens} / ${ping.completionTokens}`);
    } catch (err) {
      fail(`Connection failed: ${err.message}`);
      console.log("\nTroubleshooting tips:");
      if (/billing_not_configured|HTTP 402/i.test(err.message)) {
        const urlMatch = err.message.match(/https:\/\/dev\.meta\.ai\/billing[^\s"']*/i);
        console.log("  - Your Meta API key IS valid, but Meta requires billing setup even for free promo tiers.");
        console.log(`  - Complete billing setup at: ${urlMatch ? urlMatch[0] : "https://dev.meta.ai/billing"}`);
        console.log("  - Prefer zero card setup? Re-run this wizard and pick option 2 (OpenRouter) or 3 (Local Ollama).");
      } else {
        console.log("  - Double-check that your API key was copied completely without extra spaces.");
        console.log("  - Confirm your account has API access enabled, or re-run and pick OpenRouter / Ollama.");
      }
      return;
    }

    // STEP 4: Small real-world smoke test
    if (connected) {
      banner("Step 4/5 — Small Real-World Test (Compression & Citation Proof)");
      console.log("Let's run 2 real tool calls (offload_read + offload_review) so you can see");
      console.log("real token offloading %, latency, and verified file:line citations:");
      console.log(`  1) Safe mini-test on this plugin's own files (${PLUGIN_ROOT}) ${C.green}(Recommended first)${C.reset}`);
      console.log("  2) Test on a custom project folder (e.g. Werewolf Assistant)");
      console.log("  3) Skip test for now");

      const testChoice = await prompt.ask("\nChoose test [1/2/3] (Enter for 1): ");
      if (testChoice !== "3") {
        let targetDir = PLUGIN_ROOT;
        if (testChoice === "2") {
          const customDir = (await prompt.ask("Enter full path to your project folder: ")).replace(/^["']|["']$/g, "");
          if (customDir && fs.existsSync(customDir)) {
            targetDir = path.resolve(customDir);
          } else {
            warn("Folder not found; falling back to the plugin's own files.");
          }
        }

        console.log(`\n${C.cyan}[Test 1/2] Running offload_read on: ${targetDir}${C.reset}`);
        const readOut = await runOffloadRead({
          cwd: targetDir,
          paths: ["."],
          max_files: 15,
          question:
            "Summarize the architecture and key files in 5 concise bullet points. Cite exact file:line ranges for every bullet.",
        });
        console.log("\n" + readOut);

        const sample = collectFiles(["."], { cwd: targetDir, maxFiles: 5 });
        const reviewTargets = fs.existsSync(path.join(targetDir, "scripts", "core.mjs"))
          ? ["scripts/core.mjs"]
          : sample.files.slice(0, 2).map((f) => f.displayPath);

        if (reviewTargets.length > 0) {
          console.log(`\n${C.cyan}[Test 2/2] Running offload_review on: ${reviewTargets.join(", ")}${C.reset}`);
          const reviewOut = await runOffloadReview({
            cwd: targetDir,
            paths: reviewTargets,
            focus: "concrete bugs, edge cases, or error-handling flaws",
          });
          console.log("\n" + reviewOut);
        }

        console.log(`\n${C.cyan}[Verified Telemetry Summary]${C.reset}`);
        console.log(runOffloadStats({}));
      }
    }

    // STEP 5: Final checklist inside Antigravity
    banner("Step 5/5 — Final Verification Inside Antigravity");
    console.log("You're all set! Here are the last 2 checks inside Antigravity:");
    console.log("  1. Open Customizations -> Plugins -> Offload Worker and confirm it is Enabled.");
    console.log("  2. In a new Antigravity chat (or your current one), ask:");
    console.log(`     ${C.bold}"Run offload_stats to verify the offload-worker MCP is connected."${C.reset}`);
    console.log("  3. Optional A/B Proof: Run the same task on Werewolf Assistant with and without");
    console.log("     offload_read, then compare Antigravity's Usage panel + Context Intelligence.\n");
    ok("Setup wizard completed.");
  } finally {
    prompt.close();
  }
}

main().catch((err) => {
  fail(err.message);
  process.exit(1);
});
