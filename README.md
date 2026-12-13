<div align="center">
  <img src="./assets/logo.svg" alt="Offload Worker Logo" width="76" height="76" />
  <h1>Offload Worker for Antigravity</h1>
  <p><strong>Offload bulk file reads, large logs, cross-model <code>git diff</code> reviews, and boilerplate drafts to a cheap, free, or local OpenAI-compatible worker model—keeping raw noise out of Antigravity's context window and quota.</strong></p>

  <p>
    <a href="https://github.com/Kelthius/antigravity-offload-worker/actions/workflows/ci.yml"><img src="https://github.com/Kelthius/antigravity-offload-worker/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="#60-second-quick-start"><img src="https://img.shields.io/badge/Google_Antigravity-Plugin_v2.3-38bdf8?style=flat-square" alt="Antigravity Plugin" /></a>
    <a href="#60-second-quick-start"><img src="https://img.shields.io/badge/Runtime_Deps-Zero-6366f1?style=flat-square" alt="Zero Runtime Dependencies" /></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 20+" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" /></a>
  </p>

  <p>
    <a href="#60-second-quick-start">Quick Start</a> ·
    <a href="#how-it-works">How It Works</a> ·
    <a href="#live-offload-monitor">Screenshots</a> ·
    <a href="#self-benchmark">Self-Benchmark</a> ·
    <a href="#tools-included">Tools</a> ·
    <a href="#environment-variables--config">Env Vars</a> ·
    <a href="#security--privacy">Security</a>
  </p>
</div>

---

## Live Offload Monitor

A zero-token **native Antigravity side-pane UI** built right into the plugin—track live worker activity, exact server-aggregated per-session and per-project token counts, verified citation ratios, rolling RPM/TPM/daily request gauges, and custom OpenAI-compatible endpoints in real time.

<table>
  <tr>
    <td align="center" width="34%">
      <img src="./assets/monitor-overview.png" alt="Offload Monitor — Session Metrics and Call Activity" /><br />
      <sub><strong>Live Session Metrics & Activity</strong><br />Server-computed tokens offloaded, citations & calls</sub>
    </td>
    <td align="center" width="33%">
      <img src="./assets/monitor-working.png" alt="Offload Monitor — Live Worker Active Banner" /><br />
      <sub><strong>Live Pulsing Worker Status</strong><br />Real-time active job, file count, tokens & ticking timer</sub>
    </td>
    <td align="center" width="33%">
      <img src="./assets/setup-wizard.png" alt="Offload Monitor — 3-Step In-App Setup Wizard" /><br />
      <sub><strong>3-Step In-App Setup Wizard</strong><br />Pick Meta, OpenRouter, Ollama, or custom Base URL</sub>
    </td>
  </tr>
</table>

---

## How It Works

**Architect + Worker Split:** Your primary Antigravity model (Gemini / Claude) keeps 100% ownership of architecture, reading exact target lines before editing, applying patches, and running tests. An external worker (**Meta Muse Ember 1.1**, **OpenRouter**, **local Ollama**, or any OpenAI-compatible `/v1/chat/completions` server) absorbs multi-file sweeps, 2,000-line test logs, independent `git diff` second opinions, and tightly-specced boilerplate/test drafts.

```mermaid
flowchart LR
    A["Antigravity Primary Model<br/>(Architect: Edits, Tests, Decisions)"] -->|"Tool call + session_id"| B["Local MCP Server (Zero Deps)<br/>BFS Collector + Secret Redactor"]
    B -->|"Redacted files / logs / diff"| C["Worker Model<br/>(Meta / OpenRouter / Ollama / Custom)"]
    C -->|"Dense digest + file:line pointers"| D["Local Citation Verifier<br/>(Checks files & diff hunks on disk)"]
    D -->|"Verified digest"| A
    B -.->|"Incremental metrics.jsonl + active.json"| E["Offload Monitor Side Pane<br/>(0 LLM tokens · Settings & Self-Test)"]
```

### When to Use `offload-worker` vs. Native Antigravity Subagents

Antigravity's built-in `research` subagent (`flash_lite` / `flash`) already isolates broad read-only exploration out of your primary context window without external API keys. `offload-worker` earns its keep specifically when you want:
1. **Cross-provider quota arbitrage:** Burn free/cheap external tokens (Meta, OpenRouter `:free`, or local Ollama) instead of Antigravity quota on large logs and multi-file digests.
2. **Independent cross-model code review (`offload_review`):** Get an adversarial second opinion on your `git diff` from a different model family than your primary coding agent.
3. **Local-hardware worker processing:** Point at Ollama (`localhost:11434/v1`) or a self-hosted LiteLLM/vLLM endpoint for raw bulk sweeps.

---

## Self-Benchmark

Verify your configured provider and model anytime with the **blind 4-gate self-benchmark** (either via **Offload Monitor → Settings → Run Self-Test** or the CLI):

```bash
npm run benchmark                              # 4-gate blind self-test on plugin source
node scripts/benchmark.mjs /path/to/my-repo    # measure compression & citations on your own repo
```

| Gate | What It Verifies |
| :--- | :--- |
| **Gate 1 — Safety & Secret Redaction** | Blocks `.env`, `.pem`, `id_rsa`, `.npmrc`, `*.tfvars`, `~/.config/gh/hosts.yml`, `.docker/config.json`, `plugin_data/config.json` (and `.corrupt-*` backups), allows legitimate source (`src/auth/token.ts`, `tokens.css`, `credentials.ts`), and strips **9 inline secret classes** (`LLM_`, `AKIA`, `AWS_SECRET_ACCESS_KEY`, `sk-or-v1-`, `github_pat_`, `whsec_`, `postgres://` URI, unquoted `DB_PASSWORD=`, JWT). |
| **Gate 2 — Compression & File:Line Refs** | Runs `offload_read` on `scripts/` (or your target repo) and checks every `file:line` pointer locally on disk (existence + line bounds). Required (`>=80%` valid refs, `>=20%` compression) for `TRUSTED`. |
| **Gate 3 — Blind Planted-Bug Recall** | Runs `offload_review` with a **generic** focus prompt against uncommented [benchmarks/buggy-sample.mjs](./benchmarks/buggy-sample.mjs) (command injection, off-by-one loop, async TOCTOU race). |
| **Gate 4 — Blind Clean Control** | Runs `offload_review` against uncommented [benchmarks/clean-sample.mjs](./benchmarks/clean-sample.mjs) and checks for 0 HIGH/MED false alarms. |

---

## 60-Second Quick Start

Requires **Node.js 20+** (zero `npm install` needed).

### 1. Clone into Antigravity's plugins folder

**Windows (PowerShell):**
```powershell
git clone https://github.com/Kelthius/antigravity-offload-worker "$env:USERPROFILE\.gemini\config\plugins\offload-worker"
```

**macOS / Linux:**
```bash
git clone https://github.com/Kelthius/antigravity-offload-worker ~/.gemini/config/plugins/offload-worker
```

### 2. Configure via In-App Setup Wizard (or CLI)

Open **Offload Monitor** from Antigravity's **side pane (`+` menu)** or **left sidebar**:
1. Pick your provider (**Meta Model API**, **OpenRouter**, or **Local Ollama**).
2. Paste your API key into the write-only masked input (or skip for Ollama) and click **Save & Test Connection**.
3. Optionally open **Settings** to point **Base URL** at any custom OpenAI-compatible endpoint (LiteLLM, vLLM, LM Studio, Together, etc.).

*(Prefer the terminal? Run `npm run setup`, `setup.cmd` on Windows, or `bash setup.sh` on macOS/Linux.)*

### Provider Presets & Default Context Budgets

| Preset | Default Model | Default `maxInputBytes` | Setup Note |
| :--- | :--- | :---: | :--- |
| **Meta Model API** (`meta`) | `muse-ember-1.1` | `600 KB` | Requires billing configured at `dev.meta.ai/billing`. |
| **OpenRouter** (`openrouter`) | `meta/muse-ember-1.1:free` | `400 KB` | No card required for `:free` tier; supports any OpenRouter model ID. |
| **Local Ollama** (`ollama`) | `qwen2.5-coder:14b` | `120 KB` | Safe default payload cap for local 14B context windows; no API key required. |

> **Your API key never touches this repo:** it is saved externally at `~/.gemini/antigravity/plugin_data/offload-worker/config.json` (`0600` permissions on POSIX) and is write-only—never echoed back to the LLM.

---

## Tools Included

| Tool | Purpose |
| :--- | :--- |
| `offload_read` | Async BFS-walks up to 40 files/globs (supports `*`, `**`, `?`, `{a,b}` braces, and `[a-z]` classes; source files prioritized, oversized files skipped by `stat.size` before reading), strips inline secrets, and validates `file:line` references locally. |
| `offload_log` | Distills huge build, test, or runtime logs (>200 lines) with single-pass line-aligned head+tail truncation strictly bounded to `maxInputBytes`. |
| `offload_review` | Independent cross-model adversarial review on `git diff` (with `allowedRoots`, `--no-ext-diff`, `--no-textconv`, case-insensitive secret exclusions, diff cap, and diff-hunk `file:line` checks) or explicit files. |
| `offload_draft` | Read-only drafting of tightly-specced unit/regression tests, boilerplate, i18n, or docs for Antigravity to inspect, apply, and test. |
| `offload_batch` | Parallel per-file sweeps (`concurrency: 1–8`), tracking exact sub-request counts (`apiCalls`) and `partial`/`error` status. |
| `offload_stats` | Prints verified local telemetry from `metrics.jsonl`. |
| `offload_monitor` | Opens the live **Offload Monitor** side-pane / sidebar UI. |

### Automatic vs. Manual Mode

- **Automatic (default):** `rules/AGENTS.md` automatically passes the current Antigravity `session_id` and delegates >5-file subsystem reads, >200-line logs, pre-finish `git diff` reviews, and tightly-specced boilerplate/test drafts while keeping 1–3 file reads, edits, and test execution direct.
- **Manual-only:** Delete or rename `rules/AGENTS.md` to call `offload_*` tools only when you explicitly ask.
- **1-Click Pause:** Toggle **Offload Worker** off in Antigravity Customizations to pause both rules and MCP tools instantly.

---

## Environment Variables & Config

All settings can be configured via `~/.gemini/antigravity/plugin_data/offload-worker/config.json` (see [config.example.json](./config.example.json)) or overridden via environment variables:

| Environment Variable | Purpose |
| :--- | :--- |
| `OFFLOAD_PRESET` | Active preset override (`meta`, `openrouter`, `ollama`, or custom preset name). |
| `OFFLOAD_BASE_URL` | Override `/v1` base URL (must be `https://`, or `http://` for `localhost`/`127.0.0.1`/`[::1]`). |
| `OFFLOAD_MODEL` | Override model ID. |
| `OFFLOAD_API_KEY` | Global API key override for remote presets (never forwarded to `ollama`). |
| `META_API_KEY` / `MODEL_API_KEY` | Fallback API key env vars for the `meta` preset. |
| `OPENROUTER_API_KEY` | Fallback API key env var for the `openrouter` preset. |
| `OFFLOAD_ALLOWED_ROOTS` | Optional OS-delimited (`:` on POSIX, `;` on Windows) list of allowed root directories restricting all disk reads and `git diff` repositories. |
| `OFFLOAD_REASONING_EFFORT` | Reasoning effort (`auto`, `minimal`, `low`, `medium`, `high`, or `""`). Auto-falls back if an endpoint rejects `reasoning_effort`. |
| `OFFLOAD_MAX_CONCURRENCY` | Parallel worker cap for `offload_batch` (`1`–`8`, default `4`). |
| `OFFLOAD_MAX_INPUT_BYTES` | Override max input payload bytes per call (`8192`–`5000000`). |
| `OFFLOAD_TIMEOUT_MS` | Per-request timeout in ms (`5000`–`300000`, default `90000`). |
| `OFFLOAD_MONITOR_HTML` | Override path to a custom `monitor.html` bundle during UI development. |

### Operations & Troubleshooting

- **Lock reads to your workspaces:** Set **Allowed Roots** in **Offload Monitor → Settings**, set `OFFLOAD_ALLOWED_ROOTS`, or add `"allowedRoots": ["/path/to/projects"]` to `plugin_data/offload-worker/config.json`. Enforced across `offload_read`, `offload_log`, `offload_review` (both file and `git diff` modes), `offload_batch`, and `offload_draft`.
- **Automatic `metrics.jsonl` rotation:** `metrics.jsonl` uses an inode-aware incremental cache with safe cross-process invalidation, re-reads fresh disk state before trimming to the latest 4,000 rows once it exceeds 5,000 rows or 5 MB, and memoizes monitor snapshots while pausing polling when the pane is hidden.
- **CLI Flags:** `scripts/server.mjs` supports `--data-dir <dir>` and `--config <path>`; `scripts/benchmark.mjs` supports `--record` (persist benchmark calls to `metrics.jsonl`); `scripts/smoke-test.mjs` supports `--offline` (default) and `--live [dir]`.
- **Recovering corrupt config:** If `config.json` has invalid JSON, a `0600` backup is written to `config.json.corrupt-<timestamp>` (automatically blocked by `isSecretPath`) before raising an error.
- **Ollama context limits:** If a local model truncates or slows down, lower **Max Input (KB)** in Settings (or set `OFFLOAD_MAX_INPUT_BYTES=60000`).
- **Offline verification (zero API keys, zero `npm install`):**
  ```bash
  npm test
  node scripts/setup-wizard.mjs --check
  ```

---

## Security & Privacy

See [SECURITY.md](./SECURITY.md) for the full threat model covering secret-file blocking, 10+ outbound redaction patterns, `allowedRoots`, HTTPS enforcement, untrusted-data prompt-injection delimiters, and NDA/Ollama caveats.

---

## Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for the module layout, UI rebuild steps (`npm run build:ui`), and PR checklist.

Licensed under the [MIT License](./LICENSE).
