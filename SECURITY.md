# Security & Privacy Policy

`offload-worker` sends selected local code snippets, diffs, or logs to whichever OpenAI-compatible endpoint you configure (Meta Model API, OpenRouter, or local Ollama). Multiple defense-in-depth protections run automatically on every call:

## 1. API Keys Stored Outside the Repository
- Configuration and API keys are stored in Antigravity's per-plugin data directory (`~/.gemini/antigravity/plugin_data/offload-worker/config.json`) with `0600` file permissions on POSIX systems—never inside the plugin repository.
- `.gitignore` excludes `config.json`, `offload-worker.config.json`, `.env*`, `*.key`, `*.pem`, `metrics.jsonl`, `active.json`, and `session.json`.
- The Offload Monitor Settings drawer (`app_update_settings`) updates only non-secret settings and never exposes API keys.

## 2. Outbound Inline Secret Redaction (Content Scanner)
- Before **any** HTTP request leaves your machine, `callWorkerChat()` scans all outbound prompt content and automatically replaces recognized secret patterns with `[REDACTED_*]` placeholders:
  - PEM private key blocks (`-----BEGIN ... PRIVATE KEY-----`)
  - Meta API keys (`LLM_...`)
  - OpenAI / Anthropic / OpenRouter keys (`sk-...`)
  - AWS access keys (`AKIA...`, `ASIA...`)
  - GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`)
  - Slack tokens (`xoxb-`, `xoxp-`, etc.)
  - Google API keys (`AIza...`)
  - `Authorization: Bearer ...` headers inside logs/code
- Redaction counts are surfaced in both the tool receipt and the Offload Monitor strip.

## 3. Symlink-Safe Secret-File Blocking & Optional Directory Lock
- Every file path is resolved via `fs.realpathSync()` and blocked if it matches `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `*secret*`, `*credential*`, `*token*`, `*apikey*`, or `config.json`.
- Binary files and NUL-byte buffers are skipped automatically.
- **Optional `allowedRoots`:** You can add `"allowedRoots": ["/path/to/your/projects"]` to `plugin_data/offload-worker/config.json` to restrict all worker disk reads strictly to those directories.

## 4. Hardened `git diff` Execution
- `offload_review` passes `--no-ext-diff`, validates `diff_range` against a strict regex (preventing git flag injection), uses `--end-of-options`, and excludes secret pathspecs (`*.env`, `.env*`, `*.pem`, `*.key`, `*secret*`, `*credential*`, `*config.json`).

## 5. Strict Read-Only & Zero Runtime Dependencies
- None of the offload tools write to your workspace or execute project code. All edits and tests remain under Antigravity's primary agent and your permission policies.
- The MCP server runs on pure Node.js built-ins (zero runtime `node_modules`), and the Offload Monitor UI builds DOM strictly via `textContent` (no `innerHTML`).

## 6. Confidential / NDA Codebases
- For strictly private codebases where no snippet should leave your machine, switch Preset to **`ollama`** in Offload Monitor → Settings for 100% local, zero-outbound-network operation.
