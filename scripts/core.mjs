import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __coreDir = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__coreDir, "..");
export const LEGACY_CONFIG_PATH = path.resolve(PLUGIN_ROOT, "offload-worker.config.json");
export const SERVER_SESSION_ID = `s-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 4)}`;

export const DEFAULT_PRESETS = {
  meta: {
    baseUrl: "https://api.meta.ai/v1",
    model: "muse-ember-1.1",
    reasoningEffort: "auto",
    apiKeyEnv: ["OFFLOAD_API_KEY", "META_API_KEY", "MODEL_API_KEY"],
    pricingPerMillion: { input: 0.0, output: 0.0 },
    rateLimits: { rpm: 150, tpm: 3_000_000, rpd: null },
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    model: "meta/muse-ember-1.1:free",
    reasoningEffort: "auto",
    apiKeyEnv: ["OFFLOAD_API_KEY", "OPENROUTER_API_KEY"],
    pricingPerMillion: { input: 0.0, output: 0.0 },
    rateLimits: { rpm: 20, tpm: null, rpd: 50 },
  },
  ollama: {
    baseUrl: "http://localhost:11434/v1",
    model: "qwen2.5-coder:14b",
    reasoningEffort: "",
    apiKeyEnv: ["OFFLOAD_API_KEY"],
    pricingPerMillion: { input: 0.0, output: 0.0 },
    rateLimits: { rpm: null, tpm: null, rpd: null },
  },
};

const IGNORED_DIRS = new Set([
  ".git",
  ".claude",
  ".github",
  ".scratch",
  ".wrangler",
  ".agents",
  ".agent",
  "node_modules",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "out",
  "coverage",
  "test-results",
  "playwright-report",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vscode",
  "target",
  ".dart_tool",
  ".gradle",
]);

const IGNORED_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "skills-lock.json",
]);

const SECRET_FILE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.env$/i,
  /^\.envrc$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)/i,
  /(secret|credential|apikey|api_key)/i,
  /(^|[._-])(token|tokens)([._-]|$)/i,
  /^offload-worker(\.config)?\.json$/i,
];

const CONTENT_SECRET_PATTERNS = [
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: "[REDACTED_PRIVATE_KEY]",
  },
  { re: /\bLLM_[A-Za-z0-9_-]{20,}\b/g, replace: "[REDACTED_META_KEY]" },
  { re: /\bsk-(?:proj-|or-v1-|ant-api\d*-)?[A-Za-z0-9_-]{20,}\b/g, replace: "[REDACTED_API_KEY]" },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: "[REDACTED_AWS_KEY]" },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replace: "[REDACTED_GH_TOKEN]" },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, replace: "[REDACTED_SLACK_TOKEN]" },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: "[REDACTED_GOOGLE_KEY]" },
  {
    re: /(["']?Authorization["']?\s*[:=]\s*["']?Bearer\s+)[A-Za-z0-9._~+/-]{16,}/gi,
    replace: "$1[REDACTED_BEARER]",
  },
  {
    re: /(["']?(?:api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|password)["']?\s*[:=]\s*["'])([^"'\r\n]{12,})(["'])/gi,
    replace: "$1[REDACTED_SECRET]$3",
  },
];

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svgz",
  ".mp3", ".wav", ".ogg", ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar", ".jar", ".war",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".wasm", ".pyc", ".class",
  ".ttf", ".otf", ".woff", ".woff2", ".eot", ".sqlite", ".db", ".lockb",
]);

export function redactSecrets(text) {
  if (!text || typeof text !== "string") return { text: "", redactionsCount: 0 };
  let out = text;
  let redactionsCount = 0;
  for (const { re, replace } of CONTENT_SECRET_PATTERNS) {
    re.lastIndex = 0;
    const matches = out.match(re);
    if (matches && matches.length > 0) {
      redactionsCount += matches.length;
      out = out.replace(re, replace);
    }
  }
  return { text: out, redactionsCount };
}

export function getDataDir(dataDir) {
  const clean = typeof dataDir === "string" ? dataDir.trim() : "";
  const dir =
    clean && clean !== "${PLUGIN_DATA}"
      ? path.resolve(clean)
      : path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "offload-worker");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDefaultConfigPath(dataDir) {
  return path.join(getDataDir(dataDir), "config.json");
}

export const DEFAULT_CONFIG_PATH = getDefaultConfigPath();

export function isSecretPath(filePath) {
  const norm = String(filePath || "").replace(/\\/g, "/");
  const base = path.basename(norm);
  if (SECRET_FILE_PATTERNS.some((re) => re.test(base))) return true;
  if (/\/\.ssh\//i.test(norm)) return true;
  if (/\/plugin_data\/offload-worker\/config\.json$/i.test(norm)) return true;
  if (/\/\.antigravity-offload\/config\.json$/i.test(norm)) return true;
  return false;
}

function isAllowedBaseUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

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

export function isBinaryPath(filePath) {
  return BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function safeInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function detectProjectName(cwd) {
  if (!cwd) return "general";
  let dir = path.resolve(cwd);
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isFile()) {
      dir = path.dirname(dir);
    }
  } catch {
    return path.basename(dir) || "general";
  }
  let cur = dir;
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(cur, ".git")) ||
      fs.existsSync(path.join(cur, "package.json")) ||
      fs.existsSync(path.join(cur, "plugin.json"))
    ) {
      return path.basename(cur) || "general";
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.basename(dir) || "general";
}

function resolveConfigFilePath(configPath, dataDir) {
  if (configPath) return path.resolve(configPath);
  const primary = getDefaultConfigPath(dataDir);
  if (fs.existsSync(primary)) return primary;
  const globalPrimary = getDefaultConfigPath();
  if (fs.existsSync(globalPrimary)) return globalPrimary;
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

  const requestedPreset =
    process.env.OFFLOAD_PRESET || fileCfg.activePreset || "meta";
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

  const baseUrl = (
    process.env.OFFLOAD_BASE_URL ||
    fileCfg.baseUrl ||
    preset.baseUrl
  ).replace(/\/+$/, "");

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

  const maxConcurrency = safeInt(
    process.env.OFFLOAD_MAX_CONCURRENCY ?? fileCfg.maxConcurrency,
    4,
    1,
    8
  );
  const timeoutMs = safeInt(
    process.env.OFFLOAD_TIMEOUT_MS ?? fileCfg.timeoutMs,
    90000,
    5000,
    300000
  );
  const pricingPerMillion = fileCfg.pricingPerMillion ||
    preset.pricingPerMillion || { input: 0, output: 0 };
  const reasoningEffort =
    process.env.OFFLOAD_REASONING_EFFORT ??
    fileCfg.reasoningEffort ??
    preset.reasoningEffort ??
    "";
  const rateLimits = preset.rateLimits || defaultPreset.rateLimits || { rpm: null, tpm: null, rpd: null };
  const allowedRoots = Array.isArray(fileCfg.allowedRoots)
    ? fileCfg.allowedRoots.filter((r) => typeof r === "string" && r.trim()).map((r) => path.resolve(r))
    : [];

  const presetsSummary = {};
  const mergedKeys = new Set([
    ...Object.keys(DEFAULT_PRESETS),
    ...Object.keys(fileCfg.presets || {}),
  ]);
  for (const name of mergedKeys) {
    const p = {
      ...(DEFAULT_PRESETS[name] || {}),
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
      apiKeyConfigured: name === "ollama" ? true : hasKey,
      rateLimits: p.rateLimits || (DEFAULT_PRESETS[name]?.rateLimits ?? { rpm: null, tpm: null, rpd: null }),
    };
  }

  return {
    configPath: resolvedPath,
    activePreset,
    baseUrl,
    model,
    apiKey,
    reasoningEffort,
    maxConcurrency,
    timeoutMs,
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
      throw new Error("baseUrl must use https:// (http:// is allowed only for localhost/127.0.0.1).");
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

  writeSecureJson(targetPath, raw);
  return loadConfig(targetPath, dataDir);
}

/**
 * Write-only API key setter for the in-app Setup Wizard (app-only MCP tool, never visible to the LLM).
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
      throw new Error("baseUrl must use https:// (http:// is allowed only for localhost/127.0.0.1).");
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
      billingUrl: billingMatch ? billingMatch[0] : /billing_not_configured|HTTP 402/i.test(msg) ? "https://dev.meta.ai/billing" : null,
      error: msg.slice(0, 320),
    };
  }
}

// ── Per-Conversation / Manual Session State ──────────────────────────────────

function getSessionStatePath(dataDir) {
  return path.join(getDataDir(dataDir), "session.json");
}

export function getActiveSessionState(dataDir) {
  const p = getSessionStatePath(dataDir);
  if (fs.existsSync(p)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
      if (parsed && typeof parsed.id === "string" && parsed.id.trim()) {
        return parsed;
      }
    } catch {
      // ignore
    }
  }
  return { id: SERVER_SESSION_ID, label: "Current Session", createdAt: new Date().toISOString(), explicit: false };
}

export function startNewSession(dataDir, label = "") {
  const state = {
    id: `s-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 4)}`,
    label: (label || "").trim() || `Session ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
    createdAt: new Date().toISOString(),
    explicit: true,
  };
  try {
    fs.writeFileSync(getSessionStatePath(dataDir), JSON.stringify(state, null, 2) + "\n", "utf8");
  } catch (err) {
    process.stderr.write(`[offload-worker] Failed to write session.json: ${err.message}\n`);
  }
  return state;
}

function resolveCallSessionId(dataDir, requestedSessionId) {
  const clean = typeof requestedSessionId === "string" ? requestedSessionId.trim() : "";
  if (clean) {
    const cur = getActiveSessionState(dataDir);
    if (cur.id !== clean) {
      try {
        fs.writeFileSync(
          getSessionStatePath(dataDir),
          JSON.stringify(
            { id: clean, label: `Chat ${clean.slice(0, 8)}`, createdAt: new Date().toISOString(), explicit: true },
            null,
            2
          ) + "\n",
          "utf8"
        );
      } catch {
        // ignore
      }
    }
    return clean;
  }
  const cur = getActiveSessionState(dataDir);
  return cur.id;
}

// ── File Collection & Path Safety ────────────────────────────────────────────

function isWithinAllowedRoots(realPath, allowedRoots) {
  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) return true;
  const norm = (p) => {
    let resolved = path.resolve(p);
    try {
      resolved = fs.realpathSync(resolved);
    } catch {
      // keep resolved
    }
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const target = norm(realPath);
  return allowedRoots.some((root) => {
    const r = norm(root);
    const prefix = r.endsWith(path.sep) ? r : r + path.sep;
    return target === r || target.startsWith(prefix);
  });
}

function globToRegex(pattern) {
  const normalized = pattern.replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^$()|[]{}".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re, process.platform === "win32" ? "i" : "");
}

function walkDir(dir, results, maxFiles) {
  if (results.length >= maxFiles) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (results.length >= maxFiles) break;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(full, results, maxFiles);
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
}

function filePriorityRank(absPath, explicitSet) {
  const key = process.platform === "win32" ? absPath.toLowerCase() : absPath;
  if (explicitSet.has(key)) return 0;
  const norm = absPath.replace(/\\/g, "/").toLowerCase();
  const base = path.basename(norm);
  if (
    /(^|\/)(__tests__|__mocks__|fixtures|snapshots|testdata|e2e)\//.test(norm) ||
    /\.(test|spec|stories)\.[a-z0-9]+$/.test(base) ||
    /^ticket-.*\.json$/.test(base)
  ) {
    return 3;
  }
  if (/\.(md|txt|json|jsonc|yaml|yml|toml)$/.test(base)) {
    return base === "package.json" || base === "wrangler.jsonc" || base === "plugin.json" ? 1 : 2;
  }
  return 1;
}

export function collectFiles(
  rawPaths,
  { cwd = process.cwd(), maxFiles = 40, maxBytes = 600000, allowedRoots = [] } = {}
) {
  const safeMaxFiles = safeInt(maxFiles, 40, 1, 200);
  const safeMaxBytes = safeInt(maxBytes, 600000, 1024, 5_000_000);
  const baseDir = path.resolve(cwd);
  const candidateFiles = [];
  const seen = new Set();
  const explicitSet = new Set();
  const skipped = [];

  const addCandidate = (absPath, isExplicit = false) => {
    const resolved = path.resolve(absPath);
    const dedupKey = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (isExplicit) explicitSet.add(dedupKey);
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    candidateFiles.push(resolved);
  };

  for (const raw of rawPaths || []) {
    const isGlob = /[*?]/.test(raw);
    if (isGlob) {
      const normalized = raw.replace(/\\/g, "/");
      const firstWild = normalized.search(/[*?]/);
      const prefix = normalized.slice(0, firstWild);
      const lastSlash = prefix.lastIndexOf("/");
      const rootPart = lastSlash >= 0 ? prefix.slice(0, lastSlash) : "";
      const searchRoot = path.isAbsolute(rootPart)
        ? rootPart
        : path.resolve(baseDir, rootPart || ".");
      const all = [];
      walkDir(searchRoot, all, safeMaxFiles * 12);
      const fullPattern = path.isAbsolute(raw)
        ? normalized
        : path.resolve(baseDir, raw).replace(/\\/g, "/");
      const regex = globToRegex(fullPattern);
      for (const file of all) {
        if (regex.test(file.replace(/\\/g, "/"))) {
          addCandidate(file, false);
        }
      }
      continue;
    }

    const resolved = path.isAbsolute(raw) ? raw : path.resolve(baseDir, raw);
    if (!fs.existsSync(resolved)) {
      skipped.push({ path: raw, reason: "not_found" });
      continue;
    }
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch (err) {
      skipped.push({ path: raw, reason: `stat_error:${err.code || err.message}` });
      continue;
    }
    if (stat.isDirectory()) {
      const dirFiles = [];
      walkDir(resolved, dirFiles, safeMaxFiles * 8);
      for (const f of dirFiles) addCandidate(f, false);
    } else if (stat.isFile()) {
      addCandidate(resolved, true);
    }
  }

  candidateFiles.sort((a, b) => {
    const ra = filePriorityRank(a, explicitSet);
    const rb = filePriorityRank(b, explicitSet);
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });

  const files = [];
  let totalBytes = 0;

  for (const absPath of candidateFiles) {
    if (files.length >= safeMaxFiles) {
      skipped.push({ path: absPath, reason: "max_files_reached" });
      continue;
    }
    let realPath = absPath;
    try {
      realPath = fs.realpathSync(absPath);
    } catch {
      // keep absPath
    }
    if (!isWithinAllowedRoots(realPath, allowedRoots)) {
      skipped.push({ path: absPath, reason: "outside_allowed_roots" });
      continue;
    }
    if (isSecretPath(absPath) || isSecretPath(realPath)) {
      skipped.push({ path: absPath, reason: "secret_blocked" });
      continue;
    }
    if (isBinaryPath(absPath) || isBinaryPath(realPath) || IGNORED_FILES.has(path.basename(absPath))) {
      skipped.push({ path: absPath, reason: "binary_or_lock_skipped" });
      continue;
    }
    let buf;
    try {
      buf = fs.readFileSync(realPath);
    } catch (err) {
      skipped.push({ path: absPath, reason: `read_error:${err.code || err.message}` });
      continue;
    }
    if (buf.includes(0)) {
      skipped.push({ path: absPath, reason: "binary_nul_skipped" });
      continue;
    }
    if (totalBytes + buf.length > safeMaxBytes) {
      skipped.push({ path: absPath, reason: "max_bytes_reached" });
      continue;
    }
    const content = buf.toString("utf8");
    const lines = content.split(/\r?\n/);
    const relPath = path.relative(baseDir, absPath).replace(/\\/g, "/");
    const displayPath = relPath.startsWith("..") ? absPath.replace(/\\/g, "/") : relPath;
    files.push({
      absPath,
      displayPath,
      bytes: buf.length,
      lineCount: lines.length,
      content,
    });
    totalBytes += buf.length;
  }

  return { files, skipped, totalBytes, baseDir };
}

export function formatNumberedFiles(files) {
  return files
    .map((f) => {
      const numbered = f.content
        .split(/\r?\n/)
        .map((line, idx) => `L${idx + 1}: ${line}`)
        .join("\n");
      return `=== FILE: ${f.displayPath} (${f.lineCount} lines) ===\n${numbered}`;
    })
    .join("\n\n");
}

export function verifyCitations(answerText, files) {
  const byDisplay = new Map();
  const byBase = new Map();
  for (const f of files) {
    const norm = f.displayPath.replace(/\\/g, "/").toLowerCase();
    byDisplay.set(norm, f);
    const absNorm = f.absPath.replace(/\\/g, "/").toLowerCase();
    byDisplay.set(absNorm, f);
    const base = path.basename(norm);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(f);
  }

  const citationRe =
    /(?:`|\b)([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]{1,10}):L?(\d+)(?:-L?(\d+))?(?:`|\b)/g;

  let total = 0;
  let verified = 0;
  const invalid = [];
  const seen = new Set();

  let m;
  while ((m = citationRe.exec(answerText || "")) !== null) {
    const rawFile = m[1].replace(/\\/g, "/").replace(/^\.\//, "");
    const startLine = Number(m[2]);
    const endLine = m[3] ? Number(m[3]) : startLine;
    const key = `${rawFile}:${startLine}-${endLine}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (/^https?$/i.test(rawFile)) continue;

    total += 1;
    const lower = rawFile.toLowerCase();
    let matchedFile = byDisplay.get(lower);
    if (!matchedFile) {
      const suffixMatches = [];
      for (const [k, f] of byDisplay.entries()) {
        if (k.endsWith("/" + lower) && !suffixMatches.includes(f)) {
          suffixMatches.push(f);
        }
      }
      if (suffixMatches.length === 1) matchedFile = suffixMatches[0];
    }
    if (!matchedFile) {
      const candidates = byBase.get(path.basename(lower)) || [];
      if (candidates.length === 1) matchedFile = candidates[0];
    }

    if (!matchedFile) {
      invalid.push(`${key} (file not in context)`);
    } else if (startLine < 1 || endLine < startLine || endLine > matchedFile.lineCount) {
      invalid.push(`${key} (out of range 1..${matchedFile.lineCount})`);
    } else {
      verified += 1;
    }
  }

  return { total, verified, invalid };
}

export async function callWorkerChat(
  cfg,
  messages,
  { maxTokens = 16384, temperature = 0.2, reasoningEffort, toolName = "" } = {}
) {
  if (!cfg.apiKey && cfg.activePreset !== "ollama") {
    throw new Error(
      `Missing API key for preset "${cfg.activePreset}". Run "node scripts/setup-wizard.mjs" (or add your key to ${cfg.configPath}).`
    );
  }

  // Always redact inline secret patterns from outbound messages before leaving the machine
  let totalRedactions = 0;
  const safeMessages = messages.map((m) => {
    if (typeof m.content !== "string") return m;
    const { text, redactionsCount } = redactSecrets(m.content);
    totalRedactions += redactionsCount;
    return { ...m, content: text };
  });

  const url = `${cfg.baseUrl}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  if (cfg.baseUrl.includes("openrouter.ai")) {
    headers["HTTP-Referer"] = "https://antigravity.google";
    headers["X-Title"] = "Antigravity Offload Worker";
  }

  const effort =
    reasoningEffort !== undefined ? reasoningEffort : resolveReasoningEffort(cfg, toolName);
  let currentMaxTokens = maxTokens;
  const maxAttempts = 3;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const payloadObj = {
      model: cfg.model,
      messages: safeMessages,
      temperature,
      max_tokens: currentMaxTokens,
    };
    if (effort) {
      payloadObj.reasoning_effort = effort;
    }
    const body = JSON.stringify(payloadObj);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    const start = Date.now();
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 800 * attempt));
          continue;
        }
        throw new Error(`HTTP ${res.status} from ${url}: ${errText.slice(0, 500)}`);
      }

      const data = await res.json();
      const latencyMs = Date.now() - start;
      const choice = data?.choices?.[0];
      const rawContent = choice?.message?.content;
      const content =
        typeof rawContent === "string"
          ? rawContent.trim()
          : Array.isArray(rawContent)
            ? rawContent.map((p) => (typeof p === "string" ? p : p?.text || "")).join("").trim()
            : "";
      const finishReason = choice?.finish_reason || "unknown";
      const usage = data?.usage || {};

      if (!content && finishReason === "length" && currentMaxTokens < 32768 && attempt < maxAttempts) {
        currentMaxTokens = Math.min(32768, currentMaxTokens * 2);
        continue;
      }

      if (!content) {
        throw new Error(
          `Worker returned empty content (finish_reason=${finishReason}, max_tokens=${currentMaxTokens}, completion_tokens=${usage.completion_tokens ?? "?"}).`
        );
      }

      return {
        content,
        modelReturned: data?.model || cfg.model,
        finishReason,
        latencyMs,
        effortUsed: effort || "default",
        redactionsCount: totalRedactions,
        promptTokens: Number(usage.prompt_tokens || 0),
        completionTokens: Number(usage.completion_tokens || 0),
        totalTokens: Number(usage.total_tokens || 0),
      };
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && /fetch failed|ECONNRESET|ETIMEDOUT/i.test(err.message)) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

// ── Telemetry, Active Jobs, Rate Limits & Sessions ───────────────────────────

export function getMetricsPath(dataDir) {
  return path.join(getDataDir(dataDir), "metrics.jsonl");
}

function getActivePath(dataDir) {
  return path.join(getDataDir(dataDir), "active.json");
}

const STALE_JOB_MS = 10 * 60 * 1000;

export function readActiveJobs(dataDir) {
  const activePath = getActivePath(dataDir);
  if (!fs.existsSync(activePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(activePath, "utf8"));
    const list = Array.isArray(raw) ? raw : [];
    const cutoff = Date.now() - STALE_JOB_MS;
    return list.filter((j) => j && typeof j.startedAt === "number" && j.startedAt > cutoff);
  } catch {
    return [];
  }
}

function writeActiveJobs(dataDir, jobs) {
  try {
    const activePath = getActivePath(dataDir);
    const tmp = `${activePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(jobs, null, 2), "utf8");
    try {
      fs.renameSync(tmp, activePath);
    } catch {
      fs.writeFileSync(activePath, JSON.stringify(jobs, null, 2), "utf8");
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
  } catch (err) {
    process.stderr.write(`[offload-worker] Failed to update active jobs: ${err.message}\n`);
  }
}

export function beginJob(dataDir, meta) {
  const id = crypto.randomUUID().slice(0, 8);
  const job = {
    id,
    startedAt: Date.now(),
    ...meta,
  };
  const current = readActiveJobs(dataDir);
  current.push(job);
  writeActiveJobs(dataDir, current);
  return id;
}

export function endJob(dataDir, id) {
  if (!id) return;
  const current = readActiveJobs(dataDir).filter((j) => j.id !== id);
  writeActiveJobs(dataDir, current);
}

export function clearMetrics(dataDir) {
  const metricsPath = getMetricsPath(dataDir);
  if (fs.existsSync(metricsPath)) {
    fs.writeFileSync(metricsPath, "", "utf8");
  }
  return { cleared: true, metricsPath };
}

export function recordMetric(dataDir, entry) {
  const record = {
    timestamp: new Date().toISOString(),
    status: "ok",
    sessionId: SERVER_SESSION_ID,
    project: "general",
    ...entry,
  };
  try {
    const metricsPath = getMetricsPath(dataDir);
    fs.appendFileSync(metricsPath, JSON.stringify(record) + "\n", "utf8");
  } catch (err) {
    process.stderr.write(`[offload-worker] Failed to write metric: ${err.message}\n`);
  }
  return record;
}

export const REFERENCE_PRIMARY_MODELS = [
  { id: "hydrogen", label: "Flash / Hydrogen", inputPerMillion: 1.5 },
  { id: "pro_sonnet", label: "Pro / Sonnet", inputPerMillion: 2.0 },
  { id: "flagship_opus", label: "Flagship / Opus", inputPerMillion: 4.0 },
];

export function computeSavingsComparison(totalRaw, totalReturned, workerCostUsd, postPromoWorkerUsd) {
  const tokensSaved = Math.max(0, totalRaw - totalReturned);
  const comparisons = REFERENCE_PRIMARY_MODELS.map((m) => {
    const withoutUsd = (totalRaw / 1_000_000) * m.inputPerMillion;
    const primaryAfterUsd = (totalReturned / 1_000_000) * m.inputPerMillion;
    const withNowUsd = primaryAfterUsd + workerCostUsd;
    const withPostPromoUsd = primaryAfterUsd + postPromoWorkerUsd;
    return {
      id: m.id,
      label: m.label,
      inputPerMillion: m.inputPerMillion,
      withoutOffloaderUsd: Number(withoutUsd.toFixed(4)),
      withOffloaderUsd: Number(withNowUsd.toFixed(4)),
      netSavedUsd: Number(Math.max(0, withoutUsd - withNowUsd).toFixed(4)),
      netSavedPostPromoUsd: Number(Math.max(0, withoutUsd - withPostPromoUsd).toFixed(4)),
    };
  });
  return { tokensSaved, comparisons };
}

function aggregateRows(rows) {
  let totalRaw = 0;
  let totalReturned = 0;
  let totalCompletion = 0;
  let totalLatency = 0;
  let citationsTotal = 0;
  let citationsVerified = 0;
  let totalCostUsd = 0;
  let errorCount = 0;
  let redactionsTotal = 0;
  const byToolMap = new Map();
  const modelsMap = new Map();

  for (const r of rows) {
    const isErr = r.status === "error";
    if (isErr) errorCount += 1;
    redactionsTotal += Number(r.redactionsCount || 0);
    const raw = isErr ? 0 : Number(r.rawTokensOffloaded || 0);
    const ret = isErr ? 0 : Number(r.returnedTokens || 0);
    const comp = isErr ? 0 : Number(r.completionTokens || 0);
    const lat = Number(r.latencyMs || 0);
    totalRaw += raw;
    totalReturned += ret;
    totalCompletion += comp;
    totalLatency += lat;
    citationsTotal += Number(r.citationsTotal || 0);
    citationsVerified += Number(r.citationsVerified || 0);
    totalCostUsd += Number(r.estimatedCostUsd || 0);

    const model = r.modelReturned || r.modelRequested || "unknown";
    if (!isErr) modelsMap.set(model, (modelsMap.get(model) || 0) + 1);

    const tool = r.tool || "unknown";
    const cur = byToolMap.get(tool) || {
      tool,
      calls: 0,
      errors: 0,
      rawTokens: 0,
      returnedTokens: 0,
      completionTokens: 0,
      totalLatencyMs: 0,
    };
    cur.calls += 1;
    if (isErr) cur.errors += 1;
    cur.rawTokens += raw;
    cur.returnedTokens += ret;
    cur.completionTokens += comp;
    cur.totalLatencyMs += lat;
    byToolMap.set(tool, cur);
  }

  const byTool = [...byToolMap.values()]
    .map((entry) => ({
      tool: entry.tool,
      calls: entry.calls,
      errors: entry.errors,
      rawTokens: entry.rawTokens,
      returnedTokens: entry.returnedTokens,
      completionTokens: entry.completionTokens,
      avgLatencyMs: entry.calls ? Math.round(entry.totalLatencyMs / entry.calls) : 0,
      compressionPct:
        entry.rawTokens > 0
          ? Number(Math.max(0, (1 - entry.returnedTokens / entry.rawTokens) * 100).toFixed(1))
          : 0,
    }))
    .sort((a, b) => b.rawTokens - a.rawTokens);

  const netCompressionPct =
    totalRaw > 0 ? Number(Math.max(0, (1 - totalReturned / totalRaw) * 100).toFixed(1)) : 0;
  const citationAccuracyPct =
    citationsTotal > 0 ? Number(((citationsVerified / citationsTotal) * 100).toFixed(1)) : null;

  const postPromoEstimateUsd = Number(
    ((totalRaw / 1_000_000) * 0.07 + (totalCompletion / 1_000_000) * 0.35).toFixed(4)
  );
  const savings = computeSavingsComparison(totalRaw, totalReturned, totalCostUsd, postPromoEstimateUsd);

  return {
    totals: {
      totalCalls: rows.length,
      errorCount,
      redactionsTotal,
      totalRawTokens: totalRaw,
      totalReturnedTokens: totalReturned,
      totalCompletionTokens: totalCompletion,
      tokensSaved: savings.tokensSaved,
      netCompressionPct,
      avgLatencyMs: rows.length ? Math.round(totalLatency / rows.length) : 0,
      citationsVerified,
      citationsTotal,
      citationAccuracyPct,
      estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
      postPromoEstimateUsd,
      savingsComparisons: savings.comparisons,
      models: Object.fromEntries(modelsMap),
    },
    byTool,
  };
}

function buildSessions(rows, activeSessionId) {
  const SESSION_GAP_MS = 30 * 60 * 1000;
  const groups = [];
  const byId = new Map();
  let legacyCur = null;
  let lastLegacyTs = 0;

  for (const r of rows) {
    const ts = Date.parse(r.timestamp || "") || 0;
    const proj = r.project || "earlier";
    const explicitId = r.sessionId || null;

    if (explicitId) {
      let g = byId.get(explicitId);
      if (!g) {
        g = {
          id: explicitId,
          project: proj,
          projects: new Set([proj]),
          startedAt: r.timestamp,
          endedAt: r.timestamp,
          rows: [],
        };
        byId.set(explicitId, g);
        groups.push(g);
      }
      g.rows.push(r);
      g.projects.add(proj);
      g.endedAt = r.timestamp;
    } else {
      const sameWindow =
        legacyCur && legacyCur.project === proj && ts - lastLegacyTs <= SESSION_GAP_MS;
      if (!sameWindow) {
        legacyCur = {
          id: `earlier-${groups.length + 1}`,
          project: proj,
          projects: new Set([proj]),
          startedAt: r.timestamp,
          endedAt: r.timestamp,
          rows: [],
        };
        groups.push(legacyCur);
      }
      legacyCur.rows.push(r);
      legacyCur.projects.add(proj);
      legacyCur.endedAt = r.timestamp;
      lastLegacyTs = ts;
    }
  }

  return groups
    .map((g) => {
      const agg = aggregateRows(g.rows);
      return {
        id: g.id,
        isCurrent: g.id === activeSessionId,
        project: g.projects.size === 1 ? g.project : [...g.projects].join(", "),
        projects: [...g.projects],
        startedAt: g.startedAt,
        endedAt: g.endedAt,
        totals: agg.totals,
        byTool: agg.byTool,
        recent: g.rows.slice(-30).reverse(),
      };
    })
    .sort((a, b) => (Date.parse(b.endedAt || "") || 0) - (Date.parse(a.endedAt || "") || 0));
}

function computeRateUsage(rows, rateLimits) {
  const now = Date.now();
  const oneMinAgo = now - 60_000;
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const dayCutoff = startOfDay.getTime();

  let rpm = 0;
  let tpm = 0;
  let todayCalls = 0;
  let todayTokens = 0;

  for (const r of rows) {
    const ts = Date.parse(r.timestamp || "") || 0;
    const tok = Number(r.rawTokensOffloaded || 0) + Number(r.completionTokens || 0);
    if (ts >= oneMinAgo) {
      rpm += 1;
      tpm += tok;
    }
    if (ts >= dayCutoff) {
      todayCalls += 1;
      todayTokens += tok;
    }
  }

  return {
    rpm,
    tpm,
    todayCalls,
    todayTokens,
    limits: rateLimits || { rpm: null, tpm: null, rpd: null },
  };
}

export function getMonitorSnapshot(dataDir, configPath, lastN = 60) {
  const cfg = loadConfig(configPath, dataDir);
  const metricsPath = getMetricsPath(dataDir);
  const activeJobs = readActiveJobs(dataDir);
  const activeSession = getActiveSessionState(dataDir);
  const rows = [];
  if (fs.existsSync(metricsPath)) {
    const lines = fs
      .readFileSync(metricsPath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    for (const line of lines) {
      try {
        rows.push(JSON.parse(line));
      } catch {
        // ignore malformed
      }
    }
  }

  const allAgg = aggregateRows(rows);
  const sessions = buildSessions(rows, activeSession.id);
  const currentSession = sessions.find((s) => s.id === activeSession.id) || {
    id: activeSession.id,
    isCurrent: true,
    project: activeSession.label || "New Session",
    projects: [],
    startedAt: activeSession.createdAt,
    endedAt: activeSession.createdAt,
    totals: aggregateRows([]).totals,
    byTool: [],
    recent: [],
  };

  const projectSet = new Set();
  for (const r of rows) projectSet.add(r.project || "earlier");
  for (const j of activeJobs) if (j.project) projectSet.add(j.project);

  return {
    now: Date.now(),
    currentSessionId: activeSession.id,
    currentSessionLabel: activeSession.label,
    config: {
      activePreset: cfg.activePreset,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      reasoningEffort: cfg.reasoningEffort || "",
      maxConcurrency: cfg.maxConcurrency,
      timeoutMs: cfg.timeoutMs,
      apiKeyConfigured: Boolean(cfg.apiKey),
      configPath: cfg.configPath,
      presets: cfg.presetsSummary,
    },
    rateUsage: computeRateUsage(rows, cfg.rateLimits),
    activeJobs,
    projects: [...projectSet].sort(),
    sessions,
    currentSession,
    totals: allAgg.totals,
    byTool: allAgg.byTool,
    recent: rows.slice(-lastN).reverse(),
  };
}

export function readStats(dataDir, lastN = 20) {
  const metricsPath = getMetricsPath(dataDir);
  if (!fs.existsSync(metricsPath)) {
    return {
      metricsPath,
      totalCalls: 0,
      summary: "No offload calls recorded yet.",
      recent: [],
    };
  }
  const lines = fs
    .readFileSync(metricsPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean);
  const rows = [];
  for (const line of lines) {
    try {
      rows.push(JSON.parse(line));
    } catch {
      // ignore
    }
  }
  const { totals, byTool } = aggregateRows(rows);
  return {
    metricsPath,
    totalCalls: totals.totalCalls,
    errorCount: totals.errorCount,
    redactionsTotal: totals.redactionsTotal,
    models: totals.models,
    tools: Object.fromEntries(byTool.map((t) => [t.tool, t.calls])),
    totalRawTokensOffloaded: totals.totalRawTokens,
    totalReturnedTokens: totals.totalReturnedTokens,
    netCompressionPct: totals.netCompressionPct.toFixed(1),
    avgLatencyMs: totals.avgLatencyMs,
    citationsVerified: totals.citationsVerified,
    citationsTotal: totals.citationsTotal,
    citationAccuracyPct:
      totals.citationAccuracyPct !== null ? totals.citationAccuracyPct.toFixed(1) : "n/a",
    estimatedCostUsd: totals.estimatedCostUsd,
    postPromoEstimateUsd: totals.postPromoEstimateUsd,
    tokensSaved: totals.tokensSaved,
    savingsComparisons: totals.savingsComparisons,
    recent: rows.slice(-lastN),
  };
}

function estimateCostUsd(cfg, promptTokens, completionTokens) {
  const inCost = (promptTokens / 1_000_000) * (cfg.pricingPerMillion?.input || 0);
  const outCost = (completionTokens / 1_000_000) * (cfg.pricingPerMillion?.output || 0);
  return Number((inCost + outCost).toFixed(6));
}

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
  return `\n---\n[offload-worker | ${preset}/${modelReturned} | ${rawTok.toLocaleString()}→${retTok.toLocaleString()} tok (${pct}% offloaded) | ${(latencyMs / 1000).toFixed(2)}s${effPart}${filePart}${skipPart}${citePart}${redPart}]`;
}

// ── Tool Runners ─────────────────────────────────────────────────────────────

export async function runOffloadRead(args, { dataDir, configPath } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    paths,
    question,
    cwd = process.cwd(),
    session_id,
    max_files = 40,
    max_bytes = 600000,
  } = args;

  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error("paths must be a non-empty array of file paths, directories, or globs.");
  }
  if (!question || typeof question !== "string") {
    throw new Error("question is required.");
  }

  const project = detectProjectName(cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id, project);
  const collected = collectFiles(paths, {
    cwd,
    maxFiles: max_files,
    maxBytes: max_bytes,
    allowedRoots: cfg.allowedRoots,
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
  ].join("\n");

  const targetSummary = paths.slice(0, 3).join(", ");
  const jobId = beginJob(dataDir, {
    tool: "offload_read",
    sessionId,
    project,
    preset: cfg.activePreset,
    model: cfg.model,
    targetSummary,
    filesCount: collected.files.length,
    rawTokens: rawTok,
  });
  const callStart = Date.now();
  let res;
  try {
    res = await callWorkerChat(
      cfg,
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: `Question:\n${question}\n\nFiles:\n${corpus}` },
      ],
      { toolName: "offload_read" }
    );
  } catch (err) {
    recordMetric(dataDir, {
      status: "error",
      errorMessage: String(err.message || err).slice(0, 220),
      tool: "offload_read",
      sessionId,
      project,
      targetSummary,
      preset: cfg.activePreset,
      modelRequested: cfg.model,
      filesCount: collected.files.length,
      latencyMs: Date.now() - callStart,
    });
    throw err;
  } finally {
    endJob(dataDir, jobId);
  }

  const citations = verifyCitations(res.content, collected.files);
  const retTok = estimateTokens(res.content);
  const cost = estimateCostUsd(cfg, res.promptTokens || rawTok, res.completionTokens || retTok);

  recordMetric(dataDir, {
    status: "ok",
    tool: "offload_read",
    sessionId,
    project,
    targetSummary,
    preset: cfg.activePreset,
    modelRequested: cfg.model,
    modelReturned: res.modelReturned,
    effortUsed: res.effortUsed,
    redactionsCount: res.redactionsCount,
    filesCount: collected.files.length,
    skippedCount: collected.skipped.length,
    rawBytes: collected.totalBytes,
    rawTokensOffloaded: res.promptTokens || rawTok,
    returnedTokens: retTok,
    completionTokens: res.completionTokens,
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
      rawTok: res.promptTokens || rawTok,
      retTok,
      latencyMs: res.latencyMs,
      citations,
      filesCount: collected.files.length,
      skippedCount: collected.skipped.length,
      effortUsed: res.effortUsed,
      redactionsCount: res.redactionsCount,
    })
  );
}

export async function runOffloadLog(args, { dataDir, configPath } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    log_path,
    log_text,
    question = "Identify the root cause, failing tests/commands, error messages, and exact file:line pointers.",
    cwd = process.cwd(),
    session_id,
  } = args;

  const project = detectProjectName(log_path ? path.dirname(path.resolve(cwd, log_path)) : cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id, project);
  let text = "";
  let sourceLabel = "inline_text";
  if (log_path) {
    const resolved = path.isAbsolute(log_path) ? log_path : path.resolve(cwd, log_path);
    let realPath = resolved;
    try {
      realPath = fs.realpathSync(resolved);
    } catch {
      // readFileSync reports ENOENT
    }
    if (!isWithinAllowedRoots(realPath, cfg.allowedRoots)) {
      throw new Error(`Path outside allowedRoots: ${resolved}`);
    }
    if (isSecretPath(resolved) || isSecretPath(realPath)) {
      throw new Error(`Blocked secret-like file: ${resolved}`);
    }
    if (isBinaryPath(resolved) || isBinaryPath(realPath)) {
      throw new Error(`Refused binary log file: ${resolved}`);
    }
    const stat = fs.statSync(realPath);
    const MAX_LOG_READ_BYTES = 2 * 1024 * 1024;
    let buf;
    if (stat.size > MAX_LOG_READ_BYTES) {
      const headLen = 250_000;
      const tailLen = 500_000;
      const fd = fs.openSync(realPath, "r");
      try {
        const headBuf = Buffer.alloc(headLen);
        const tailBuf = Buffer.alloc(tailLen);
        fs.readSync(fd, headBuf, 0, headLen, 0);
        fs.readSync(fd, tailBuf, 0, tailLen, Math.max(0, stat.size - tailLen));
        if (headBuf.includes(0) || tailBuf.includes(0)) {
          throw new Error(`Refused binary log file (NUL bytes detected): ${resolved}`);
        }
        text =
          headBuf.toString("utf8") +
          `\n\n... [TRUNCATED ${stat.size - headLen - tailLen} bytes from ${stat.size}-byte log] ...\n\n` +
          tailBuf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } else {
      buf = fs.readFileSync(realPath);
      if (buf.includes(0)) {
        throw new Error(`Refused binary log file (NUL bytes detected): ${resolved}`);
      }
      text = buf.toString("utf8");
    }
    sourceLabel = resolved;
  } else if (typeof log_text === "string" && log_text.length > 0) {
    text = log_text;
  } else {
    throw new Error("Provide either log_path or log_text.");
  }

  const maxChars = 500000;
  let trimmed = text;
  let wasTruncated = false;
  if (text.length > maxChars) {
    wasTruncated = true;
    trimmed =
      text.slice(0, 120000) +
      `\n\n... [TRUNCATED ${text.length - maxChars} chars] ...\n\n` +
      text.slice(-(maxChars - 120000));
  }

  const rawTok = estimateTokens(text);
  const systemPrompt = [
    "You are a concise log and stack-trace analyst assisting a primary coding agent.",
    "Distill the log into: (1) Root cause(s), (2) Failing tests/steps, (3) Exact file:line pointers and key error snippets, (4) Recommended next check.",
    "Be brief, factual, and omit repetitive log noise.",
  ].join("\n");

  const targetSummary = path.basename(sourceLabel);
  const jobId = beginJob(dataDir, {
    tool: "offload_log",
    sessionId,
    project,
    preset: cfg.activePreset,
    model: cfg.model,
    targetSummary,
    filesCount: 1,
    rawTokens: rawTok,
  });
  const callStart = Date.now();
  let res;
  try {
    res = await callWorkerChat(
      cfg,
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: `Source: ${sourceLabel}${wasTruncated ? " (head+tail truncated)" : ""}\nQuestion: ${question}\n\nLog:\n${trimmed}` },
      ],
      { toolName: "offload_log" }
    );
  } catch (err) {
    recordMetric(dataDir, {
      status: "error",
      errorMessage: String(err.message || err).slice(0, 220),
      tool: "offload_log",
      sessionId,
      project,
      targetSummary,
      preset: cfg.activePreset,
      modelRequested: cfg.model,
      latencyMs: Date.now() - callStart,
    });
    throw err;
  } finally {
    endJob(dataDir, jobId);
  }

  const retTok = estimateTokens(res.content);
  const cost = estimateCostUsd(cfg, res.promptTokens || rawTok, res.completionTokens || retTok);

  recordMetric(dataDir, {
    status: "ok",
    tool: "offload_log",
    sessionId,
    project,
    targetSummary,
    preset: cfg.activePreset,
    modelRequested: cfg.model,
    modelReturned: res.modelReturned,
    effortUsed: res.effortUsed,
    redactionsCount: res.redactionsCount,
    rawBytes: Buffer.byteLength(text, "utf8"),
    rawTokensOffloaded: res.promptTokens || rawTok,
    returnedTokens: retTok,
    completionTokens: res.completionTokens,
    latencyMs: res.latencyMs,
    citationsTotal: 0,
    citationsVerified: 0,
    estimatedCostUsd: cost,
  });

  return (
    res.content +
    formatReceipt({
      preset: cfg.activePreset,
      modelReturned: res.modelReturned,
      rawTok: res.promptTokens || rawTok,
      retTok,
      latencyMs: res.latencyMs,
      effortUsed: res.effortUsed,
      redactionsCount: res.redactionsCount,
    })
  );
}

export async function runOffloadReview(args, { dataDir, configPath } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    cwd = process.cwd(),
    diff_range,
    paths,
    session_id,
    focus = "bugs, logic errors, edge cases, race conditions, security flaws, and regressions",
  } = args;

  const project = detectProjectName(cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id, project);
  let payload = "";
  let filesForCitations = [];
  let sourceMode = "git_diff";

  if (Array.isArray(paths) && paths.length > 0) {
    sourceMode = "files";
    const collected = collectFiles(paths, {
      cwd,
      maxFiles: 30,
      maxBytes: 500000,
      allowedRoots: cfg.allowedRoots,
    });
    if (collected.files.length === 0) {
      return "No readable non-secret files matched for review.";
    }
    filesForCitations = collected.files;
    payload = formatNumberedFiles(collected.files);
  } else {
    const gitArgs = ["diff", "--unified=5", "--no-ext-diff"];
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
    gitArgs.push(
      "--",
      ".",
      ":(exclude)*.env",
      ":(exclude).env*",
      ":(exclude)**/.env*",
      ":(exclude)*.pem",
      ":(exclude)*.key",
      ":(exclude)*secret*",
      ":(exclude)*credential*",
      ":(exclude)*offload-worker.config.json",
      ":(exclude)*config.json"
    );
    try {
      payload = execFileSync("git", gitArgs, {
        cwd: path.resolve(cwd),
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (err) {
      throw new Error(`git diff failed in ${cwd}: ${err.message}`);
    }
    if (!payload.trim()) {
      return `No git diff found in ${cwd} (${diff_range || "HEAD"}). Pass explicit paths or a diff_range like "HEAD~1..HEAD".`;
    }
  }

  const rawTok = estimateTokens(payload);
  const systemPrompt = [
    "You are an independent, adversarial senior code reviewer giving a second opinion.",
    `Focus strictly on: ${focus}.`,
    "Rules:",
    "1. Report ONLY concrete, high-signal findings (no praise, no style nitpicks, no speculative filler).",
    "2. For each finding provide: [Severity: HIGH|MED|LOW] `file:line` — concise bug explanation + concrete fix.",
    "3. If no real issues exist, say 'No concrete bugs found.'",
  ].join("\n");

  const targetSummary =
    sourceMode === "files"
      ? paths.slice(0, 3).join(", ")
      : `git diff ${diff_range || "HEAD"}`;
  const jobId = beginJob(dataDir, {
    tool: "offload_review",
    sessionId,
    project,
    preset: cfg.activePreset,
    model: cfg.model,
    targetSummary,
    filesCount: filesForCitations.length || 1,
    rawTokens: rawTok,
  });
  const callStart = Date.now();
  let res;
  try {
    res = await callWorkerChat(
      cfg,
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: `Review mode: ${sourceMode}\n\n${payload}` },
      ],
      { toolName: "offload_review" }
    );
  } catch (err) {
    recordMetric(dataDir, {
      status: "error",
      errorMessage: String(err.message || err).slice(0, 220),
      tool: "offload_review",
      sessionId,
      project,
      targetSummary,
      preset: cfg.activePreset,
      modelRequested: cfg.model,
      filesCount: filesForCitations.length || 1,
      latencyMs: Date.now() - callStart,
    });
    throw err;
  } finally {
    endJob(dataDir, jobId);
  }

  const citations =
    filesForCitations.length > 0
      ? verifyCitations(res.content, filesForCitations)
      : { total: 0, verified: 0, invalid: [] };
  const retTok = estimateTokens(res.content);
  const cost = estimateCostUsd(cfg, res.promptTokens || rawTok, res.completionTokens || retTok);

  recordMetric(dataDir, {
    status: "ok",
    tool: "offload_review",
    sessionId,
    project,
    targetSummary,
    preset: cfg.activePreset,
    modelRequested: cfg.model,
    modelReturned: res.modelReturned,
    effortUsed: res.effortUsed,
    redactionsCount: res.redactionsCount,
    filesCount: filesForCitations.length || undefined,
    rawBytes: Buffer.byteLength(payload, "utf8"),
    rawTokensOffloaded: res.promptTokens || rawTok,
    returnedTokens: retTok,
    completionTokens: res.completionTokens,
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
      rawTok: res.promptTokens || rawTok,
      retTok,
      latencyMs: res.latencyMs,
      citations,
      filesCount: filesForCitations.length || undefined,
      effortUsed: res.effortUsed,
      redactionsCount: res.redactionsCount,
    })
  );
}

export async function runOffloadBatch(args, { dataDir, configPath } = {}) {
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
  const sessionId = resolveCallSessionId(dataDir, session_id, project);
  const collected = collectFiles(paths, {
    cwd,
    maxFiles: max_files,
    maxBytes: 1_500_000,
    allowedRoots: cfg.allowedRoots,
  });
  if (collected.files.length === 0) {
    return "No readable non-secret files matched for batch run.";
  }

  const limit = safeInt(concurrency, cfg.maxConcurrency, 1, 8);
  const results = new Array(collected.files.length);
  let nextIdx = 0;
  const startAll = Date.now();
  let totalPromptTok = 0;
  let totalCompletionTok = 0;
  let totalRedactions = 0;
  let modelReturned = cfg.model;

  async function workerLoop() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= collected.files.length) break;
      const f = collected.files[idx];
      const formatted = formatNumberedFiles([f]);
      try {
        const res = await callWorkerChat(
          cfg,
          [
            {
              role: "system",
              content:
                "You are a concise batch worker. Follow the instruction for the single provided file. Cite exact line numbers (`file:line`). Be compact.",
            },
            { role: "user", content: `Instruction:\n${instruction}\n\n${formatted}` },
          ],
          { maxTokens: 8192, toolName: "offload_batch" }
        );
        totalPromptTok += res.promptTokens || estimateTokens(formatted);
        totalCompletionTok += res.completionTokens || estimateTokens(res.content);
        totalRedactions += res.redactionsCount || 0;
        modelReturned = res.modelReturned;
        results[idx] = `### ${f.displayPath}\n${res.content}`;
      } catch (err) {
        results[idx] = `### ${f.displayPath}\n[ERROR: ${err.message}]`;
      }
    }
  }

  const targetSummary = paths.slice(0, 3).join(", ");
  const jobId = beginJob(dataDir, {
    tool: "offload_batch",
    sessionId,
    project,
    preset: cfg.activePreset,
    model: cfg.model,
    targetSummary,
    filesCount: collected.files.length,
    rawTokens: Math.ceil(collected.totalBytes / 4),
  });
  try {
    await Promise.all(Array.from({ length: Math.min(limit, collected.files.length) }, () => workerLoop()));
  } finally {
    endJob(dataDir, jobId);
  }

  const combined = results.join("\n\n");
  const totalLatency = Date.now() - startAll;
  const retTok = estimateTokens(combined);
  const cost = estimateCostUsd(cfg, totalPromptTok, totalCompletionTok);

  recordMetric(dataDir, {
    status: "ok",
    tool: "offload_batch",
    sessionId,
    project,
    targetSummary,
    preset: cfg.activePreset,
    modelRequested: cfg.model,
    modelReturned,
    redactionsCount: totalRedactions,
    filesCount: collected.files.length,
    skippedCount: collected.skipped.length,
    rawBytes: collected.totalBytes,
    rawTokensOffloaded: totalPromptTok,
    returnedTokens: retTok,
    completionTokens: totalCompletionTok,
    latencyMs: totalLatency,
    citationsTotal: 0,
    citationsVerified: 0,
    estimatedCostUsd: cost,
  });

  return (
    combined +
    formatReceipt({
      preset: cfg.activePreset,
      modelReturned,
      rawTok: totalPromptTok,
      retTok,
      latencyMs: totalLatency,
      filesCount: collected.files.length,
      skippedCount: collected.skipped.length,
      redactionsCount: totalRedactions,
    })
  );
}

export async function runOffloadDraft(args, { dataDir, configPath } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const {
    paths,
    spec,
    cwd = process.cwd(),
    session_id,
    output_mode = "patch",
    max_files = 15,
    max_bytes = 400000,
  } = args;

  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error("paths must be a non-empty array of target/reference files.");
  }
  if (!spec || typeof spec !== "string") {
    throw new Error("spec is required (clear implementation specification from the primary agent).");
  }

  const project = detectProjectName(cwd);
  const sessionId = resolveCallSessionId(dataDir, session_id, project);
  const collected = collectFiles(paths, {
    cwd,
    maxFiles: max_files,
    maxBytes: max_bytes,
    allowedRoots: cfg.allowedRoots,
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
  ].join("\n");

  const targetSummary = paths.slice(0, 3).join(", ");
  const jobId = beginJob(dataDir, {
    tool: "offload_draft",
    sessionId,
    project,
    preset: cfg.activePreset,
    model: cfg.model,
    targetSummary,
    filesCount: collected.files.length,
    rawTokens: rawTok,
  });
  const callStart = Date.now();
  let res;
  try {
    res = await callWorkerChat(
      cfg,
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: `Specification:\n${spec}\n\nReference & Target Files:\n${corpus}` },
      ],
      { toolName: "offload_draft" }
    );
  } catch (err) {
    recordMetric(dataDir, {
      status: "error",
      errorMessage: String(err.message || err).slice(0, 220),
      tool: "offload_draft",
      sessionId,
      project,
      targetSummary,
      preset: cfg.activePreset,
      modelRequested: cfg.model,
      filesCount: collected.files.length,
      latencyMs: Date.now() - callStart,
    });
    throw err;
  } finally {
    endJob(dataDir, jobId);
  }

  const retTok = estimateTokens(res.content);
  const cost = estimateCostUsd(cfg, res.promptTokens || rawTok, res.completionTokens || retTok);

  recordMetric(dataDir, {
    status: "ok",
    tool: "offload_draft",
    sessionId,
    project,
    targetSummary,
    preset: cfg.activePreset,
    modelRequested: cfg.model,
    modelReturned: res.modelReturned,
    effortUsed: res.effortUsed,
    redactionsCount: res.redactionsCount,
    filesCount: collected.files.length,
    skippedCount: collected.skipped.length,
    rawBytes: collected.totalBytes,
    rawTokensOffloaded: res.promptTokens || rawTok,
    returnedTokens: retTok,
    completionTokens: res.completionTokens,
    latencyMs: res.latencyMs,
    citationsTotal: 0,
    citationsVerified: 0,
    estimatedCostUsd: cost,
  });

  return (
    res.content +
    formatReceipt({
      preset: cfg.activePreset,
      modelReturned: res.modelReturned,
      rawTok: res.promptTokens || rawTok,
      retTok,
      latencyMs: res.latencyMs,
      filesCount: collected.files.length,
      skippedCount: collected.skipped.length,
      effortUsed: res.effortUsed,
      redactionsCount: res.redactionsCount,
    })
  );
}

// ── Shared Self-Benchmark Runner (CLI + Offload Monitor UI) ──────────────────

export async function runSelfBenchmark({ dataDir, configPath, targetDir, recordLive = false } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const mustBlock = [
    ".env",
    "config/.env.local",
    "keys/server.pem",
    "id_rsa",
    "offload-worker.config.json",
    "/home/user/.gemini/antigravity/plugin_data/offload-worker/config.json",
  ];
  const mustAllow = ["src/app.ts", "scripts/core.mjs", "README.md"];
  const redTest = redactSecrets("token=LLM_1234567890abcdefghijklmno key=AKIA1234567890ABCDEF");
  const safetyOk =
    mustBlock.every((p) => isSecretPath(p) === true) &&
    mustAllow.every((p) => isSecretPath(p) === false) &&
    redTest.redactionsCount === 2 &&
    !redTest.text.includes("LLM_") &&
    !redTest.text.includes("AKIA");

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

    const bugOut = await runOffloadReview(
      {
        cwd: PLUGIN_ROOT,
        paths: ["benchmarks/buggy-sample.mjs"],
        focus: "command injection, off-by-one errors, and async race conditions",
      },
      opts
    );
    const bugText = String(bugOut || "").toLowerCase();
    const bugChecks = [
      {
        name: "Command injection (recentCommits)",
        hit:
          /command\s+injection|shell\s+injection|execsync|unsanitized|interpolat/i.test(bugText) &&
          /recentcommits|buggy-sample\.mjs:[5-9]/i.test(bugText),
      },
      {
        name: "Off-by-one loop (sumPrices)",
        hit:
          /off-by-one|<=|out[- ]of[- ]bounds|undefined|nan/i.test(bugText) &&
          /sumprices|prices\.length|buggy-sample\.mjs:1[3-9]/i.test(bugText),
      },
      {
        name: "Async TOCTOU race (withdraw)",
        hit:
          /race|toctou|concurrent|double[- ]?spend|overdraw|stale|atomic/i.test(bugText) &&
          /withdraw|balance|current|buggy-sample\.mjs:2[4-9]|buggy-sample\.mjs:3[0-4]/i.test(bugText),
      },
    ];
    const bugsCaught = bugChecks.filter((c) => c.hit).length;

    const cleanOut = await runOffloadReview(
      {
        cwd: PLUGIN_ROOT,
        paths: ["benchmarks/clean-sample.mjs"],
        focus: "concrete bugs, logic errors, edge cases, or security flaws",
      },
      opts
    );
    const highAlarms = (String(cleanOut || "").match(/\[Severity:\s*HIGH\]/gi) || []).length;
    const medAlarms = (String(cleanOut || "").match(/\[Severity:\s*MED\]/gi) || []).length;
    const cleanPassed = /no concrete bugs found/i.test(String(cleanOut || "")) || (highAlarms === 0 && medAlarms === 0);

    const stats = readStats(opts.dataDir, 10);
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

export function runOffloadStats(args, { dataDir, configPath } = {}) {
  const cfg = loadConfig(configPath, dataDir);
  const stats = readStats(dataDir, Number(args?.last_n) || 20);
  const lines = [
    `## Offload Worker Telemetry`,
    `- **Active preset / model:** \`${cfg.activePreset}\` → \`${cfg.model}\` (\`${cfg.baseUrl}\`, effort: \`${cfg.reasoningEffort || "default"}\`)`,
    `- **Config path:** \`${cfg.configPath}\` (API key: ${cfg.apiKey ? "configured" : "MISSING"})`,
    `- **Metrics log:** \`${stats.metricsPath}\``,
    `- **Total calls:** ${stats.totalCalls}${stats.errorCount ? ` (${stats.errorCount} errors)` : ""}`,
  ];
  if (stats.totalCalls > 0) {
    lines.push(
      `- **Models verified in API responses:** ${JSON.stringify(stats.models)}`,
      `- **Calls by tool:** ${JSON.stringify(stats.tools)}`,
      `- **Tokens offloaded → returned:** ${stats.totalRawTokensOffloaded.toLocaleString()} → ${stats.totalReturnedTokens.toLocaleString()} (**${stats.netCompressionPct}%** kept out of Antigravity)`,
      `- **Avg latency:** ${(stats.avgLatencyMs / 1000).toFixed(2)}s`,
      `- **Citation verification:** ${stats.citationsVerified}/${stats.citationsTotal} (${stats.citationAccuracyPct}%)`,
      `- **Inline secrets redacted:** ${stats.redactionsTotal || 0}`,
      `- **Estimated worker API cost:** $${stats.estimatedCostUsd.toFixed(6)} (est. $${Number(stats.postPromoEstimateUsd || 0).toFixed(4)} post-promo)`
    );
    if (Array.isArray(stats.savingsComparisons) && stats.savingsComparisons.length > 0) {
      lines.push(
        `\n### Without vs. With Offloader (1x input baseline, conservative)`,
        `- **Primary-model tokens saved:** ${Number(stats.tokensSaved || 0).toLocaleString()} tokens (${stats.totalRawTokensOffloaded.toLocaleString()} without → ${stats.totalReturnedTokens.toLocaleString()} with)`
      );
      for (const c of stats.savingsComparisons) {
        lines.push(
          `- **vs. ${c.label} ($${c.inputPerMillion.toFixed(2)}/M in):** $${c.withoutOffloaderUsd.toFixed(4)} without → $${c.withOffloaderUsd.toFixed(4)} with (**saved $${c.netSavedUsd.toFixed(4)}**; $${c.netSavedPostPromoUsd.toFixed(4)} post-promo)`
        );
      }
    }
  }
  return lines.join("\n");
}
