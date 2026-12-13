import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDataDir, loadConfig, resolveDataDirPath } from "./config.mjs";

export const SERVER_SESSION_ID = `s-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 4)}`;

const STALE_JOB_MS = 10 * 60 * 1000;
const MAX_METRICS_ROWS = 5000;
const KEEP_METRICS_ROWS = 4000;
const MAX_METRICS_BYTES = 5 * 1024 * 1024;

// Incremental in-memory cache for metrics.jsonl keyed by resolved path.
// Tracks inode + size + mtimeMs so cross-process appends/rotations never corrupt or drop rows.
const metricsCache = new Map();

// Memoized monitor aggregations keyed by metrics version + active session + lastN.
const snapshotAggCache = new Map();

// Active jobs started by THIS process (for clean SIGINT/SIGTERM teardown).
const localJobs = new Map();

export function getMetricsPath(dataDir) {
  return path.join(resolveDataDirPath(dataDir), "metrics.jsonl");
}

function getActivePath(dataDir) {
  return path.join(resolveDataDirPath(dataDir), "active.json");
}

function getSessionStatePath(dataDir) {
  return path.join(resolveDataDirPath(dataDir), "session.json");
}

// ── Per-Conversation / Manual Session State ──────────────────────────────────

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
  getDataDir(dataDir);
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

export function resolveCallSessionId(dataDir, requestedSessionId) {
  const clean = typeof requestedSessionId === "string" ? requestedSessionId.trim() : "";
  if (clean) {
    // Only update session.json if no manual session is active or this is the newest chat;
    // return `clean` directly so concurrent chats never misattribute their own calls.
    const cur = getActiveSessionState(dataDir);
    if (cur.id !== clean) {
      try {
        getDataDir(dataDir);
        fs.writeFileSync(
          getSessionStatePath(dataDir),
          JSON.stringify(
            { id: clean, label: `Chat ${clean.slice(0, 8)}`, createdAt: new Date().toISOString(), explicit: false },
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
  return getActiveSessionState(dataDir).id;
}

// ── Active Job Tracking (In-Memory + Atomic Cross-Process Snapshot) ──────────

export function readActiveJobs(dataDir) {
  const activePath = getActivePath(dataDir);
  const cutoff = Date.now() - STALE_JOB_MS;
  const byId = new Map();

  if (fs.existsSync(activePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(activePath, "utf8"));
      if (Array.isArray(raw)) {
        for (const j of raw) {
          if (j && typeof j.id === "string" && typeof j.startedAt === "number" && j.startedAt > cutoff) {
            byId.set(j.id, j);
          }
        }
      }
    } catch {
      // ignore corrupt transient snapshot
    }
  }

  const targetDir = resolveDataDirPath(dataDir);
  for (const [id, entry] of localJobs.entries()) {
    if (entry.dir === targetDir && entry.job.startedAt > cutoff) {
      byId.set(id, entry.job);
    }
  }

  return [...byId.values()];
}

function writeActiveJobsAtomic(dataDir, jobs) {
  try {
    getDataDir(dataDir);
    const activePath = getActivePath(dataDir);
    const tmp = `${activePath}.${process.pid}.${crypto.randomUUID().slice(0, 6)}.tmp`;
    const payload = JSON.stringify(jobs, null, 2);
    fs.writeFileSync(tmp, payload, "utf8");
    try {
      fs.renameSync(tmp, activePath);
    } catch {
      fs.writeFileSync(activePath, payload, "utf8");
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
    pid: process.pid,
    startedAt: Date.now(),
    ...meta,
  };
  const dir = resolveDataDirPath(dataDir);
  localJobs.set(id, { dir, job });
  const merged = readActiveJobs(dataDir);
  writeActiveJobsAtomic(dataDir, merged);
  return id;
}

export function endJob(dataDir, id) {
  if (!id) return;
  localJobs.delete(id);
  const activePath = getActivePath(dataDir);
  let remaining = [];
  if (fs.existsSync(activePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(activePath, "utf8"));
      const cutoff = Date.now() - STALE_JOB_MS;
      if (Array.isArray(raw)) {
        remaining = raw.filter(
          (j) => j && j.id !== id && typeof j.startedAt === "number" && j.startedAt > cutoff
        );
      }
    } catch {
      remaining = [];
    }
  }
  const dir = resolveDataDirPath(dataDir);
  for (const [lid, entry] of localJobs.entries()) {
    if (entry.dir === dir && !remaining.some((j) => j.id === lid)) {
      remaining.push(entry.job);
    }
  }
  writeActiveJobsAtomic(dataDir, remaining);
}

export function cleanupProcessJobs() {
  const dirs = new Set();
  for (const entry of localJobs.values()) {
    dirs.add(entry.dir);
  }
  localJobs.clear();
  for (const dir of dirs) {
    const activePath = getActivePath(dir);
    if (!fs.existsSync(activePath)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(activePath, "utf8"));
      if (Array.isArray(raw)) {
        const remaining = raw.filter((j) => j && j.pid !== process.pid);
        writeActiveJobsAtomic(dir, remaining);
      }
    } catch {
      // ignore during shutdown
    }
  }
}

// ── Incremental Metrics Reader, Rotation & Aggregation ───────────────────────

function parseJsonlChunk(text, targetRows) {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      targetRows.push(JSON.parse(line));
    } catch {
      // skip malformed line
    }
  }
}

export function readMetricsRows(dataDir) {
  const metricsPath = getMetricsPath(dataDir);
  if (!fs.existsSync(metricsPath)) {
    metricsCache.delete(metricsPath);
    return [];
  }
  let stat;
  try {
    stat = fs.statSync(metricsPath);
  } catch {
    return [];
  }

  const cached = metricsCache.get(metricsPath);
  const sameInode = cached && cached.ino === stat.ino;
  if (sameInode && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.rows;
  }

  // Incremental tail read ONLY when same inode, file strictly grew, and tail fingerprint matches
  // (protects against in-place truncate + re-append past the old cached offset).
  if (sameInode && stat.size > cached.size && cached.tailSig) {
    const sigLen = cached.tailSig.length;
    const checkStart = Math.max(0, cached.size - sigLen);
    const readLen = stat.size - checkStart;
    const fd = fs.openSync(metricsPath, "r");
    try {
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, checkStart);
      const prefix = buf.subarray(0, cached.size - checkStart);
      if (prefix.equals(cached.tailSig)) {
        const deltaBuf = buf.subarray(cached.size - checkStart);
        const text = deltaBuf.toString("utf8");
        if (text.endsWith("\n")) {
          parseJsonlChunk(text, cached.rows);
          cached.size = stat.size;
          cached.mtimeMs = stat.mtimeMs;
          cached.tailSig = buf.subarray(Math.max(0, buf.length - 64));
          return cached.rows;
        }
      }
    } catch {
      // fall back to full read
    } finally {
      fs.closeSync(fd);
    }
  }

  const fullBuf = fs.readFileSync(metricsPath);
  const rows = [];
  parseJsonlChunk(fullBuf.toString("utf8"), rows);
  const tailSig = fullBuf.subarray(Math.max(0, fullBuf.length - 64));
  metricsCache.set(metricsPath, { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, tailSig, rows });
  return rows;
}

function rotateMetricsIfNeeded(metricsPath) {
  try {
    const stat = fs.statSync(metricsPath);
    const cached = metricsCache.get(metricsPath);
    const tooLarge = stat.size > MAX_METRICS_BYTES;
    const tooManyRows = cached && cached.rows.length > MAX_METRICS_ROWS;
    if (!tooLarge && !tooManyRows) return;

    // Always re-read fresh rows from disk before truncating so rows appended by other processes are never lost.
    const rawBuf = fs.readFileSync(metricsPath);
    const rows = [];
    parseJsonlChunk(rawBuf.toString("utf8"), rows);
    if (rows.length <= KEEP_METRICS_ROWS && !tooLarge) return;

    const kept = rows.slice(-KEEP_METRICS_ROWS);
    const tmp = `${metricsPath}.${process.pid}.${crypto.randomUUID().slice(0, 6)}.rotate.tmp`;
    const body = kept.map((r) => JSON.stringify(r)).join("\n") + (kept.length ? "\n" : "");
    fs.writeFileSync(tmp, body, "utf8");

    // Re-check file size right before swapping; if another process appended mid-rotation, abort swap to avoid losing rows.
    const preSwapStat = fs.statSync(metricsPath);
    if (preSwapStat.size !== rawBuf.length || preSwapStat.ino !== stat.ino) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
      metricsCache.delete(metricsPath);
      return;
    }

    try {
      fs.renameSync(tmp, metricsPath);
    } catch {
      fs.writeFileSync(metricsPath, body, "utf8");
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
    const newStat = fs.statSync(metricsPath);
    const bodyBuf = Buffer.from(body, "utf8");
    metricsCache.set(metricsPath, {
      ino: newStat.ino,
      size: newStat.size,
      mtimeMs: newStat.mtimeMs,
      tailSig: bodyBuf.subarray(Math.max(0, bodyBuf.length - 64)),
      rows: kept,
    });
  } catch {
    // ignore rotation failures
  }
}

export function clearMetrics(dataDir) {
  const metricsPath = getMetricsPath(dataDir);
  if (fs.existsSync(metricsPath)) {
    fs.writeFileSync(metricsPath, "", "utf8");
  }
  metricsCache.delete(metricsPath);
  snapshotAggCache.delete(metricsPath);
  return { cleared: true, metricsPath };
}

export function recordMetric(dataDir, entry) {
  getDataDir(dataDir);
  const record = {
    timestamp: new Date().toISOString(),
    status: "ok",
    apiCalls: 1,
    sessionId: SERVER_SESSION_ID,
    project: "general",
    ...entry,
  };
  try {
    const metricsPath = getMetricsPath(dataDir);
    const line = JSON.stringify(record) + "\n";
    const lineBuf = Buffer.from(line, "utf8");
    const cached = metricsCache.get(metricsPath);
    const prevSize = cached ? cached.size : -1;
    fs.appendFileSync(metricsPath, line, "utf8");
    if (cached) {
      try {
        const st = fs.statSync(metricsPath);
        // Only fast-update cache if no other process wrote between our last read and this append.
        if (st.ino === cached.ino && st.size === prevSize + lineBuf.length) {
          cached.rows.push(record);
          cached.size = st.size;
          cached.mtimeMs = st.mtimeMs;
          const combined = cached.tailSig ? Buffer.concat([cached.tailSig, lineBuf]) : lineBuf;
          cached.tailSig = combined.subarray(Math.max(0, combined.length - 64));
        } else {
          metricsCache.delete(metricsPath);
        }
      } catch {
        metricsCache.delete(metricsPath);
      }
    }
    snapshotAggCache.delete(metricsPath);
    rotateMetricsIfNeeded(metricsPath);
  } catch (err) {
    process.stderr.write(`[offload-worker] Failed to write metric: ${err.message}\n`);
  }
  return record;
}

export function estimateCostUsd(cfg, promptTokens, completionTokens) {
  const inCost = (promptTokens / 1_000_000) * (cfg.pricingPerMillion?.input || 0);
  const outCost = (completionTokens / 1_000_000) * (cfg.pricingPerMillion?.output || 0);
  return Number((inCost + outCost).toFixed(6));
}

export function aggregateRows(rows) {
  let totalRaw = 0;
  let totalReturned = 0;
  let totalCompletion = 0;
  let totalLatency = 0;
  let citationsTotal = 0;
  let citationsVerified = 0;
  let totalCostUsd = 0;
  let errorCount = 0;
  let redactionsTotal = 0;
  let totalApiCalls = 0;
  const byToolMap = new Map();
  const modelsMap = new Map();

  for (const r of rows) {
    const isErr = r.status === "error";
    const isPartial = r.status === "partial";
    if (isErr || isPartial) errorCount += 1;
    redactionsTotal += Number(r.redactionsCount || 0);
    const apiCalls = Math.max(1, Number(r.apiCalls || 1));
    totalApiCalls += apiCalls;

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
      apiCalls: 0,
      errors: 0,
      rawTokens: 0,
      returnedTokens: 0,
      completionTokens: 0,
      totalLatencyMs: 0,
    };
    cur.calls += 1;
    cur.apiCalls += apiCalls;
    if (isErr || isPartial) cur.errors += 1;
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
      apiCalls: entry.apiCalls,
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

  const tokensSaved = Math.max(0, totalRaw - totalReturned);
  const netCompressionPct =
    totalRaw > 0 ? Number(Math.max(0, (1 - totalReturned / totalRaw) * 100).toFixed(1)) : 0;
  const citationAccuracyPct =
    citationsTotal > 0 ? Number(((citationsVerified / citationsTotal) * 100).toFixed(1)) : null;

  return {
    totals: {
      totalCalls: rows.length,
      totalApiCalls,
      errorCount,
      redactionsTotal,
      totalRawTokens: totalRaw,
      totalReturnedTokens: totalReturned,
      totalCompletionTokens: totalCompletion,
      tokensSaved,
      netCompressionPct,
      avgLatencyMs: rows.length ? Math.round(totalLatency / rows.length) : 0,
      citationsVerified,
      citationsTotal,
      citationAccuracyPct,
      estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
      models: Object.fromEntries(modelsMap),
    },
    byTool,
  };
}

function buildProjectMap(rows, lastN) {
  const grouped = new Map();
  for (const r of rows) {
    const p = r.project || "earlier";
    if (!grouped.has(p)) grouped.set(p, []);
    grouped.get(p).push(r);
  }
  const out = {};
  for (const [proj, pRows] of grouped.entries()) {
    const agg = aggregateRows(pRows);
    out[proj] = {
      totals: agg.totals,
      byTool: agg.byTool,
      recent: pRows.slice(-lastN).reverse(),
    };
  }
  return out;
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
      const sameWindow = legacyCur && legacyCur.project === proj && ts - lastLegacyTs <= SESSION_GAP_MS;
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
        byProject: buildProjectMap(g.rows, 20),
        recent: g.rows.slice(-30).reverse(),
      };
    })
    .sort((a, b) => (Date.parse(b.endedAt || "") || 0) - (Date.parse(a.endedAt || "") || 0));
}

export function computeRateUsage(rows, rateLimits) {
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
    const calls = Math.max(1, Number(r.apiCalls || 1));
    const tok = Number(r.rawTokensOffloaded || 0) + Number(r.completionTokens || 0);
    if (ts >= oneMinAgo) {
      rpm += calls;
      tpm += tok;
    }
    if (ts >= dayCutoff) {
      todayCalls += calls;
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
  const activeJobs = readActiveJobs(dataDir);
  const activeSession = getActiveSessionState(dataDir);
  const metricsPath = getMetricsPath(dataDir);
  const rows = readMetricsRows(dataDir);
  const mCache = metricsCache.get(metricsPath);
  const aggKey = `${mCache?.ino || 0}:${mCache?.size || 0}:${mCache?.mtimeMs || 0}:${activeSession.id}:${lastN}`;

  let computed = snapshotAggCache.get(metricsPath);
  if (!computed || computed.key !== aggKey) {
    const allAgg = aggregateRows(rows);
    const sessions = buildSessions(rows, activeSession.id);
    const byProject = buildProjectMap(rows, lastN);
    const projectSet = new Set();
    for (const r of rows) projectSet.add(r.project || "earlier");
    computed = {
      key: aggKey,
      allAgg,
      sessions,
      byProject,
      baseProjects: [...projectSet],
      recent: rows.slice(-lastN).reverse(),
    };
    snapshotAggCache.set(metricsPath, computed);
  }

  const { allAgg, sessions, byProject, baseProjects, recent } = computed;
  const currentSession = sessions.find((s) => s.id === activeSession.id) || {
    id: activeSession.id,
    isCurrent: true,
    project: activeSession.label || "New Session",
    projects: [],
    startedAt: activeSession.createdAt,
    endedAt: activeSession.createdAt,
    totals: aggregateRows([]).totals,
    byTool: [],
    byProject: {},
    recent: [],
  };

  const projectSet = new Set(baseProjects);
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
      maxInputBytes: cfg.maxInputBytes,
      timeoutMs: cfg.timeoutMs,
      allowedRoots: cfg.allowedRoots,
      apiKeyConfigured: cfg.apiKeyConfigured,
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
    byProject,
    recent,
  };
}

export function readStats(dataDir, lastN = 20) {
  const metricsPath = getMetricsPath(dataDir);
  const rows = readMetricsRows(dataDir);
  if (rows.length === 0) {
    return {
      metricsPath,
      totalCalls: 0,
      totalApiCalls: 0,
      summary: "No offload calls recorded yet.",
      recent: [],
    };
  }
  const { totals, byTool } = aggregateRows(rows);
  return {
    metricsPath,
    totalCalls: totals.totalCalls,
    totalApiCalls: totals.totalApiCalls,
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
    tokensSaved: totals.tokensSaved,
    recent: rows.slice(-lastN),
  };
}
