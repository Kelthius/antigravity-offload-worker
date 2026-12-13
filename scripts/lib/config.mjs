import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isAllowedBaseUrl } from "./security.mjs";
import { callWorkerChat } from "./client.mjs";

const __libDir = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__libDir, "..", "..");
export const LEGACY_CONFIG_PATH = path.resolve(PLUGIN_ROOT, "offload-worker.config.json");

export const DEFAULT_PRESETS = {
  meta: {
    baseUrl: "https://api.meta.ai/v1",
    model: "muse-ember-1.1",
    reasoningEffort: "auto",
    maxInputBytes: 600_000,
    apiKeyEnv: ["OFFLOAD_API_KEY", "META_API_KEY", "MODEL_API_KEY"],
    pricingPerMillion: { input: 0.0, output: 0.0 },
    rateLimits: { rpm: 150, tpm: 3_000_000, rpd: null },
    portalUrl: "https://dev.meta.ai",
    portalHint: "Sign in at dev.meta.ai -> API Keys -> Create Key",
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    model: "meta/muse-ember-1.1:free",
    reasoningEffort: "auto",
    maxInputBytes: 400_000,
    apiKeyEnv: ["OFFLOAD_API_KEY", "OPENROUTER_API_KEY"],
    pricingPerMillion: { input: 0.0, output: 0.0 },
    rateLimits: { rpm: 20, tpm: null, rpd: 50 },
    portalUrl: "https://openrouter.ai/keys",
    portalHint: "Sign in at openrouter.ai/keys -> Create Key (no card required)",
  },
  ollama: {
    baseUrl: "http://localhost:11434/v1",
    model: "qwen2.5-coder:14b",
    reasoningEffort: "",
    maxInputBytes: 120_000,
    apiKeyEnv: ["OFFLOAD_API_KEY"],
    pricingPerMillion: { input: 0.0, output: 0.0 },
    rateLimits: { rpm: null, tpm: null, rpd: null },
    portalUrl: "",
    portalHint: "Make sure Ollama is running locally (ollama serve)",
  },
};

export function safeInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function resolveDataDirPath(dataDir) {
  const clean = typeof dataDir === "string" ? dataDir.trim() : "";
  if (clean && clean !== "${PLUGIN_DATA}") {
    return path.resolve(clean);
  }
  return path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "offload-worker");
}

export function getDataDir(dataDir) {
  const dir = resolveDataDirPath(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDefaultConfigPath(dataDir) {
  return path.join(resolveDataDirPath(dataDir), "config.json");
}

// Pure path string — intentionally no fs.mkdirSync side effect on module import.
export const DEFAULT_CONFIG_PATH = getDefaultConfigPath();

function readExistingConfigOrBackup(targetPath) {
  const srcPath = fs.existsSync(targetPath)
    ? targetPath
    : fs.existsSync(LEGACY_CONFIG_PATH)
      ? LEGACY_CONFIG_PATH
      : null;
  if (!srcPath) return {};
  try {
    return JSON.parse(fs.readFileSync(srcPath, "utf8"));
  } catch (err) {
    const backup = `${srcPath}.corrupt-${Date.now()}`;
    try {
      fs.copyFileSync(srcPath, backup);
    } catch {
      // ignore backup failure
    }
    throw new Error(`Existing config ${srcPath} contains invalid JSON (backed up to ${backup}): ${err.message}`);
  }
}

function resolveConfigFilePath(configPath, dataDir) {
  if (configPath) return path.resolve(configPath);
  const primary = getDefaultConfigPath(dataDir);
  if (fs.existsSync(primary)) return primary;
  if (dataDir) {
    const globalPrimary = getDefaultConfigPath();
    if (fs.existsSync(globalPrimary)) return globalPrimary;
  }
  if (fs.existsSync(LEGACY_CONFIG_PATH)) return LEGACY_CONFIG_PATH;
  return primary;
}

export function resolveReasoningEffort(cfg, toolName) {
  const setting = String(cfg.reasoningEffort ?? "").trim();
  if (!setting) return "";
  if (setting === "auto") {
    if (toolName === "offload_read" || toolName === "offload_log" || toolName === "offload_batch") {
      return "low";
    }
    return "medium";
  }
  return setting;
}

export function loadConfig(configPath, dataDir) {
  const resolvedPath = resolveConfigFilePath(configPath, dataDir);
  let fileCfg = {};
  if (fs.existsSync(resolvedPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
    } catch (err) {
      throw new Error(`Invalid JSON in ${resolvedPath}: ${err.message}`);
    }
  }

  const requestedPreset = process.env.OFFLOAD_PRESET || fileCfg.activePreset || "meta";
  const hasKnownPreset =
    Object.prototype.hasOwnProperty.call(DEFAULT_PRESETS, requestedPreset) ||
    Object.prototype.hasOwnProperty.call(fileCfg.presets || {}, requestedPreset);
  const activePreset = hasKnownPreset ? requestedPreset : "meta";
  const defaultPreset = DEFAULT_PRESETS[activePreset] || DEFAULT_PRESETS.meta;
  const userPreset = (fileCfg.presets && fileCfg.presets[activePreset]) || {};
  const preset = {
    ...defaultPreset,
    ...userPreset,
  };

  const baseUrl = String(process.env.OFFLOAD_BASE_URL || fileCfg.baseUrl || preset.baseUrl || "")
    .trim()
    .replace(/\/+$/, "");

  if (!isAllowedBaseUrl(baseUrl)) {
    throw new Error(
      `Invalid baseUrl "${baseUrl}": must use https:// (http:// is allowed only for localhost, 127.0.0.1, or [::1]).`
    );
  }

  const model = process.env.OFFLOAD_MODEL || fileCfg.model || preset.model;

  let apiKey = process.env.OFFLOAD_API_KEY || "";
  if (!apiKey && Array.isArray(preset.apiKeyEnv)) {
    for (const envName of preset.apiKeyEnv) {
      if (process.env[envName]) {
        apiKey = process.env[envName];
        break;
      }
    }
  }
  if (!apiKey && preset.apiKey) apiKey = preset.apiKey;
  if (!apiKey && fileCfg.apiKey) apiKey = fileCfg.apiKey;

  const maxConcurrency = safeInt(process.env.OFFLOAD_MAX_CONCURRENCY ?? fileCfg.maxConcurrency, 4, 1, 8);
  const timeoutMs = safeInt(process.env.OFFLOAD_TIMEOUT_MS ?? fileCfg.timeoutMs, 90000, 5000, 300000);
  const maxInputBytes = safeInt(
    process.env.OFFLOAD_MAX_INPUT_BYTES ?? fileCfg.maxInputBytes ?? preset.maxInputBytes,
    defaultPreset.maxInputBytes || 600_000,
    8192,
    5_000_000
  );
  const pricingPerMillion = fileCfg.pricingPerMillion || preset.pricingPerMillion || { input: 0, output: 0 };
  const reasoningEffort =
    process.env.OFFLOAD_REASONING_EFFORT ?? fileCfg.reasoningEffort ?? preset.reasoningEffort ?? "";
  const rateLimits = preset.rateLimits || defaultPreset.rateLimits || { rpm: null, tpm: null, rpd: null };
  const allowedRoots = Array.isArray(fileCfg.allowedRoots)
    ? fileCfg.allowedRoots.filter((r) => typeof r === "string" && r.trim()).map((r) => path.resolve(r))
    : [];

  const presetsSummary = {};
  const mergedKeys = new Set([...Object.keys(DEFAULT_PRESETS), ...Object.keys(fileCfg.presets || {})]);
  for (const name of mergedKeys) {
    const baseDef = DEFAULT_PRESETS[name] || {};
    const p = {
      ...baseDef,
      ...((fileCfg.presets && fileCfg.presets[name]) || {}),
    };
    let hasKey = Boolean(p.apiKey);
    if (!hasKey && Array.isArray(p.apiKeyEnv)) {
      hasKey = p.apiKeyEnv.some((e) => Boolean(process.env[e]));
    }
    presetsSummary[name] = {
      baseUrl: p.baseUrl || "",
      model: p.model || "",
      reasoningEffort: p.reasoningEffort ?? "",
      maxInputBytes: safeInt(p.maxInputBytes, baseDef.maxInputBytes || 600_000, 8192, 5_000_000),
      apiKeyConfigured: name === "ollama" ? true : hasKey,
      rateLimits: p.rateLimits || baseDef.rateLimits || { rpm: null, tpm: null, rpd: null },
      portalUrl: p.portalUrl ?? baseDef.portalUrl ?? "",
      portalHint: p.portalHint ?? baseDef.portalHint ?? "",
    };
  }

  return {
    configPath: resolvedPath,
    activePreset,
    baseUrl,
    model,
    apiKey,
    apiKeyConfigured: activePreset === "ollama" ? true : Boolean(apiKey),
    reasoningEffort,
    maxConcurrency,
    timeoutMs,
    maxInputBytes,
    pricingPerMillion,
    rateLimits,
    allowedRoots,
    presetsSummary,
  };
}

export function writeSecureJson(targetPath, obj) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, JSON.stringify(obj, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // ignore chmod failures on restricted filesystems
    }
  }
}

export function updateSettings(dataDir, configPath, patch = {}) {
  const targetPath = configPath ? path.resolve(configPath) : getDefaultConfigPath(dataDir);
  const raw = readExistingConfigOrBackup(targetPath);

  raw.presets = {
    ...structuredClone(DEFAULT_PRESETS),
    ...(raw.presets || {}),
  };

  if (typeof patch.activePreset === "string" && raw.presets[patch.activePreset]) {
    raw.activePreset = patch.activePreset;
  } else if (!raw.activePreset) {
    raw.activePreset = "meta";
  }

  const active = raw.presets[raw.activePreset] || (raw.presets[raw.activePreset] = {});
  if (typeof patch.model === "string" && patch.model.trim()) {
    active.model = patch.model.trim();
  }
  if (typeof patch.baseUrl === "string" && patch.baseUrl.trim()) {
    if (!isAllowedBaseUrl(patch.baseUrl)) {
      throw new Error("baseUrl must use https:// (http:// is allowed only for localhost, 127.0.0.1, or [::1]).");
    }
    active.baseUrl = patch.baseUrl.trim().replace(/\/+$/, "");
  }
  if (typeof patch.reasoningEffort === "string") {
    const allowed = new Set(["", "auto", "minimal", "low", "medium", "high", "xhigh", "max"]);
    if (allowed.has(patch.reasoningEffort.trim())) {
      active.reasoningEffort = patch.reasoningEffort.trim();
    }
  }
  if (patch.maxConcurrency !== undefined) {
    raw.maxConcurrency = safeInt(patch.maxConcurrency, raw.maxConcurrency || 4, 1, 8);
  }
  if (patch.timeoutMs !== undefined) {
    raw.timeoutMs = safeInt(patch.timeoutMs, raw.timeoutMs || 90000, 5000, 300000);
  }
  if (patch.maxInputBytes !== undefined) {
    active.maxInputBytes = safeInt(patch.maxInputBytes, active.maxInputBytes || 600_000, 8192, 5_000_000);
  }

  writeSecureJson(targetPath, raw);
  return loadConfig(targetPath, dataDir);
}

/**
 * Write-only API key setter for the in-app Setup Wizard and CLI setup.
 * Saves the key strictly to plugin_data/config.json (0600 on POSIX) and optionally runs a live connection ping.
 */
export async function saveApiKeyAndTest(
  dataDir,
  configPath,
  { preset = "meta", apiKey = "", model = "", baseUrl = "", testConnection = true } = {}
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
