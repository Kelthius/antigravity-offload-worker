import path from "node:path";
import {
  DEFAULT_PRESETS,
  getDefaultConfigPath,
  loadConfig,
  readExistingConfigOrBackup,
  writeSecureJson,
} from "./config.mjs";
import { isAllowedBaseUrl } from "./security.mjs";
import { callWorkerChat } from "./client.mjs";

/**
 * Write-only API key setter for the in-app Setup Wizard and CLI setup.
 * Lives outside config.mjs to keep config persistence decoupled from HTTP client I/O.
 */
export async function saveApiKeyAndTest(
  dataDir,
  configPath,
  { preset = "meta", apiKey = "", model = "", baseUrl = "", testConnection = true, signal } = {}
) {
  const targetPath = configPath ? path.resolve(configPath) : getDefaultConfigPath(dataDir);
  const raw = readExistingConfigOrBackup(targetPath);

  raw.presets = {
    ...structuredClone(DEFAULT_PRESETS),
    ...(raw.presets || {}),
  };

  const presetName = Object.prototype.hasOwnProperty.call(raw.presets, preset) ? preset : "meta";
  raw.activePreset = presetName;
  const target = raw.presets[presetName];

  const cleanedKey = String(apiKey || "").trim().replace(/^["']|["']$/g, "");
  if (cleanedKey) {
    target.apiKey = cleanedKey;
  }
  if (typeof model === "string" && model.trim()) {
    target.model = model.trim();
  }
  if (typeof baseUrl === "string" && baseUrl.trim()) {
    if (!isAllowedBaseUrl(baseUrl)) {
      throw new Error("baseUrl must use https:// (http:// is allowed only for localhost, 127.0.0.1, or [::1]).");
    }
    target.baseUrl = baseUrl.trim().replace(/\/+$/, "");
  }

  writeSecureJson(targetPath, raw);
  const cfg = loadConfig(targetPath, dataDir);

  if (!testConnection) {
    return { ok: true, tested: false, preset: cfg.activePreset, model: cfg.model };
  }

  if (!cfg.apiKey && cfg.activePreset !== "ollama") {
    return {
      ok: false,
      tested: true,
      preset: cfg.activePreset,
      model: cfg.model,
      error: `No API key saved for "${cfg.activePreset}".`,
    };
  }

  try {
    const ping = await callWorkerChat(
      cfg,
      [{ role: "user", content: 'Reply with exactly: "OK"' }],
      {
        maxTokens: 512,
        temperature: 0.2,
        reasoningEffort: cfg.reasoningEffort ? "minimal" : "",
        signal,
      }
    );
    return {
      ok: true,
      tested: true,
      preset: cfg.activePreset,
      modelReturned: ping.modelReturned,
      latencyMs: ping.latencyMs,
    };
  } catch (err) {
    const msg = String(err.message || err);
    const billingMatch = msg.match(/https:\/\/dev\.meta\.ai\/billing[^\s"']*/i);
    return {
      ok: false,
      tested: true,
      preset: cfg.activePreset,
      model: cfg.model,
      billingUrl: billingMatch
        ? billingMatch[0]
        : /billing_not_configured|HTTP 402/i.test(msg)
          ? "https://dev.meta.ai/billing"
          : null,
      error: msg.slice(0, 320),
    };
  }
}
