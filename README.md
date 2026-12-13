<div align="center">
  <img src="./assets/logo.svg" alt="Offload Worker Logo" width="76" height="76" />
  <h1>Offload Worker for Antigravity</h1>
  <p><strong>Keep 99% of raw file reads, giant logs, and cross-model reviews out of Antigravity's context window—without sacrificing code quality.</strong></p>

  <p>
    <a href="https://github.com/Kelthius/antigravity-offload-worker/actions/workflows/ci.yml"><img src="https://github.com/Kelthius/antigravity-offload-worker/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="#60-second-quick-start"><img src="https://img.shields.io/badge/Google_Antigravity-Plugin_v2.1-38bdf8?style=flat-square" alt="Antigravity Plugin" /></a>
    <a href="#measured-proof"><img src="https://img.shields.io/badge/Context_Offloaded-99%25-10b981?style=flat-square" alt="99% Context Offloaded" /></a>
    <a href="#60-second-quick-start"><img src="https://img.shields.io/badge/Runtime_Deps-Zero-6366f1?style=flat-square" alt="Zero Runtime Dependencies" /></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 18+" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" /></a>
  </p>

  <p>
    <a href="#60-second-quick-start">Quick Start</a> ·
    <a href="#how-it-works">How It Works</a> ·
    <a href="#live-offload-monitor">Screenshots</a> ·
    <a href="#measured-proof">Benchmarks</a> ·
    <a href="#tools-included">Tools</a> ·
    <a href="#security--privacy">Security</a> ·
    <a href="#faq">FAQ</a>
  </p>
</div>

---

## Live Offload Monitor

A zero-token **native Antigravity side-pane UI** built right into the plugin—track live worker activity, per-conversation savings, **Without vs. With Offloader** cost comparison, verified citation ratios, and rolling rate limits in real time.

<table>
  <tr>
    <td align="center" width="34%">
      <img src="./assets/monitor-overview.png" alt="Offload Monitor — Savings, 3-Tier Cost Comparison, and Call Activity" /><br />
      <sub><strong>Hero Savings & 3-Tier Cost Comparison</strong><br />Per-session tokens saved, citation accuracy & activity</sub>
    </td>
    <td align="center" width="33%">
      <img src="./assets/monitor-working.png" alt="Offload Monitor — Live Worker Active Banner" /><br />
      <sub><strong>Live Pulsing Worker Status</strong><br />Real-time active job, file count, tokens & ticking timer</sub>
    </td>
    <td align="center" width="33%">
      <img src="./assets/setup-wizard.png" alt="Offload Monitor — 3-Step In-App Setup Wizard" /><br />
      <sub><strong>3-Step In-App Setup Wizard</strong><br />Pick Meta, OpenRouter, or Ollama—no terminal needed</sub>
    </td>
  </tr>
</table>

---

## How It Works

**Architect + Worker Split:** Your primary Antigravity model (Gemini / Claude) stays sharp and keeps 100% ownership of architecture, reading exact target lines before editing, applying patches, and running tests. A fast, cheap/free external worker (**Meta Muse Ember 1.1**, **OpenRouter**, or **local Ollama**) absorbs raw multi-file sweeps, 2,000-line test logs, adversarial `git diff` second opinions, and tightly-specced boilerplate/test drafts.

```mermaid
flowchart LR
    A["Antigravity Primary Model<br/>(Architect: Edits, Tests, Decisions)"] -->|"Tool call + session_id"| B["Local MCP Server (Zero Deps)<br/>Source-First Collector + Secret Redactor"]
    B -->|"Redacted files / logs (~600K tok)"| C["Worker Model<br/>(Muse Ember 1.1 / OpenRouter / Ollama)"]
    C -->|"Dense digest + file:line pointers"| D["Local Citation Verifier<br/>(Checks every file:line on disk)"]
    D -->|"Verified digest (~5.8K tok · 99% offloaded)"| A
    B -.->|"Live metrics.jsonl + active.json"| E["Offload Monitor Side Pane<br/>(0 LLM tokens · Settings & Self-Test)"]
```

### Why It Saves Quota Without Lowering Quality
1. **Source-first collection:** Automatically skips lockfiles, `node_modules`, and dotfolders, ranking production code ahead of test fixtures.
2. **Every `file:line` citation is checked locally on disk** before returning to Antigravity—hallucinated pointers are flagged automatically.
3. **Antigravity still opens the exact 1–3 files it edits** and runs your real typecheck/test suite itself.
4. **Adaptive reasoning effort (`auto`):** Runs `"low"` effort for fast 4–6s reads/logs/batches and `"medium"` effort for deep adversarial bug reviews and drafts.

---

## Measured Proof

Verified live against **Meta `muse-ember-1.1`** (`reasoning_effort: "auto"`):

| Gate / Metric | Measured Result |
| :--- | :--- |
| **Context Kept Out of Antigravity** | **588.7K → 5.5K tokens (99.1% offloaded)** on a real TS/React/Workers repo |
| **Self-Benchmark Compression** | **44.3K → 655 tokens (98.5% offloaded)** across plugin source |
| **Verified `file:line` Citations** | **20 / 20 (100.0%)** in self-test · **117 / 119 (98.3%)** on real codebase |
| **Planted-Bug Recall** | **3 / 3 bugs caught** (race condition, auth bypass, off-by-one) |
| **Clean Control (False-Alarm Test)** | **PASS — 0 HIGH/MEDIUM false alarms** |
| **Secret Redaction Gate** | **PASS — 7 / 7 dummy secrets stripped** before outbound request |
| **Average Latency** | **4.76s** (`effort: auto`) |
| **Runtime Dependencies** | **Zero** (pure Node.js 18+/24; pre-bundled `dist/monitor.html`) |

### Without vs. With Offloader (Example 606K-Token Session)

Conservative **1× uncached input** baseline (in real multi-turn chats, primary models re-read conversation context across turns, so actual savings are even higher):

| Primary Model Tier | Without Offloader | With Offloader (Free Promo) | With Offloader (Post-Promo `$0.07/M`) | Net Saved |
| :--- | :---: | :---: | :---: | :---: |
| **Flash / Hydrogen (`$1.50/M`)** | `$0.909` | `$0.0087` | `$0.053` | **99% / 94%** |
| **Pro / Sonnet (`$2.00/M`)** | `$1.212` | `$0.0116` | `$0.056` | **99% / 95%** |
| **Flagship / Opus (`$4.00/M`)** | `$2.425` | `$0.0232` | `$0.068` | **99% / 97%** |

<details>
<summary><strong>Click to view real <code>node scripts/benchmark.mjs</code> output (Verdict: TRUSTED)</strong></summary>

```text
=== Offload Worker Self-Benchmark ===
Provider: meta | Model: muse-ember-1.1 | Effort: auto

[Gate 1] Safety & Secret Redaction ............ PASS (blocked .env/.pem + redacted 7 inline secrets)
[Gate 2] Compression & Verified Citations ..... PASS (44,285 -> 655 tok, 98.5% offloaded | 20/20 citations = 100.0%)
[Gate 3] Planted-Bug Recall ................... PASS (3/3 planted bugs caught in 5.1s)
[Gate 4] Clean Control (False-Alarm Check) .... PASS (0 HIGH/MEDIUM findings in 4.3s)

Avg Latency: 4.76s | Verdict: TRUSTED
```

Run it yourself on your own codebase at any time:
```bash
node scripts/benchmark.mjs                     # 15s 4-gate self-test
node scripts/benchmark.mjs /path/to/my-repo    # measure compression & citations on your repo
```
</details>

---

## 60-Second Quick Start

Requires **Node.js 18+** (zero `npm install` needed).

### 1. Clone into Antigravity's plugins folder

**Windows (PowerShell):**
```powershell
git clone https://github.com/Kelthius/antigravity-offload-worker "$env:USERPROFILE\.gemini\config\plugins\offload-worker"
```

**macOS / Linux:**
```bash
git clone https://github.com/Kelthius/antigravity-offload-worker ~/.gemini/config/plugins/offload-worker
```

### 2. Run the In-App Setup Wizard

Open **Offload Monitor** from Antigravity's **side pane (`+` menu)** or **left sidebar**. The **3-step In-App Setup Wizard** opens automatically:
1. Pick your provider (**Meta Model API**, **OpenRouter**, or **Local Ollama**).
2. Paste your API key into the write-only masked input (or skip for Ollama) and click **Save & Test Connection**.
3. Optionally click **Run 13s Self-Test** to verify compression, citations, and secret redaction live.

*(Prefer the terminal? Run `setup.cmd` on Windows or `bash setup.sh` on macOS/Linux.)*

### Which Provider Should I Pick?

| Provider | Best For | Limits / Cost | Setup Note |
| :--- | :--- | :--- | :--- |
| **Meta Model API** (`muse-ember-1.1`) | Highest speed & throughput | ~150 RPM / 3M TPM · Free promo, then `$0.07/M` in / `$0.35/M` out | Requires billing configured at `dev.meta.ai/billing` (a virtual card with a low cap works well). |
| **OpenRouter** (`meta/muse-ember-1.1:free`) | Fastest zero-card start | ~20 RPM / ~50 req/day on `:free` tier | No card required; supports any OpenRouter model ID. |
| **Local Ollama** (`qwen2.5-coder:14b`, etc.) | 100% offline & private | Unlimited (local hardware) | No API key needed; runs on `http://localhost:11434/v1`. |

> **Your API key never touches this repo:** it is saved externally at `~/.gemini/antigravity/plugin_data/offload-worker/config.json` (`0600` permissions on macOS/Linux) and is write-only—never echoed back to the LLM.

---

## Tools Included

| Tool | Purpose |
| :--- | :--- |
| `offload_read` | Reads 6–50 files/globs locally (source files prioritized first), strips inline secrets, and returns a citation-verified digest. |
| `offload_log` | Distills huge build, test, or Playwright logs (>200 lines; 2MB head+tail cap) into root causes + exact line pointers. |
| `offload_review` | Independent cross-model adversarial review on `git diff` or focused file sets (6–20 files) to catch bugs, races, and security issues. |
| `offload_draft` | Read-only drafting of tightly-specced unit/regression tests, boilerplate, i18n, or docs for Antigravity to inspect, apply, and test. |
| `offload_batch` | Parallel per-file sweeps with configurable concurrency (`1–8`). |
| `offload_stats` | Prints verified local telemetry from `metrics.jsonl`. |
| `offload_monitor` | Opens the live **Offload Monitor** side-pane / sidebar UI. |

### Automatic vs. Manual Mode

- **Automatic (default):** `rules/AGENTS.md` automatically passes the current Antigravity `session_id` and delegates >5-file subsystem reads, >200-line logs, pre-finish `git diff` reviews, and tightly-specced boilerplate/test drafts while keeping 1–3 file reads, edits, and test execution direct.
- **Manual-only:** Delete or rename `rules/AGENTS.md` to call `offload_*` tools only when you explicitly ask.
- **1-Click Pause:** Toggle **Offload Worker** off in Antigravity Customizations to pause both rules and MCP tools instantly.

---

## Security & Privacy

Security is built into every layer—see [SECURITY.md](./SECURITY.md) for the full threat model:

- **Secret-file blocking:** Automatically skips `.env*`, `*.pem`, `*.key`, `id_rsa*`, `~/.ssh/*`, `credentials*`, and symlinks resolving to secret files.
- **Outbound inline-secret redaction:** Strips `LLM_`, `sk-`, `AKIA`, `ghp_`, `xox`, `AIza`, PEM private keys, and quoted `Bearer`/`api_key`/`password`/`secret_key` tokens *before* any payload leaves your machine.
- **Write-only key handling:** `app_save_api_key` is hidden from the model (`visibility: ["app"]`) and never returns keys in any response.
- **HTTPS enforced:** Non-localhost `baseUrl` values must use `https://` (`http://` is permitted only for `localhost`/`127.0.0.1`/`::1`).
- **Hardened `git diff`:** Uses `--no-ext-diff`, strict ref validation, `--end-of-options`, and pathspec exclusions for secret files.
- **Optional `allowedRoots`:** Lock file reads to specific workspace directories in `config.json`.

---

## FAQ

<details>
<summary><strong>Does offloading reduce my primary Antigravity model's code quality?</strong></summary>

No—often it *improves* it. Keeping 100K+ tokens of raw exploration files and noisy logs out of Antigravity's context avoids context rot and leaves headroom for deeper reasoning. Antigravity still reads the exact 1–3 files it edits, verifies every citation, applies all edits, and runs your test suite itself—plus `offload_review` adds an independent second model's eyes on your `git diff`.
</details>

<details>
<summary><strong>Why did RPM drop back to <code>0</code> after a minute?</strong></summary>

That's normal! **RPM** (Requests Per Minute) and **TPM** (Tokens Per Minute) measure a **rolling 60-second window** so you can see live burst headroom against your provider's rate limit. **Today** tracks your cumulative 24-hour request count, and **This Session / All Time** preserve all completed calls.
</details>

<details>
<summary><strong>What happens when Meta's free Muse Ember 1.1 promo ends?</strong></summary>

Even at post-promo pricing (`$0.07/M` input, `$0.002/M` cached input, `$0.35/M` output), offloading a 600K-token session costs roughly **`$0.045`** vs. **`$1.20–$2.40`** on Pro/Flagship models (~95–97% savings). Or switch in two clicks inside **Settings** to **OpenRouter** (`:free` models) or **Local Ollama** (`$0.00` forever).
</details>

<details>
<summary><strong>Can I use another OpenAI-compatible provider or model?</strong></summary>

Yes! Open **Settings** in Offload Monitor (or edit `~/.gemini/antigravity/plugin_data/offload-worker/config.json`) to point to any OpenAI-compatible `/v1/chat/completions` endpoint and model ID.
</details>

<details>
<summary><strong>How do I verify everything works without spending tokens?</strong></summary>

Run the offline unit + MCP stdio protocol suite (requires zero API keys and zero `npm install`):
```bash
npm test
```
</details>

---

## Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for the dev workflow, UI rebuild steps (`npm run build:ui`), and PR checklist.

Licensed under the [MIT License](./LICENSE).
