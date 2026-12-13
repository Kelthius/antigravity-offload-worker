#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  runOffloadRead,
  runOffloadLog,
  runOffloadReview,
  runOffloadBatch,
  runOffloadDraft,
  runOffloadStats,
  getMonitorSnapshot,
  clearMetrics,
  updateSettings,
  saveApiKeyAndTest,
  startNewSession,
  runSelfBenchmark,
  cleanupProcessJobs,
} from "./core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const APP_URI = "ui://offload-worker/monitor.html";
const APP_MIME_TYPE = "text/html;profile=mcp-app";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--data-dir" && argv[i + 1]) {
      out.dataDir = argv[++i];
    } else if (argv[i] === "--config" && argv[i + 1]) {
      out.configPath = argv[++i];
    }
  }
  return out;
}

const runtimeOpts = parseArgs(process.argv.slice(2));
const inFlightControllers = new Map();

let cachedHtmlPath = "";
let cachedHtmlMtime = -1;
let cachedHtmlText = "";

function readMonitorHtml() {
  const override = (process.env.OFFLOAD_MONITOR_HTML || "").trim();
  const htmlPath = override ? path.resolve(override) : path.join(PLUGIN_ROOT, "dist", "monitor.html");
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Monitor UI bundle not found at ${htmlPath}. Run "npm run build:ui" inside ${PLUGIN_ROOT}.`);
  }
  const stat = fs.statSync(htmlPath);
  if (htmlPath === cachedHtmlPath && stat.mtimeMs === cachedHtmlMtime && cachedHtmlText) {
    return cachedHtmlText;
  }
  cachedHtmlText = fs.readFileSync(htmlPath, "utf8");
  cachedHtmlPath = htmlPath;
  cachedHtmlMtime = stat.mtimeMs;
  return cachedHtmlText;
}

const SESSION_PROP = {
  type: "string",
  description: "Optional conversation/session ID (pass the current Antigravity Conversation ID to group telemetry per chat).",
};

const TOOLS = [
  {
    name: "offload_read",
    description:
      "Read multiple files, directories, or globs locally and ask the worker model (e.g. Muse Ember 1.1) for a concise, line-cited answer. Keeps large raw file contents out of Antigravity's context window, redacts inline secrets, and verifies file:line citations.",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "File paths, directory paths, or glob patterns to read locally.",
        },
        question: {
          type: "string",
          description: "Specific question or extraction task to run over the matched files.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for resolving relative paths/globs.",
        },
        session_id: SESSION_PROP,
        max_files: {
          type: "integer",
          description: "Maximum number of files to include (default 40).",
        },
        max_bytes: {
          type: "integer",
          description: "Maximum total bytes to read (default 600000).",
        },
      },
      required: ["paths", "question"],
    },
  },
  {
    name: "offload_log",
    description:
      "Analyze a large build, test, or runtime log file/text outside Antigravity's context window and return root causes and exact file:line pointers.",
    inputSchema: {
      type: "object",
      properties: {
        log_path: {
          type: "string",
          description: "Path to a log file to read locally.",
        },
        log_text: {
          type: "string",
          description: "Raw log text (use log_path instead when a file exists on disk).",
        },
        question: {
          type: "string",
          description: "Optional specific question about the log.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for resolving log_path.",
        },
        session_id: SESSION_PROP,
      },
    },
  },
  {
    name: "offload_review",
    description:
      "Get an independent cross-model adversarial code review on a git diff or set of files, focusing on bugs, edge cases, race conditions, and security issues.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: {
          type: "string",
          description: "Git repository path (for git diff mode) or base directory for paths.",
        },
        diff_range: {
          type: "string",
          description: "Optional git diff args (e.g. '--staged', 'HEAD~1..HEAD'). Defaults to 'HEAD'.",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit files/globs to review instead of git diff.",
        },
        focus: {
          type: "string",
          description: "Optional review focus areas.",
        },
        session_id: SESSION_PROP,
      },
    },
  },
  {
    name: "offload_batch",
    description:
      "Run an analysis, audit, or drafting instruction across multiple files in parallel using the worker model.",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Files, directories, or globs to process in parallel.",
        },
        instruction: {
          type: "string",
          description: "Instruction to apply to each file.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for resolving relative paths/globs.",
        },
        session_id: SESSION_PROP,
        concurrency: {
          type: "integer",
          description: "Parallel requests cap (1-8, default 4).",
        },
        max_files: {
          type: "integer",
          description: "Maximum files to process (default 25).",
        },
      },
      required: ["paths", "instruction"],
    },
  },
  {
    name: "offload_draft",
    description:
      "Draft tightly-specced code, unit/regression tests, boilerplate, or isolated patches using the worker model (read-only: returns draft edits/code for the primary agent to review, apply, and test).",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Target and reference files to read locally as context.",
        },
        spec: {
          type: "string",
          description: "Exact implementation specification, invariants, and acceptance criteria.",
        },
        cwd: {
          type: "string",
          description: "Optional working directory for resolving relative paths.",
        },
        session_id: SESSION_PROP,
        output_mode: {
          type: "string",
          enum: ["patch", "tests", "files"],
          description:
            "Output format: 'patch' (minimal anchor/replacement edits, default), 'tests' (ready test code), or 'files' (full file blocks).",
        },
        max_files: {
          type: "integer",
          description: "Maximum reference/target files to load (default 15).",
        },
      },
      required: ["paths", "spec"],
    },
  },
  {
    name: "offload_stats",
    description:
      "Show verified local telemetry from metrics.jsonl: API models returned, total tokens offloaded vs returned, compression ratio, latency, and citation accuracy.",
    inputSchema: {
      type: "object",
      properties: {
        last_n: {
          type: "integer",
          description: "Number of recent entries to inspect (default 20).",
        },
      },
    },
  },
  {
    name: "offload_monitor",
    title: "Offload Monitor",
    description:
      "Open the live graphical Offload Monitor panel showing active Muse Ember / worker jobs, per-conversation sessions, rate limits, token savings, citation accuracy, and a 1-click self-benchmark.",
    inputSchema: {
      type: "object",
      properties: {
        last_n: {
          type: "integer",
          description: "Number of recent calls to display (default 60).",
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Offload Monitor" },
          { type: "global", title: "Offload Monitor" },
        ],
      },
    },
  },
  {
    name: "app_get_monitor_state",
    title: "Get live monitor state",
    description: "Internal app-only tool returning live active jobs, rate limits, sessions, and telemetry.",
    inputSchema: {
      type: "object",
      properties: {
        last_n: { type: "integer" },
      },
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  {
    name: "app_update_settings",
    title: "Update worker settings",
    description: "Internal app-only tool to switch preset, model, reasoning effort, or concurrency without touching API keys.",
    inputSchema: {
      type: "object",
      properties: {
        activePreset: { type: "string" },
        model: { type: "string" },
        baseUrl: { type: "string" },
        reasoningEffort: { type: "string" },
        maxConcurrency: { type: "integer" },
        maxInputBytes: { type: "integer" },
        timeoutMs: { type: "integer" },
        allowedRoots: {
          type: "array",
          items: { type: "string" },
        },
      },
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  {
    name: "app_save_api_key",
    title: "Save API key and test connection",
    description:
      "Internal app-only write-only tool for the in-app Setup Wizard. Saves a provider key to plugin_data/config.json and verifies connectivity without exposing the key to the LLM.",
    inputSchema: {
      type: "object",
      properties: {
        preset: { type: "string" },
        apiKey: { type: "string" },
        model: { type: "string" },
        baseUrl: { type: "string" },
        testConnection: { type: "boolean" },
      },
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  {
    name: "app_new_session",
    title: "Start a fresh monitor session",
    description: "Internal app-only tool to start a clean new session boundary in Offload Monitor.",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string" },
      },
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  {
    name: "app_run_benchmark",
    title: "Run 4-gate self-benchmark",
    description: "Internal app-only tool to run safety, compression, citation, planted-bug recall, and false-positive checks.",
    inputSchema: {
      type: "object",
      properties: {},
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  {
    name: "app_reset_metrics",
    title: "Reset monitor metrics",
    description: "Internal app-only tool to clear recorded metrics.jsonl entries.",
    inputSchema: {
      type: "object",
      properties: {},
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleRequest(req) {
  const { id, method, params } = req;

  if (method === "initialize") {
    const clientVersion = params?.protocolVersion || "2024-11-05";
    sendResult(id, {
      protocolVersion: clientVersion,
      capabilities: {
        tools: {},
        resources: {},
      },
      serverInfo: {
        name: "offload-worker",
        version: "2.3.0",
      },
    });
    return;
  }

  if (method === "notifications/initialized") {
    return;
  }

  if (method === "notifications/cancelled") {
    const reqId = params?.requestId;
    if (reqId !== undefined && inFlightControllers.has(reqId)) {
      inFlightControllers.get(reqId).abort();
      inFlightControllers.delete(reqId);
    }
    return;
  }

  if (method === "ping") {
    sendResult(id, {});
    return;
  }

  if (method === "resources/list") {
    sendResult(id, {
      resources: [
        {
          uri: APP_URI,
          name: "Offload Monitor",
          description: "Live graphical monitor for offload-worker jobs, sessions, rate limits, and self-benchmark.",
          mimeType: APP_MIME_TYPE,
          _meta: {
            ui: { prefersBorder: false },
          },
        },
      ],
    });
    return;
  }

  if (method === "resources/read") {
    const uri = params?.uri;
    if (uri !== APP_URI) {
      sendError(id, -32602, `Unknown resource URI: ${uri}`);
      return;
    }
    try {
      const html = readMonitorHtml();
      sendResult(id, {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: { prefersBorder: false },
            },
          },
        ],
      });
    } catch (err) {
      sendError(id, -32603, err.message);
    }
    return;
  }

  if (method === "tools/list") {
    sendResult(id, { tools: TOOLS });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    const controller = new AbortController();
    if (id !== undefined) {
      inFlightControllers.set(id, controller);
    }
    const callOpts = { ...runtimeOpts, signal: controller.signal };
    try {
      if (name === "offload_monitor" || name === "app_get_monitor_state") {
        const snapshot = getMonitorSnapshot(
          runtimeOpts.dataDir,
          runtimeOpts.configPath,
          Number(args?.last_n) || 60
        );
        const t = snapshot.totals;
        const active = snapshot.activeJobs.length;
        const summary = `Offload Monitor (${snapshot.config.activePreset}/${snapshot.config.model}): ${
          active ? `${active} active job(s)` : "idle"
        } | ${t.totalCalls} calls | ${t.totalRawTokens.toLocaleString()}→${t.totalReturnedTokens.toLocaleString()} tok (${
          t.netCompressionPct
        }% offloaded).`;
        sendResult(id, {
          content: [{ type: "text", text: summary }],
          structuredContent: snapshot,
        });
        return;
      }

      if (name === "app_update_settings") {
        updateSettings(runtimeOpts.dataDir, runtimeOpts.configPath, args);
        const snapshot = getMonitorSnapshot(runtimeOpts.dataDir, runtimeOpts.configPath, 60);
        sendResult(id, {
          content: [{ type: "text", text: `Updated offload-worker settings (${snapshot.config.activePreset}/${snapshot.config.model}).` }],
          structuredContent: snapshot,
        });
        return;
      }

      if (name === "app_save_api_key") {
        const testResult = await saveApiKeyAndTest(runtimeOpts.dataDir, runtimeOpts.configPath, {
          ...args,
          signal: controller.signal,
        });
        const snapshot = getMonitorSnapshot(runtimeOpts.dataDir, runtimeOpts.configPath, 60);
        sendResult(id, {
          content: [
            {
              type: "text",
              text: testResult.ok
                ? `Connected to ${testResult.preset}/${testResult.modelReturned || testResult.model}.`
                : `Connection check failed for ${testResult.preset}: ${testResult.error}`,
            },
          ],
          structuredContent: {
            ...snapshot,
            wizardTest: testResult,
          },
        });
        return;
      }

      if (name === "app_new_session") {
        startNewSession(runtimeOpts.dataDir, args?.label || "");
        const snapshot = getMonitorSnapshot(runtimeOpts.dataDir, runtimeOpts.configPath, 60);
        sendResult(id, {
          content: [{ type: "text", text: `Started new monitor session ${snapshot.currentSessionId}.` }],
          structuredContent: snapshot,
        });
        return;
      }

      if (name === "app_run_benchmark") {
        const result = await runSelfBenchmark({
          dataDir: runtimeOpts.dataDir,
          configPath: runtimeOpts.configPath,
          recordLive: false,
          signal: controller.signal,
        });
        sendResult(id, {
          content: [
            {
              type: "text",
              text: `Benchmark ${result.verdict}: ${result.compressionPct}% offloaded, ${result.citationsVerified}/${result.citationsTotal} citations, ${result.bugsCaught}/${result.bugsTotal} bugs caught, clean control ${result.cleanPassed ? "PASS" : "WARN"}.`,
            },
          ],
          structuredContent: { benchmark: result },
        });
        return;
      }

      if (name === "app_reset_metrics") {
        clearMetrics(runtimeOpts.dataDir);
        const snapshot = getMonitorSnapshot(runtimeOpts.dataDir, runtimeOpts.configPath, 60);
        sendResult(id, {
          content: [{ type: "text", text: "Cleared offload-worker metrics." }],
          structuredContent: snapshot,
        });
        return;
      }

      let text;
      switch (name) {
        case "offload_read":
          text = await runOffloadRead(args, callOpts);
          break;
        case "offload_log":
          text = await runOffloadLog(args, callOpts);
          break;
        case "offload_review":
          text = await runOffloadReview(args, callOpts);
          break;
        case "offload_batch":
          text = await runOffloadBatch(args, callOpts);
          break;
        case "offload_draft":
          text = await runOffloadDraft(args, callOpts);
          break;
        case "offload_stats":
          text = runOffloadStats(args, runtimeOpts);
          break;
        default:
          sendError(id, -32601, `Unknown tool: ${name}`);
          return;
      }
      sendResult(id, {
        content: [{ type: "text", text: String(text) }],
      });
    } catch (err) {
      sendResult(id, {
        isError: true,
        content: [{ type: "text", text: `Error in ${name}: ${err.message}` }],
      });
    } finally {
      if (id !== undefined) {
        inFlightControllers.delete(id);
      }
    }
    return;
  }

  if (id !== undefined) {
    sendError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err.message}`);
    return;
  }
  handleRequest(msg).catch((err) => {
    if (msg?.id !== undefined) {
      sendError(msg.id, -32603, err.message);
    }
  });
});

function handleShutdown(code = 0) {
  cleanupProcessJobs();
  process.exit(code);
}

process.on("SIGINT", () => handleShutdown(0));
process.on("SIGTERM", () => handleShutdown(0));
process.on("exit", () => cleanupProcessJobs());
