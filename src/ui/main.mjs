import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/app-with-deps";

const POLL_INTERVAL_MS = 1500;
const TIMER_TICK_MS = 250;

const REF_MODELS = [
  { id: "hydrogen", label: "Flash / Hydrogen", short: "Hydrogen", inputPerMillion: 1.5 },
  { id: "pro_sonnet", label: "Pro / Sonnet", short: "Pro/Sonnet", inputPerMillion: 2.0 },
  { id: "flagship_opus", label: "Flagship / Opus", short: "Flagship/Opus", inputPerMillion: 4.0 },
];

let latestState = null;
let serverTimeOffsetMs = 0;
let livePolling = true;
let activeView = "session"; // "session" | "sessions" | "all"
let selectedProject = "ALL";
let selectedTier = "flagship_opus";
let breakdownOpen = false;
let toolsOpen = false;
let expandedSessions = new Set();
let expandedCalls = new Set();
let settingsOpen = false;
let settingsDirty = false;
let wizardOpen = false;
let wizardDismissed = false;
let wizardStep = 1;
let wizardPreset = "meta";
let benchRunning = false;
let lastBenchResult = null;
let lastSeenCallKey = "";
let freshCallKey = "";
let lastRenderSignature = "";
let pollTimer = null;
let tickTimer = null;
let inFlightPoll = false;
let resetArmedUntil = 0;

const el = (id) => document.getElementById(id);

function fmtTokens(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}K`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(2)}K`;
  return String(Math.round(num));
}

function fmtUsd(val) {
  const n = Number(val || 0);
  if (n >= 10) return `$${n.toFixed(2)}`;
  if (n >= 0.1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(4)}`;
}

function fmtSec(ms) {
  return `${(Math.max(0, Number(ms || 0)) / 1000).toFixed(1)}s`;
}

function fmtTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

function fmtDateTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function shortToolName(tool) {
  return String(tool || "call").replace(/^offload_/, "");
}

function friendlyVerb(tool) {
  switch (shortToolName(tool)) {
    case "read":
      return "Reading & digesting";
    case "review":
      return "Reviewing for bugs";
    case "draft":
      return "Drafting patch/tests";
    case "log":
      return "Analyzing log";
    case "batch":
      return "Running batch sweep";
    default:
      return "Working on";
  }
}

function tagClass(tool, isError) {
  if (isError) return "call-tag call-tag--error";
  const short = shortToolName(tool);
  if (short === "review") return "call-tag call-tag--review";
  if (short === "draft") return "call-tag call-tag--draft";
  if (short === "log") return "call-tag call-tag--log";
  return "call-tag";
}

function setError(msg) {
  const banner = el("error-banner");
  if (!msg) {
    banner.textContent = "";
    banner.classList.add("hidden");
  } else {
    banner.textContent = msg;
    banner.classList.remove("hidden");
  }
}

function renderActiveTimers() {
  if (!latestState) return;
  const jobs = latestState.activeJobs || [];
  const nowEst = Date.now() + serverTimeOffsetMs;
  for (const job of jobs) {
    const node = document.querySelector(`[data-job-timer="${job.id}"]`);
    if (node) {
      node.textContent = fmtSec(nowEst - job.startedAt);
    }
  }
}

function computeClientSavings(totalRaw, totalRet, workerCost, postPromoWorker) {
  return REF_MODELS.map((m) => {
    const withoutUsd = (totalRaw / 1_000_000) * m.inputPerMillion;
    const primaryAfterUsd = (totalRet / 1_000_000) * m.inputPerMillion;
    const withNowUsd = primaryAfterUsd + workerCost;
    const withPostUsd = primaryAfterUsd + postPromoWorker;
    return {
      id: m.id,
      label: m.label,
      short: m.short,
      inputPerMillion: m.inputPerMillion,
      withoutOffloaderUsd: Number(withoutUsd.toFixed(4)),
      withOffloaderUsd: Number(withNowUsd.toFixed(4)),
      netSavedUsd: Number(Math.max(0, withoutUsd - withNowUsd).toFixed(4)),
      netSavedPostPromoUsd: Number(Math.max(0, withoutUsd - withPostUsd).toFixed(4)),
    };
  });
}

function aggregateClientRows(rows) {
  let totalRaw = 0;
  let totalRet = 0;
  let totalComp = 0;
  let totalLat = 0;
  let citeTotal = 0;
  let citeVer = 0;
  let cost = 0;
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
    totalRet += ret;
    totalComp += comp;
    totalLat += lat;
    citeTotal += Number(r.citationsTotal || 0);
    citeVer += Number(r.citationsVerified || 0);
    cost += Number(r.estimatedCostUsd || 0);
    const m = r.modelReturned || r.modelRequested || "unknown";
    if (!isErr) modelsMap.set(m, (modelsMap.get(m) || 0) + 1);
    const t = r.tool || "unknown";
    const cur = byToolMap.get(t) || { tool: t, calls: 0, errors: 0, rawTokens: 0, returnedTokens: 0, totalLat: 0 };
    cur.calls += 1;
    if (isErr) cur.errors += 1;
    cur.rawTokens += raw;
    cur.returnedTokens += ret;
    cur.totalLat += lat;
    byToolMap.set(t, cur);
  }

  const byTool = [...byToolMap.values()]
    .map((x) => ({
      tool: x.tool,
      calls: x.calls,
      errors: x.errors,
      rawTokens: x.rawTokens,
      returnedTokens: x.returnedTokens,
      avgLatencyMs: x.calls ? Math.round(x.totalLat / x.calls) : 0,
      compressionPct: x.rawTokens > 0 ? Number(Math.max(0, (1 - x.returnedTokens / x.rawTokens) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.rawTokens - a.rawTokens);

  const postPromoEstimateUsd = Number(((totalRaw / 1_000_000) * 0.07 + (totalComp / 1_000_000) * 0.35).toFixed(4));
  return {
    totals: {
      totalCalls: rows.length,
      errorCount,
      redactionsTotal,
      totalRawTokens: totalRaw,
      totalReturnedTokens: totalRet,
      totalCompletionTokens: totalComp,
      tokensSaved: Math.max(0, totalRaw - totalRet),
      netCompressionPct: totalRaw > 0 ? Number(Math.max(0, (1 - totalRet / totalRaw) * 100).toFixed(1)) : 0,
      avgLatencyMs: rows.length ? Math.round(totalLat / rows.length) : 0,
      citationsVerified: citeVer,
      citationsTotal: citeTotal,
      citationAccuracyPct: citeTotal > 0 ? Number(((citeVer / citeTotal) * 100).toFixed(1)) : null,
      estimatedCostUsd: Number(cost.toFixed(6)),
      postPromoEstimateUsd,
      savingsComparisons: computeClientSavings(totalRaw, totalRet, cost, postPromoEstimateUsd),
      models: Object.fromEntries(modelsMap),
    },
    byTool,
  };
}

function callKey(r) {
  return `${r.timestamp || ""}|${r.tool || ""}|${r.latencyMs || 0}|${r.rawTokensOffloaded || 0}|${r.targetSummary || ""}`;
}

function buildCallItemNode(r) {
  const isErr = r.status === "error";
  const key = callKey(r);
  const isOpen = expandedCalls.has(key);

  const wrap = document.createElement("div");
  wrap.className = `call-item${isErr ? " call-item--error" : ""}${key === freshCallKey ? " call-item--fresh" : ""}`;

  const row = document.createElement("button");
  row.type = "button";
  row.className = "call-row";
  row.addEventListener("click", () => {
    if (expandedCalls.has(key)) expandedCalls.delete(key);
    else expandedCalls.add(key);
    renderState(latestState);
  });

  const tag = document.createElement("span");
  tag.className = tagClass(r.tool, isErr);
  tag.textContent = shortToolName(r.tool);

  const mid = document.createElement("div");
  mid.className = "call-mid";
  const tokLine = document.createElement("div");
  tokLine.className = "call-tokens";
  if (isErr) {
    tokLine.textContent = r.errorMessage || "Worker call failed";
    tokLine.title = tokLine.textContent;
  } else {
    const target = r.targetSummary ? ` · ${r.targetSummary}` : "";
    tokLine.textContent = `${fmtTokens(r.rawTokensOffloaded)} → ${fmtTokens(r.returnedTokens)}${target}`;
    tokLine.title = tokLine.textContent;
  }

  const subParts = [fmtTime(r.timestamp)];
  if (r.project && r.project !== "earlier") subParts.push(r.project);
  if (r.filesCount) subParts.push(`${r.filesCount}f`);
  if (r.citationsTotal > 0) subParts.push(`cite ${r.citationsVerified}/${r.citationsTotal}`);
  if (r.redactionsCount > 0) subParts.push(`redacted:${r.redactionsCount}`);
  const subLine = document.createElement("div");
  subLine.className = "call-sub";
  subLine.textContent = subParts.filter(Boolean).join(" • ");
  subLine.title = subLine.textContent;
  mid.append(tokLine, subLine);

  const right = document.createElement("div");
  right.className = "call-right";
  const topDiv = document.createElement("div");
  if (isErr) {
    topDiv.className = "err-label";
    topDiv.textContent = "ERR";
  } else {
    const raw = Number(r.rawTokensOffloaded || 0);
    const ret = Number(r.returnedTokens || 0);
    const saved = raw > 0 ? Math.max(0, (1 - ret / raw) * 100).toFixed(1) : "0.0";
    topDiv.className = "saved-pct";
    topDiv.textContent = `${saved}%`;
  }
  const latDiv = document.createElement("div");
  latDiv.className = "muted";
  latDiv.textContent = fmtSec(r.latencyMs);
  right.append(topDiv, latDiv);

  const chev = document.createElement("span");
  chev.className = isOpen ? "call-chevron call-chevron--open" : "call-chevron";
  chev.textContent = "▸";
  chev.setAttribute("aria-hidden", "true");

  row.append(tag, mid, right, chev);
  wrap.append(row);

  if (isOpen) {
    const detail = document.createElement("div");
    detail.className = "call-detail";
    const addLine = (k, v) => {
      const line = document.createElement("div");
      line.className = "call-detail-line";
      const ks = document.createElement("span");
      ks.textContent = k;
      const vs = document.createElement("span");
      vs.className = "mono";
      vs.textContent = v;
      line.append(ks, vs);
      detail.append(line);
    };
    if (r.targetSummary) addLine("Target", r.targetSummary);
    addLine(
      "Model / Effort",
      `${r.modelReturned || r.modelRequested || "—"} (${r.effortUsed || "default"})`
    );
    if (isErr) {
      addLine("Error", r.errorMessage || "Unknown error");
    } else {
      const tierRef = REF_MODELS.find((m) => m.id === selectedTier) || REF_MODELS[2];
      const savedOne =
        (Math.max(0, Number(r.rawTokensOffloaded || 0) - Number(r.returnedTokens || 0)) / 1_000_000) *
        tierRef.inputPerMillion;
      addLine(
        "Tokens",
        `in ${fmtTokens(r.rawTokensOffloaded)} · out/think ${fmtTokens(r.completionTokens)} · returned ${fmtTokens(r.returnedTokens)}`
      );
      addLine(`Est. saved (${tierRef.short})`, fmtUsd(savedOne));
    }
    wrap.append(detail);
  }

  return wrap;
}

function populateSettingsForm(cfg) {
  if (!cfg || settingsDirty) return;
  const presetEl = el("set-preset");
  if (presetEl.querySelector(`option[value="${cfg.activePreset}"]`)) {
    presetEl.value = cfg.activePreset;
  }
  el("set-model").value = cfg.model || "";
  el("set-effort").value = cfg.reasoningEffort ?? "auto";
  el("set-concurrency").value = String(cfg.maxConcurrency || 4);
  el("settings-status").textContent = cfg.apiKeyConfigured ? "key saved locally" : "missing key";
}

function renderFooterLimits(rateUsage, totals) {
  const ru = rateUsage || { rpm: 0, tpm: 0, todayCalls: 0, todayTokens: 0, limits: {} };
  const lim = ru.limits || {};
  const parts = [
    lim.rpd ? `Today: ${ru.todayCalls}/${lim.rpd} req` : `Today: ${ru.todayCalls} req`,
    lim.rpm ? `${ru.rpm}/${lim.rpm} RPM` : `${ru.rpm} RPM`,
  ];
  if (ru.tpm > 0) {
    parts.push(lim.tpm ? `${fmtTokens(ru.tpm)}/${fmtTokens(lim.tpm)} TPM` : `${fmtTokens(ru.tpm)} TPM`);
  }
  el("limits-inline").textContent = parts.join(" • ");

  const alertEl = el("limit-alert");
  const nearRpm = lim.rpm && ru.rpm / lim.rpm >= 0.7;
  const nearTpm = lim.tpm && ru.tpm / lim.tpm >= 0.7;
  const nearRpd = lim.rpd && ru.todayCalls / lim.rpd >= 0.7;
  const reds = Number(totals?.redactionsTotal || 0);

  if (nearRpm || nearTpm || nearRpd) {
    alertEl.className = "alert-chip mono";
    alertEl.textContent = nearRpd ? "Near daily cap" : "Near rate limit";
  } else if (reds > 0) {
    alertEl.className = "alert-chip alert-chip--safe mono";
    alertEl.textContent = `${reds} secret${reds === 1 ? "" : "s"} redacted`;
  } else {
    alertEl.className = "alert-chip mono hidden";
  }
}

function renderBenchmarkCard(result, errMsg) {
  const card = el("bench-card");
  const verdictEl = el("bench-verdict");
  const body = el("bench-body");
  card.classList.remove("hidden");
  body.replaceChildren();

  if (errMsg) {
    verdictEl.className = "badge badge--danger";
    verdictEl.textContent = "FAILED";
    const div = document.createElement("div");
    div.className = "error-text";
    div.textContent = errMsg;
    body.append(div);
    return;
  }

  if (!result) {
    verdictEl.className = "badge badge--working";
    verdictEl.textContent = "RUNNING…";
    const div = document.createElement("div");
    div.className = "muted";
    div.textContent = "Running 4 gates (safety + redaction, compression/citations, 3 planted bugs, clean control)…";
    body.append(div);
    return;
  }

  lastBenchResult = result;
  verdictEl.className =
    result.verdict === "TRUSTED"
      ? "badge badge--current"
      : result.verdict === "GOOD"
        ? "badge badge--working"
        : "badge badge--danger";
  verdictEl.textContent = result.verdict;

  const rows = [
    ["Model", `${result.modelVerified} (${result.effortSetting})`],
    ["Safety & Redaction", result.safetyOk ? "PASS" : "FAIL"],
    ["Compression", `${fmtTokens(result.rawTokens)} → ${fmtTokens(result.returnedTokens)} (${result.compressionPct}%)`],
    ["Citations", `${result.citationsVerified}/${result.citationsTotal} (${result.citationAccuracyPct}%)`],
    ["Planted Bugs", `${result.bugsCaught}/${result.bugsTotal} caught`],
    ["Clean Control", result.cleanPassed ? "PASS (0 HIGH/MED)" : `${result.highAlarms} HIGH / ${result.medAlarms} MED`],
    ["Avg Latency", fmtSec(result.avgLatencyMs)],
  ];
  for (const [k, v] of rows) {
    const r = document.createElement("div");
    r.className = "bench-row";
    const kl = document.createElement("span");
    kl.className = "muted";
    kl.textContent = k;
    const vl = document.createElement("span");
    vl.className = "mono";
    vl.textContent = v;
    r.append(kl, vl);
    body.append(r);
  }

  // Update subtle summary inside Settings so user can close the big card and still recall result
  const mini = el("bench-mini-status");
  mini.classList.remove("hidden");
  mini.replaceChildren();
  const txt = document.createElement("span");
  txt.textContent = `Last self-test (${fmtTime(result.ranAt)}): ${result.verdict} · ${result.bugsCaught}/${result.bugsTotal} bugs · ${result.compressionPct}% offloaded`;
  const showBtn = document.createElement("button");
  showBtn.type = "button";
  showBtn.className = "link-btn";
  showBtn.textContent = "Show";
  showBtn.addEventListener("click", () => el("bench-card").classList.remove("hidden"));
  mini.append(txt, showBtn);
}

function computeRenderSignature(state) {
  const newest = Array.isArray(state.recent) && state.recent.length > 0 ? callKey(state.recent[0]) : "";
  const activeIds = (state.activeJobs || []).map((j) => `${j.id}:${j.startedAt}`).join(",");
  const cfg = state.config || {};
  const ru = state.rateUsage || {};
  const t = state.totals || {};
  return JSON.stringify([
    activeView,
    selectedProject,
    selectedTier,
    breakdownOpen,
    toolsOpen,
    wizardOpen,
    freshCallKey,
    [...expandedCalls].sort().join(","),
    [...expandedSessions].sort().join(","),
    state.currentSessionId || "",
    state.currentSessionLabel || "",
    (state.projects || []).join(","),
    (state.sessions || []).length,
    t.totalCalls || 0,
    t.totalRawTokens || 0,
    t.errorCount || 0,
    t.redactionsTotal || 0,
    newest,
    activeIds,
    cfg.activePreset,
    cfg.model,
    cfg.baseUrl,
    cfg.reasoningEffort,
    cfg.maxConcurrency,
    cfg.apiKeyConfigured,
    ru.rpm || 0,
    ru.tpm || 0,
    ru.todayCalls || 0,
    ru.todayTokens || 0,
  ]);
}

function renderState(state, force = false) {
  if (!state || typeof state !== "object") return;
  latestState = state;
  if (typeof state.now === "number") {
    serverTimeOffsetMs = state.now - Date.now();
  }

  // Highlight newly arrived call briefly
  const newestRow = Array.isArray(state.recent) && state.recent.length > 0 ? state.recent[0] : null;
  if (newestRow) {
    const k = callKey(newestRow);
    if (lastSeenCallKey && k !== lastSeenCallKey) {
      freshCallKey = k;
      setTimeout(() => {
        if (freshCallKey === k) {
          freshCallKey = "";
          if (latestState) renderState(latestState, true);
        }
      }, 3000);
    }
    lastSeenCallKey = k;
  }

  const sig = computeRenderSignature(state);
  if (!force && sig === lastRenderSignature) {
    el("btn-sync-footer").textContent = `${livePolling ? "Live" : "Paused"} · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
    setError("");
    return;
  }
  lastRenderSignature = sig;

  const jobs = Array.isArray(state.activeJobs) ? state.activeJobs : [];
  const isWorking = jobs.length > 0;
  const cfg = state.config || {};

  // Header
  el("status-dot").className = isWorking ? "dot dot--working" : "dot dot--idle";
  const badge = el("status-badge");
  badge.className = isWorking ? "badge badge--working" : "badge badge--idle";
  badge.textContent = isWorking ? `WORKING (${jobs.length})` : "IDLE";
  el("model-subtitle").textContent = `${cfg.activePreset || "meta"} / ${cfg.model || "muse-ember-1.1"} • effort: ${cfg.reasoningEffort || "default"}`;

  // Key warning & auto-wizard on first unconfigured launch
  const keyWarn = el("key-warning");
  const needsSetup = !cfg.apiKeyConfigured && cfg.activePreset !== "ollama";
  if (needsSetup) {
    if (!wizardOpen && !wizardDismissed) {
      openWizard(cfg.activePreset || "meta");
    }
    keyWarn.classList.toggle("hidden", wizardOpen);
  } else {
    keyWarn.classList.add("hidden");
  }

  populateSettingsForm(cfg);
  renderFooterLimits(state.rateUsage, state.totals);

  // Active jobs banner
  const activeSection = el("active-section");
  const activeList = el("active-list");
  if (isWorking) {
    activeSection.classList.remove("hidden");
    el("active-count").textContent = `${jobs.length} running`;
    activeList.replaceChildren();
    const nowEst = Date.now() + serverTimeOffsetMs;
    for (const job of jobs) {
      const row = document.createElement("div");
      row.className = "active-item";
      const main = document.createElement("div");
      main.className = "active-main";
      const toolDiv = document.createElement("div");
      toolDiv.className = "active-tool";
      const proj = job.project ? `${job.project}: ` : "";
      toolDiv.textContent = `${proj}${friendlyVerb(job.tool)} ${job.filesCount || 0} file${job.filesCount === 1 ? "" : "s"} (~${fmtTokens(job.rawTokens)} tok)`;
      const targetDiv = document.createElement("div");
      targetDiv.className = "active-target";
      targetDiv.textContent = `${job.tool} · ${job.targetSummary || job.model || ""}`;
      main.append(toolDiv, targetDiv);

      const timerDiv = document.createElement("div");
      timerDiv.className = "active-timer";
      timerDiv.dataset.jobTimer = job.id;
      timerDiv.textContent = fmtSec(nowEst - job.startedAt);
      row.append(main, timerDiv);
      activeList.append(row);
    }
  } else {
    activeSection.classList.add("hidden");
    activeList.replaceChildren();
  }

  // Project pills
  const projects = Array.isArray(state.projects) ? state.projects : [];
  if (selectedProject !== "ALL" && !projects.includes(selectedProject)) selectedProject = "ALL";
  const pillsHost = el("project-pills");
  pillsHost.replaceChildren();
  if (projects.length > 1) {
    for (const p of ["ALL", ...projects]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = p === selectedProject ? "proj-pill proj-pill--active" : "proj-pill";
      btn.textContent = p === "ALL" ? "All" : p;
      btn.addEventListener("click", () => {
        selectedProject = p;
        renderState(latestState);
      });
      pillsHost.append(btn);
    }
  }

  for (const tabBtn of document.querySelectorAll(".tab")) {
    tabBtn.classList.toggle("tab--active", tabBtn.dataset.view === activeView);
  }
  for (const pill of document.querySelectorAll(".tier-pill")) {
    pill.classList.toggle("tier-pill--active", pill.dataset.tier === selectedTier);
  }

  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  const filteredSessions =
    selectedProject === "ALL"
      ? sessions
      : sessions.filter((s) => (s.projects || []).includes(selectedProject));

  if (activeView === "sessions") {
    el("overview-container").classList.add("hidden");
    el("sessions-container").classList.remove("hidden");
    el("sessions-summary").textContent = `${filteredSessions.length} session${filteredSessions.length === 1 ? "" : "s"} tracked${selectedProject === "ALL" ? "" : ` in ${selectedProject}`} — click any session to inspect calls.`;

    const host = el("sessions-list");
    host.replaceChildren();
    if (filteredSessions.length === 0) {
      const empty = document.createElement("div");
      empty.className = "card empty";
      empty.textContent = "No sessions match this filter yet.";
      host.append(empty);
    } else {
      for (const s of filteredSessions) {
        const card = document.createElement("div");
        card.className = "session-card";
        const isOpen = expandedSessions.has(s.id);

        const head = document.createElement("button");
        head.type = "button";
        head.className = "session-head";
        head.addEventListener("click", () => {
          if (expandedSessions.has(s.id)) expandedSessions.delete(s.id);
          else expandedSessions.add(s.id);
          renderState(latestState);
        });

        const left = document.createElement("div");
        left.className = "session-left";
        const titleRow = document.createElement("div");
        titleRow.className = "session-title-row";
        const projSpan = document.createElement("span");
        projSpan.className = "session-proj";
        projSpan.textContent = s.project || "general";
        titleRow.append(projSpan);
        if (s.isCurrent) {
          const cur = document.createElement("span");
          cur.className = "badge badge--current";
          cur.textContent = "CURRENT";
          titleRow.append(cur);
        }
        const meta = document.createElement("div");
        meta.className = "call-sub";
        const citeStr = s.totals.citationAccuracyPct !== null ? ` • cite ${s.totals.citationAccuracyPct}%` : "";
        meta.textContent = `${fmtDateTime(s.startedAt)} • ${s.totals.totalCalls} calls • avg ${fmtSec(s.totals.avgLatencyMs)}${citeStr}`;
        left.append(titleRow, meta);

        const right = document.createElement("div");
        right.className = "session-right";
        const savedDiv = document.createElement("div");
        savedDiv.className = "saved-pct";
        savedDiv.textContent = `${s.totals.netCompressionPct}% offloaded`;
        const tokDiv = document.createElement("div");
        tokDiv.className = "muted";
        tokDiv.textContent = `${fmtTokens(s.totals.totalRawTokens)} → ${fmtTokens(s.totals.totalReturnedTokens)}`;
        right.append(savedDiv, tokDiv);

        head.append(left, right);
        card.append(head);

        if (isOpen) {
          const body = document.createElement("div");
          body.className = "session-body";
          for (const r of s.recent || []) {
            body.append(buildCallItemNode(r));
          }
          card.append(body);
        }
        host.append(card);
      }
    }
  } else {
    el("overview-container").classList.remove("hidden");
    el("sessions-container").classList.add("hidden");

    let rows = [];
    let scopeLabel = "All time";
    if (activeView === "session") {
      const cur = state.currentSession || null;
      rows = cur ? cur.recent || [] : [];
      if (selectedProject !== "ALL") {
        rows = rows.filter((r) => (r.project || "earlier") === selectedProject);
      }
      scopeLabel = `This session · ${state.currentSessionLabel || cur?.project || "active"}`;
    } else {
      rows = Array.isArray(state.recent) ? state.recent : [];
      if (selectedProject !== "ALL") {
        rows = rows.filter((r) => (r.project || "earlier") === selectedProject);
      }
      scopeLabel = selectedProject === "ALL" ? "All time" : `All time · ${selectedProject}`;
    }

    const useServerAllTotals = activeView === "all" && selectedProject === "ALL";
    const computed = useServerAllTotals
      ? { totals: state.totals || {}, byTool: state.byTool || [] }
      : aggregateClientRows(rows);
    const t = computed.totals;
    const byTool = computed.byTool;

    const totalCalls = Number(t.totalCalls || 0);
    const totalRaw = Number(t.totalRawTokens || 0);
    const totalRet = Number(t.totalReturnedTokens || 0);
    const savedTok = Math.max(0, totalRaw - totalRet);

    const comparisons = Array.isArray(t.savingsComparisons)
      ? t.savingsComparisons
      : computeClientSavings(totalRaw, totalRet, Number(t.estimatedCostUsd || 0), Number(t.postPromoEstimateUsd || 0));
    const activeTierObj = comparisons.find((c) => c.id === selectedTier) || comparisons[2] || comparisons[0];
    const refMeta = REF_MODELS.find((m) => m.id === selectedTier) || REF_MODELS[2];

    // Unified Hero Card
    el("hero-kicker").textContent = `${scopeLabel} • ${totalCalls} call${totalCalls === 1 ? "" : "s"}${totalCalls ? ` • avg ${fmtSec(t.avgLatencyMs)}` : ""}`;
    el("hero-saved-tok").textContent = fmtTokens(savedTok);
    el("hero-pct-pill").textContent = `${Number(t.netCompressionPct || 0).toFixed(1)}%`;

    if (activeTierObj && totalRaw > 0) {
      el("hero-saved-usd").textContent = `-${fmtUsd(activeTierObj.netSavedUsd)}`;
      el("hero-money-sub").textContent = `${fmtUsd(activeTierObj.withoutOffloaderUsd)} → ${fmtUsd(activeTierObj.withOffloaderUsd)} (${refMeta.short})`;
    } else {
      el("hero-saved-usd").textContent = "$0.00";
      el("hero-money-sub").textContent = `vs ${refMeta.short} ($${refMeta.inputPerMillion.toFixed(2)}/M)`;
    }

    if (totalRaw > 0) {
      const retPct = Math.min(100, Math.max(0.8, (totalRet / totalRaw) * 100));
      el("ratio-saved").style.width = `${Math.max(0, 100 - retPct).toFixed(2)}%`;
      el("ratio-returned").style.width = `${retPct.toFixed(2)}%`;
    } else {
      el("ratio-saved").style.width = "0%";
      el("ratio-returned").style.width = "0%";
    }

    el("stat-flow").textContent = `${fmtTokens(totalRaw)} → ${fmtTokens(totalRet)} tok`;
    el("stat-citations").textContent =
      t.citationAccuracyPct !== null && t.citationAccuracyPct !== undefined
        ? `cite: ${t.citationAccuracyPct}% (${t.citationsVerified}/${t.citationsTotal})`
        : "cite: —";
    el("stat-cost").textContent = `worker: $${Number(t.estimatedCostUsd || 0).toFixed(2)} (~$${Number(t.postPromoEstimateUsd || 0).toFixed(3)} paid)`;

    // Collapsible 3-tier breakdown
    el("cost-breakdown").classList.toggle("hidden", !breakdownOpen);
    el("btn-toggle-breakdown").textContent = breakdownOpen ? "Details ▴" : "Details ▾";
    if (breakdownOpen) {
      const savingsHost = el("savings-table");
      savingsHost.replaceChildren();
      const head = document.createElement("div");
      head.className = "savings-row savings-row--head";
      for (const label of ["Primary Tier", "Without", "With", "Saved"]) {
        const span = document.createElement("span");
        span.className = label === "Primary Tier" ? "" : "savings-num";
        span.textContent = label;
        head.append(span);
      }
      savingsHost.append(head);
      for (const c of comparisons) {
        const r = document.createElement("div");
        r.className = "savings-row";
        const m = document.createElement("span");
        m.className = "savings-model";
        m.textContent = `${c.label} ($${c.inputPerMillion.toFixed(2)}/M)`;
        const w = document.createElement("span");
        w.className = "savings-num muted";
        w.textContent = fmtUsd(c.withoutOffloaderUsd);
        const wi = document.createElement("span");
        wi.className = "savings-num";
        wi.textContent = fmtUsd(c.withOffloaderUsd);
        const sv = document.createElement("span");
        sv.className = "savings-num savings-win";
        sv.textContent = `-${fmtUsd(c.netSavedUsd)}`;
        sv.title = `Post-promo net saved: ${fmtUsd(c.netSavedPostPromoUsd)}`;
        r.append(m, w, wi, sv);
        savingsHost.append(r);
      }
    }

    // Collapsible By-Tool drawer inside Call Activity card
    el("tools-drawer").classList.toggle("hidden", !toolsOpen);
    el("btn-toggle-tools").textContent = toolsOpen ? "By Tool ▴" : "By Tool ▾";
    if (toolsOpen) {
      const barsHost = el("tool-bars");
      barsHost.replaceChildren();
      if (byTool.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "No tool calls in this view yet.";
        barsHost.append(empty);
      } else {
        const maxRaw = Math.max(1, ...byTool.map((b) => Number(b.rawTokens || 0)));
        for (const item of byTool) {
          const row = document.createElement("div");
          row.className = "tool-row";
          const top = document.createElement("div");
          top.className = "tool-row-top";
          const left = document.createElement("span");
          left.className = "tool-name";
          left.textContent = `${item.tool} (${item.calls}${item.errors ? `, ${item.errors} err` : ""})`;
          const right = document.createElement("span");
          right.className = "mono muted";
          right.textContent = `${fmtTokens(item.rawTokens)} → ${fmtTokens(item.returnedTokens)} (${item.compressionPct}%) • ${fmtSec(item.avgLatencyMs)}`;
          top.append(left, right);
          const bg = document.createElement("div");
          bg.className = "tool-bar-bg";
          const fill = document.createElement("div");
          fill.className = "tool-bar-fill";
          fill.style.width = `${Math.max(4, (item.rawTokens / maxRaw) * 100).toFixed(1)}%`;
          bg.append(fill);
          row.append(top, bg);
          barsHost.append(row);
        }
      }
    }

    // Recent calls (above the fold, click to expand!)
    el("recent-meta").textContent = rows.length ? `${rows.length} calls · tap to inspect` : "";
    const recentList = el("recent-list");
    recentList.replaceChildren();
    if (rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent =
        activeView === "session"
          ? "Clean slate for this session—switch to Sessions or All Time to view history."
          : "Waiting for first worker call…";
      recentList.append(empty);
    } else {
      for (const r of rows) {
        recentList.append(buildCallItemNode(r));
      }
    }
  }

  el("btn-sync-footer").textContent = `${livePolling ? "Live" : "Paused"} · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
  setError("");
}

const app = new App({ name: "Offload Monitor", version: "2.1.1" }, {});

app.ontoolresult = (result) => {
  if (result?.structuredContent?.benchmark) {
    renderBenchmarkCard(result.structuredContent.benchmark);
  } else if (result?.structuredContent) {
    renderState(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function pollNow() {
  if (inFlightPoll) return;
  inFlightPoll = true;
  try {
    const res = await app.callServerTool({
      name: "app_get_monitor_state",
      arguments: { last_n: 60 },
    });
    if (res?.structuredContent) {
      renderState(res.structuredContent);
    }
  } catch (err) {
    setError(`Sync error: ${err?.message || String(err)}`);
  } finally {
    inFlightPoll = false;
  }
}

function startTimers() {
  if (pollTimer) clearInterval(pollTimer);
  if (tickTimer) clearInterval(tickTimer);
  pollTimer = setInterval(() => {
    if (livePolling) pollNow();
  }, POLL_INTERVAL_MS);
  tickTimer = setInterval(renderActiveTimers, TIMER_TICK_MS);
}

async function triggerBenchmark() {
  if (benchRunning) return;
  benchRunning = true;
  const btn = el("btn-bench");
  const rerunBtn = el("btn-bench-rerun");
  btn.disabled = true;
  rerunBtn.disabled = true;
  btn.textContent = "Testing…";
  renderBenchmarkCard(null, null);
  try {
    const res = await app.callServerTool({ name: "app_run_benchmark", arguments: {} });
    if (res?.isError) {
      renderBenchmarkCard(null, res?.content?.[0]?.text || "Benchmark error");
    } else if (res?.structuredContent?.benchmark) {
      renderBenchmarkCard(res.structuredContent.benchmark, null);
    }
  } catch (err) {
    renderBenchmarkCard(null, err?.message || String(err));
  } finally {
    benchRunning = false;
    btn.disabled = false;
    rerunBtn.disabled = false;
    btn.textContent = "Run Self-Test";
  }
}

for (const tabBtn of document.querySelectorAll(".tab")) {
  tabBtn.addEventListener("click", () => {
    activeView = tabBtn.dataset.view || "session";
    if (latestState) renderState(latestState);
  });
}

for (const pill of document.querySelectorAll(".tier-pill")) {
  pill.addEventListener("click", () => {
    selectedTier = pill.dataset.tier || "flagship_opus";
    if (latestState) renderState(latestState);
  });
}

el("btn-toggle-breakdown").addEventListener("click", () => {
  breakdownOpen = !breakdownOpen;
  if (latestState) renderState(latestState);
});

el("btn-toggle-tools").addEventListener("click", () => {
  toolsOpen = !toolsOpen;
  if (latestState) renderState(latestState);
});

el("btn-new-session").addEventListener("click", async () => {
  try {
    const res = await app.callServerTool({ name: "app_new_session", arguments: {} });
    activeView = "session";
    if (res?.structuredContent) renderState(res.structuredContent);
    else await pollNow();
  } catch (err) {
    setError(`New session failed: ${err?.message || String(err)}`);
  }
});

el("btn-bench").addEventListener("click", triggerBenchmark);
el("btn-bench-rerun").addEventListener("click", triggerBenchmark);
el("btn-bench-close").addEventListener("click", () => {
  el("bench-card").classList.add("hidden");
});

el("btn-live").addEventListener("click", () => {
  livePolling = !livePolling;
  const btn = el("btn-live");
  btn.textContent = livePolling ? "Live" : "Paused";
  btn.classList.toggle("btn--active", livePolling);
  if (livePolling) pollNow();
});

el("btn-sync-footer").addEventListener("click", () => pollNow());

function toggleSettings(forceState) {
  settingsOpen = forceState !== undefined ? forceState : !settingsOpen;
  el("settings-drawer").classList.toggle("hidden", !settingsOpen);
  el("btn-settings").classList.toggle("btn--active", settingsOpen);
  if (settingsOpen && latestState?.config) {
    settingsDirty = false;
    populateSettingsForm(latestState.config);
  }
}

const WIZARD_PORTALS = {
  meta: {
    url: "https://dev.meta.ai",
    hint: "Sign in at dev.meta.ai → API Keys → Create Key",
    defaultModel: "muse-ember-1.1",
  },
  openrouter: {
    url: "https://openrouter.ai/keys",
    hint: "Sign in at openrouter.ai/keys → Create Key (no card required)",
    defaultModel: "meta/muse-ember-1.1:free",
  },
  ollama: {
    url: "",
    hint: "Make sure Ollama is running locally (ollama serve)",
    defaultModel: "qwen2.5-coder:14b",
  },
};

function renderWizardStep() {
  el("wizard-card").classList.toggle("hidden", !wizardOpen);
  if (!wizardOpen) return;
  el("wiz-step-badge").textContent = `STEP ${wizardStep} / 3`;
  el("wiz-step-1").classList.toggle("hidden", wizardStep !== 1);
  el("wiz-step-2").classList.toggle("hidden", wizardStep !== 2);
  el("wiz-step-3").classList.toggle("hidden", wizardStep !== 3);

  for (const btn of document.querySelectorAll(".wiz-option")) {
    btn.classList.toggle("wiz-option--active", btn.dataset.wizPreset === wizardPreset);
  }

  if (wizardStep === 2) {
    const p = WIZARD_PORTALS[wizardPreset] || WIZARD_PORTALS.meta;
    const presetCfg = latestState?.config?.presets?.[wizardPreset];
    el("wiz-step2-title").textContent =
      wizardPreset === "ollama"
        ? "Verify your local Ollama server:"
        : `Connect your ${wizardPreset === "meta" ? "Meta Model API" : "OpenRouter"} key:`;
    el("wiz-portal-hint").textContent = p.hint;
    const canOpenLinks = Boolean(app.getHostCapabilities()?.openLinks);
    el("btn-wiz-portal").classList.toggle("hidden", !p.url || !canOpenLinks);
    el("wiz-key-field").classList.toggle("hidden", wizardPreset === "ollama");
    el("wiz-model").value = presetCfg?.model || p.defaultModel;
    el("wiz-api-key").placeholder = presetCfg?.apiKeyConfigured
      ? "Key already saved — leave blank to keep & test, or paste a new key"
      : "Paste your API key here (masked, never visible to chat/LLM)";
  }
}

function openWizard(preset) {
  wizardOpen = true;
  wizardStep = 1;
  wizardPreset = preset || latestState?.config?.activePreset || "meta";
  el("wiz-test-feedback").classList.add("hidden");
  el("wiz-api-key").value = "";
  toggleSettings(false);
  el("key-warning").classList.add("hidden");
  renderWizardStep();
}

function closeWizard() {
  wizardOpen = false;
  wizardDismissed = true;
  el("wiz-api-key").value = "";
  el("wizard-card").classList.add("hidden");
  if (latestState) renderState(latestState, true);
}

for (const opt of document.querySelectorAll(".wiz-option")) {
  opt.addEventListener("click", () => {
    wizardPreset = opt.dataset.wizPreset || "meta";
    renderWizardStep();
  });
}

el("btn-open-wizard").addEventListener("click", () => openWizard());
el("btn-open-wizard-warn").addEventListener("click", () => openWizard());
el("btn-close-wizard").addEventListener("click", () => closeWizard());
el("btn-wiz-finish").addEventListener("click", () => closeWizard());

el("btn-wiz-next-1").addEventListener("click", () => {
  wizardStep = 2;
  el("wiz-test-feedback").classList.add("hidden");
  renderWizardStep();
});

el("btn-wiz-back-2").addEventListener("click", () => {
  wizardStep = 1;
  renderWizardStep();
});

el("btn-wiz-portal").addEventListener("click", async () => {
  const url = WIZARD_PORTALS[wizardPreset]?.url;
  if (url) {
    try {
      await app.openLink({ url });
    } catch {
      // ignore if host declines
    }
  }
});

el("btn-wiz-connect").addEventListener("click", async () => {
  const btn = el("btn-wiz-connect");
  const fb = el("wiz-test-feedback");
  btn.disabled = true;
  btn.textContent = "Testing…";
  fb.classList.add("hidden");
  try {
    const apiKey = el("wiz-api-key").value.trim();
    const model = el("wiz-model").value.trim();
    // Clear key from DOM input immediately
    el("wiz-api-key").value = "";
    const res = await app.callServerTool({
      name: "app_save_api_key",
      arguments: {
        preset: wizardPreset,
        apiKey,
        model,
        testConnection: true,
      },
    });
    const sc = res?.structuredContent || {};
    const wt = sc.wizardTest;
    if (sc.config) renderState(sc, true);
    if (wt?.ok) {
      wizardStep = 3;
      el("wiz-done-title").textContent = `Connected to ${wt.preset} / ${wt.modelReturned || wt.model} (${fmtSec(wt.latencyMs)})`;
      el("wiz-done-sub").textContent = "Saved locally outside the repo in plugin_data/config.json. Ready to offload!";
      renderWizardStep();
    } else {
      fb.classList.remove("hidden");
      fb.replaceChildren();
      const msgDiv = document.createElement("div");
      msgDiv.textContent = wt?.billingUrl
        ? "Your Meta API key is valid, but Meta requires billing setup before completions run."
        : wt?.error || "Connection test failed.";
      fb.append(msgDiv);
      if (wt?.billingUrl) {
        const act = document.createElement("div");
        act.className = "wiz-feedback-actions";
        if (app.getHostCapabilities()?.openLinks) {
          const billBtn = document.createElement("button");
          billBtn.type = "button";
          billBtn.className = "btn btn--primary";
          billBtn.textContent = "Open Meta Billing ↗";
          billBtn.addEventListener("click", () => app.openLink({ url: wt.billingUrl }).catch(() => {}));
          act.append(billBtn);
        }
        const orBtn = document.createElement("button");
        orBtn.type = "button";
        orBtn.className = "btn";
        orBtn.textContent = "Switch to OpenRouter (No Card)";
        orBtn.addEventListener("click", () => {
          wizardPreset = "openrouter";
          fb.classList.add("hidden");
          renderWizardStep();
        });
        act.append(orBtn);
        fb.append(act);
      }
    }
  } catch (err) {
    fb.classList.remove("hidden");
    fb.textContent = err?.message || String(err);
  } finally {
    btn.disabled = false;
    btn.textContent = "Save & Test Connection";
  }
});

el("btn-wiz-selftest").addEventListener("click", () => {
  closeWizard();
  triggerBenchmark();
});

el("btn-settings").addEventListener("click", () => toggleSettings());
el("btn-close-settings").addEventListener("click", () => toggleSettings(false));

el("set-preset").addEventListener("change", () => {
  settingsDirty = true;
  const presetName = el("set-preset").value;
  const presetInfo = latestState?.config?.presets?.[presetName];
  if (presetInfo) {
    el("set-model").value = presetInfo.model || "";
    el("set-effort").value = presetInfo.reasoningEffort ?? "";
    el("settings-status").textContent = presetInfo.apiKeyConfigured ? "key ready" : "run setup-wizard";
  }
});

for (const id of ["set-model", "set-effort", "set-concurrency"]) {
  el(id).addEventListener("input", () => {
    settingsDirty = true;
  });
}

el("btn-save-settings").addEventListener("click", async () => {
  try {
    const res = await app.callServerTool({
      name: "app_update_settings",
      arguments: {
        activePreset: el("set-preset").value,
        model: el("set-model").value.trim(),
        reasoningEffort: el("set-effort").value,
        maxConcurrency: Number(el("set-concurrency").value) || 4,
      },
    });
    settingsDirty = false;
    el("settings-status").textContent = "saved!";
    if (res?.structuredContent) renderState(res.structuredContent);
  } catch (err) {
    setError(`Save failed: ${err?.message || String(err)}`);
  }
});

el("btn-reset").addEventListener("click", async () => {
  const btn = el("btn-reset");
  const now = Date.now();
  if (now > resetArmedUntil) {
    resetArmedUntil = now + 4000;
    btn.textContent = "Confirm Clear?";
    btn.classList.add("confirming");
    setTimeout(() => {
      if (Date.now() >= resetArmedUntil) {
        btn.textContent = "Reset Metrics";
        btn.classList.remove("confirming");
      }
    }, 4100);
    return;
  }
  resetArmedUntil = 0;
  btn.textContent = "Reset Metrics";
  btn.classList.remove("confirming");
  try {
    const res = await app.callServerTool({ name: "app_reset_metrics", arguments: {} });
    if (res?.structuredContent) renderState(res.structuredContent);
    else await pollNow();
  } catch (err) {
    setError(`Reset failed: ${err?.message || String(err)}`);
  }
});

await app.connect();
const ctx = app.getHostContext();
if (ctx?.theme) applyDocumentTheme(ctx.theme);
if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
startTimers();
await pollNow();
