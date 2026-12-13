// Public barrel module re-exporting offload-worker internals from scripts/lib/*.mjs
export {
  PLUGIN_ROOT,
  LEGACY_CONFIG_PATH,
  DEFAULT_PRESETS,
  DEFAULT_CONFIG_PATH,
  safeInt,
  resolveDataDirPath,
  getDataDir,
  getDefaultConfigPath,
  resolveReasoningEffort,
  loadConfig,
  writeSecureJson,
  updateSettings,
  saveApiKeyAndTest,
} from "./lib/config.mjs";

export {
  GIT_SECRET_EXCLUDES,
  CONTENT_SECRET_PATTERNS,
  UNTRUSTED_DATA_GUARD,
  wrapUntrustedContent,
  redactSecrets,
  isSecretPath,
  isAllowedBaseUrl,
  isWithinAllowedRoots,
} from "./lib/security.mjs";

export {
  isBinaryPath,
  estimateTokens,
  detectProjectName,
  globToRegex,
  collectFiles,
  formatNumberedFiles,
  verifyCitations,
} from "./lib/collector.mjs";

export { callWorkerChat } from "./lib/client.mjs";

export {
  SERVER_SESSION_ID,
  getMetricsPath,
  getActiveSessionState,
  startNewSession,
  resolveCallSessionId,
  readActiveJobs,
  beginJob,
  endJob,
  cleanupProcessJobs,
  readMetricsRows,
  clearMetrics,
  recordMetric,
  estimateCostUsd,
  aggregateRows,
  computeRateUsage,
  getMonitorSnapshot,
  readStats,
} from "./lib/telemetry.mjs";

export {
  runOffloadRead,
  runOffloadLog,
  runOffloadReview,
  runOffloadBatch,
  runOffloadDraft,
  runOffloadStats,
} from "./lib/tools.mjs";

export { runSelfBenchmark } from "./lib/benchmark.mjs";
