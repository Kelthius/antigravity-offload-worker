import fs from "node:fs";
import path from "node:path";
import { safeInt } from "./config.mjs";
import { buildBlockedPathSet, isSecretPath, isWithinAllowedRoots } from "./security.mjs";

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
  "Cargo.lock",
  "poetry.lock",
]);

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svgz",
  ".mp3", ".wav", ".ogg", ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar", ".jar", ".war",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".wasm", ".pyc", ".class",
  ".ttf", ".otf", ".woff", ".woff2", ".eot", ".sqlite", ".db", ".lockb",
]);

const NON_FILE_HOST_TLDS = new Set([
  "com", "org", "net", "io", "ai", "dev", "app", "gov", "edu", "local", "internal",
]);

export function isBinaryPath(filePath) {
  return BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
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
      fs.existsSync(path.join(cur, "plugin.json")) ||
      fs.existsSync(path.join(cur, "pyproject.toml")) ||
      fs.existsSync(path.join(cur, "Cargo.toml"))
    ) {
      return path.basename(cur) || "general";
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.basename(dir) || "general";
}

function expandBraces(pattern, maxVariants = 64) {
  let variants = [pattern];
  while (variants.length <= maxVariants) {
    let expandedAny = false;
    const next = [];
    for (const v of variants) {
      const m = v.match(/\{([^{}]+)\}/);
      if (!m) {
        next.push(v);
        continue;
      }
      expandedAny = true;
      const before = v.slice(0, m.index);
      const after = v.slice(m.index + m[0].length);
      for (const part of m[1].split(",")) {
        next.push(`${before}${part}${after}`);
        if (next.length > maxVariants) return [pattern];
      }
    }
    variants = next;
    if (!expandedAny) break;
  }
  return variants.length <= maxVariants ? variants : [pattern];
}

function singleGlobToRegexSource(normalized) {
  let re = "";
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
    } else if (ch === "[") {
      const closeIdx = normalized.indexOf("]", i + 1);
      if (closeIdx > i + 1) {
        let body = normalized.slice(i + 1, closeIdx);
        if (body.startsWith("!")) body = "^" + body.slice(1);
        const safeBody = body.replace(/\\/g, "\\\\");
        re += `[${safeBody}]`;
        i = closeIdx;
      } else {
        re += "\\[";
      }
    } else if (".+^$()|]{}\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  return re;
}

export function globToRegex(pattern) {
  const normalized = pattern.replace(/\\/g, "/");
  const variants = expandBraces(normalized, 64);
  const body =
    variants.length === 1
      ? singleGlobToRegexSource(variants[0])
      : `(?:${variants.map(singleGlobToRegexSource).join("|")})`;
  const flags = process.platform === "win32" ? "i" : "";
  try {
    return new RegExp(`^${body}$`, flags);
  } catch {
    // Malformed character range (e.g. `[z-a]`): fall back safely to never-matching regex instead of crashing.
    return /(?!)/;
  }
}

/**
 * Breadth-first directory walk that filters ignored dirs, binary files, lockfiles, and secret files early
 * so large asset/doc folders never starve source directories like `src/`.
 */
function walkDirBfs(rootDir, results, maxFiles, extraBlockedPaths = []) {
  const queue = [rootDir];
  let head = 0;
  while (head < queue.length && results.length < maxFiles) {
    const dir = queue[head++];
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
      } else if (entry.isFile()) {
        if (IGNORED_FILES.has(entry.name) || isBinaryPath(full) || isSecretPath(full, extraBlockedPaths)) {
          continue;
        }
        results.push(full);
      }
    }
  }
}

async function walkDirBfsAsync(rootDir, results, maxFiles, blockedSet, signal) {
  const queue = [rootDir];
  let head = 0;
  while (head < queue.length && results.length < maxFiles) {
    if (signal?.aborted) throw new Error("Request cancelled");
    const dir = queue[head++];
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
      } else if (entry.isFile()) {
        if (IGNORED_FILES.has(entry.name) || isBinaryPath(full) || isSecretPath(full, blockedSet)) {
          continue;
        }
        results.push(full);
      }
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
    /\.(test|spec|stories)\.[a-z0-9]+$/.test(base)
  ) {
    return 3;
  }
  if (/\.(md|txt|json|jsonc|yaml|yml|toml)$/.test(base)) {
    return base === "package.json" || base === "plugin.json" || base === "tsconfig.json" || base === "pyproject.toml" || base === "cargo.toml"
      ? 1
      : 2;
  }
  return 1;
}

export function collectFiles(
  rawPaths,
  { cwd = process.cwd(), maxFiles = 40, maxBytes = 600000, allowedRoots = [], extraBlockedPaths = [] } = {}
) {
  const safeMaxFiles = safeInt(maxFiles, 40, 1, 200);
  const safeMaxBytes = safeInt(maxBytes, 600000, 1024, 5_000_000);
  const scanCap = Math.min(2500, safeMaxFiles * 25);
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
    const isGlob = /[*?{\[]/.test(raw);
    if (isGlob) {
      const normalized = raw.replace(/\\/g, "/");
      const firstWild = normalized.search(/[*?{\[]/);
      const prefix = normalized.slice(0, firstWild);
      const lastSlash = prefix.lastIndexOf("/");
      const rootPart = lastSlash >= 0 ? prefix.slice(0, lastSlash) : "";
      const searchRoot = path.isAbsolute(rootPart)
        ? rootPart
        : path.resolve(baseDir, rootPart || ".");
      const all = [];
      walkDirBfs(searchRoot, all, scanCap, extraBlockedPaths);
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
      walkDirBfs(resolved, dirFiles, scanCap, extraBlockedPaths);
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
    if (isSecretPath(absPath, extraBlockedPaths) || isSecretPath(realPath, extraBlockedPaths)) {
      skipped.push({ path: absPath, reason: "secret_blocked" });
      continue;
    }
    if (isBinaryPath(absPath) || isBinaryPath(realPath) || IGNORED_FILES.has(path.basename(absPath))) {
      skipped.push({ path: absPath, reason: "binary_or_lock_skipped" });
      continue;
    }
    // Check file size BEFORE reading into memory to prevent OOM on huge files
    let stat;
    try {
      stat = fs.statSync(realPath);
    } catch (err) {
      skipped.push({ path: absPath, reason: `stat_error:${err.code || err.message}` });
      continue;
    }
    if (totalBytes + stat.size > safeMaxBytes) {
      skipped.push({ path: absPath, reason: "max_bytes_reached" });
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

export async function collectFilesAsync(
  rawPaths,
  { cwd = process.cwd(), maxFiles = 40, maxBytes = 600000, allowedRoots = [], extraBlockedPaths = [], signal } = {}
) {
  if (signal?.aborted) throw new Error("Request cancelled");
  const safeMaxFiles = safeInt(maxFiles, 40, 1, 200);
  const safeMaxBytes = safeInt(maxBytes, 600000, 1024, 5_000_000);
  const scanCap = Math.min(2500, safeMaxFiles * 25);
  const blockedSet = buildBlockedPathSet(extraBlockedPaths);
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
    if (signal?.aborted) throw new Error("Request cancelled");
    const isGlob = /[*?{\[]/.test(raw);
    if (isGlob) {
      const normalized = raw.replace(/\\/g, "/");
      const firstWild = normalized.search(/[*?{\[]/);
      const prefix = normalized.slice(0, firstWild);
      const lastSlash = prefix.lastIndexOf("/");
      const rootPart = lastSlash >= 0 ? prefix.slice(0, lastSlash) : "";
      const searchRoot = path.isAbsolute(rootPart)
        ? rootPart
        : path.resolve(baseDir, rootPart || ".");
      const all = [];
      await walkDirBfsAsync(searchRoot, all, scanCap, blockedSet, signal);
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
    let stat;
    try {
      stat = await fs.promises.stat(resolved);
    } catch (err) {
      skipped.push({ path: raw, reason: err?.code === "ENOENT" ? "not_found" : `stat_error:${err.code || err.message}` });
      continue;
    }
    if (stat.isDirectory()) {
      const dirFiles = [];
      await walkDirBfsAsync(resolved, dirFiles, scanCap, blockedSet, signal);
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
    if (signal?.aborted) throw new Error("Request cancelled");
    if (files.length >= safeMaxFiles) {
      skipped.push({ path: absPath, reason: "max_files_reached" });
      continue;
    }
    let realPath = absPath;
    try {
      realPath = await fs.promises.realpath(absPath);
    } catch {
      // keep absPath
    }
    if (!isWithinAllowedRoots(realPath, allowedRoots)) {
      skipped.push({ path: absPath, reason: "outside_allowed_roots" });
      continue;
    }
    if (isSecretPath(absPath, blockedSet) || isSecretPath(realPath, blockedSet)) {
      skipped.push({ path: absPath, reason: "secret_blocked" });
      continue;
    }
    if (isBinaryPath(absPath) || isBinaryPath(realPath) || IGNORED_FILES.has(path.basename(absPath))) {
      skipped.push({ path: absPath, reason: "binary_or_lock_skipped" });
      continue;
    }
    let stat;
    try {
      stat = await fs.promises.stat(realPath);
    } catch (err) {
      skipped.push({ path: absPath, reason: `stat_error:${err.code || err.message}` });
      continue;
    }
    if (totalBytes + stat.size > safeMaxBytes) {
      skipped.push({ path: absPath, reason: "max_bytes_reached" });
      continue;
    }
    let buf;
    try {
      buf = await fs.promises.readFile(realPath);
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

function parseDiffIndex(diffText) {
  const map = new Map();
  if (!diffText || typeof diffText !== "string") return map;
  let currentFile = null;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim().replace(/\\/g, "/").toLowerCase();
      if (!map.has(currentFile)) map.set(currentFile, []);
    } else if (line.startsWith("+++ ") && line !== "+++ /dev/null") {
      currentFile = line.slice(4).trim().replace(/^b\//, "").replace(/\\/g, "/").toLowerCase();
      if (!map.has(currentFile)) map.set(currentFile, []);
    } else if (currentFile && line.startsWith("@@ ")) {
      const m = line.match(/@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      if (m) {
        const start = Number(m[1]);
        const count = m[2] !== undefined ? Number(m[2]) : 1;
        const end = Math.max(start, start + Math.max(count, 1) - 1);
        map.get(currentFile).push([Math.max(1, start - 5), end + 5]);
      }
    }
  }
  return map;
}

function isLikelyHostPort(rawFile) {
  // Skip IPv4 addresses (e.g. 127.0.0.1:8080) and domain host:port pairs (e.g. api.meta.ai:443)
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(rawFile)) return true;
  if (!rawFile.includes("/")) {
    const ext = path.extname(rawFile).slice(1).toLowerCase();
    if (NON_FILE_HOST_TLDS.has(ext) && rawFile.split(".").length >= 2) {
      return true;
    }
  }
  return false;
}

export function verifyCitations(answerText, files = [], diffText = "") {
  const byDisplay = new Map();
  const byBase = new Map();
  for (const f of files || []) {
    const norm = f.displayPath.replace(/\\/g, "/").toLowerCase();
    byDisplay.set(norm, f);
    const absNorm = f.absPath.replace(/\\/g, "/").toLowerCase();
    byDisplay.set(absNorm, f);
    const base = path.basename(norm);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(f);
  }

  const diffMap = parseDiffIndex(diffText);
  const diffByBase = new Map();
  for (const [normPath, ranges] of diffMap.entries()) {
    const base = path.basename(normPath);
    if (!diffByBase.has(base)) diffByBase.set(base, []);
    diffByBase.get(base).push({ path: normPath, ranges });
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

    if (/^https?$/i.test(rawFile) || isLikelyHostPort(rawFile)) continue;

    total += 1;
    const lower = rawFile.toLowerCase();

    // 1. Check against collected files first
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

    if (matchedFile) {
      if (startLine < 1 || endLine < startLine || endLine > matchedFile.lineCount) {
        invalid.push(`${key} (out of range 1..${matchedFile.lineCount})`);
      } else {
        verified += 1;
      }
      continue;
    }

    // 2. Check against git diff hunks if diffText was provided
    if (diffMap.size > 0) {
      let ranges = diffMap.get(lower);
      if (!ranges) {
        const suffix = [];
        for (const [k, r] of diffMap.entries()) {
          if (k.endsWith("/" + lower)) suffix.push(r);
        }
        if (suffix.length === 1) ranges = suffix[0];
      }
      if (!ranges) {
        const baseCandidates = diffByBase.get(path.basename(lower)) || [];
        if (baseCandidates.length === 1) ranges = baseCandidates[0].ranges;
      }
      if (ranges) {
        const inHunk =
          startLine >= 1 &&
          endLine >= startLine &&
          (ranges.length === 0 || ranges.some(([lo, hi]) => startLine <= hi && endLine >= lo));
        if (inHunk) {
          verified += 1;
        } else {
          invalid.push(`${key} (outside diff hunks)`);
        }
        continue;
      }
    }

    invalid.push(`${key} (file not in context)`);
  }

  return { total, verified, invalid };
}
