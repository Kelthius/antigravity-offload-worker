# Security & Privacy Policy

`offload-worker` sends selected local code snippets, diffs, or logs to whichever OpenAI-compatible endpoint you configure (Meta Model API, OpenRouter, local Ollama, or a custom endpoint). Multiple defense-in-depth protections run automatically on every call:

## 1. API Keys Stored Outside the Repository
- Configuration and API keys are stored in Antigravity's per-plugin data directory (`~/.gemini/antigravity/plugin_data/offload-worker/config.json`) with `0600` file permissions on POSIX systems—never inside the plugin repository.
- On Windows (where Node's `0600` mode does not set NTFS ACLs), prefer environment variables (`OFFLOAD_API_KEY`, `META_API_KEY`, `OPENROUTER_API_KEY`) for security-sensitive setups.
- `.gitignore` excludes `config.json`, `offload-worker.config.json`, `.env*`, `*.key`, `*.pem`, `metrics.jsonl`, `active.json`, and `session.json`.
- `app_save_api_key` and `app_update_settings` are marked `visibility: ["app"]` (hidden from Antigravity's model) and never echo keys in any response. Note: this visibility boundary is enforced by the MCP host (Antigravity); do not expose this server to untrusted MCP hosts that ignore `_meta.ui.visibility`.

## 2. Outbound Inline Secret Redaction & Error Sanitization
- Before **any** HTTP request leaves your machine, `callWorkerChat()` scans all outbound prompt content via `redactSecrets()` and replaces recognized patterns with `[REDACTED_*]` placeholders:
  - PEM private key blocks (`-----BEGIN ... PRIVATE KEY-----`)
  - Meta API keys (`LLM_...`)
  - OpenAI / Anthropic / OpenRouter keys (`sk-...`), Stripe live/restricted keys (`sk_live_...`, `rk_live_...`), and webhook secrets (`whsec_...`)
  - AWS access keys (`AKIA...`, `ASIA...`) and `AWS_SECRET_ACCESS_KEY` assignments
  - GitHub classic (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`) and fine-grained (`github_pat_...`) tokens
  - Slack tokens (`xoxb-`, `xoxp-`, etc.) and Google API keys (`AIza...`)
  - JWTs (`eyJ...eyJ...`)
  - Database / broker connection URIs with embedded passwords (`postgres://`, `mysql://`, `mongodb+srv://`, `redis://`, `amqp://`)
  - `Authorization: Bearer ...` and `Authorization: Basic ...` headers
  - Quoted **and** unquoted `api_key`, `secret_access_key`, `secret_key`, `client_secret`, `webhook_secret`, `signing_secret`, `jwt_secret`, `access_token`, `auth_token`, `refresh_token`, `bot_token`, `private_key`, `password`, `passwd`, and `db_pass` assignments
- Global `OFFLOAD_API_KEY` is never forwarded to local `ollama` endpoints, and upstream HTTP error bodies are passed through `redactSecrets()` before being surfaced.

## 3. Symlink-Safe Secret-File Blocking & `allowedRoots` Lock
- Every file path is resolved via `realpath` and checked by `isSecretPath()` (which also dynamically blocks the active resolved `configPath`, even with custom `--data-dir` / `--config`):
  - **Always blocked:** `.env*`, `.envrc`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.kdbx`, `*.tfvars`, `*.tfvars.json`, `.htpasswd`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `id_dsa*`, `.npmrc`, `.netrc`, `.pypirc`, `.pgpass`, `.dockercfg`, `.s3cfg`, `kubeconfig*`, `terraform.tfstate*`, `service-account*.json`, `offload-worker*.json*`, `config.json.corrupt-*`, and files inside `~/.ssh/`, `~/.aws/`, `~/.kube/`, `~/.gnupg/`, `~/.azure/`, `~/.config/gcloud/`, `~/.config/gh/hosts.yml`, `~/.docker/config.json`, or `plugin_data/offload-worker/config.json*`.
  - **Config/data keyword blocking:** Files with config/data extensions (`.json`, `.yaml`, `.yml`, `.toml`, `.ini`, `.conf`, `.txt`, `.tfvars`, etc., or no extension) matching `secret`, `credential`, `apikey`, `api_key`, or auth-token patterns are blocked—while legitimate source files like `src/auth/token.ts`, `tokens.css`, or `credentials.ts` are **not** falsely skipped.
- Binary files, NUL-byte buffers, and oversized files (checked via `stat.size` before reading) are skipped automatically.
- **Recommended `allowedRoots`:** Configure **Allowed Roots** in **Offload Monitor → Settings**, set `OFFLOAD_ALLOWED_ROOTS`, or add `"allowedRoots": ["/path/to/your/projects"]` to `plugin_data/offload-worker/config.json` to restrict all disk reads **and** `git diff` repository paths strictly to those directories.

## 4. HTTPS Enforcement, Hardened `git diff`, & Untrusted Data Delimiters
- `isAllowedBaseUrl()` is enforced in `loadConfig()`, `callWorkerChat()`, `updateSettings()`, and `saveApiKeyAndTest()`: non-localhost endpoints must use `https://` (`http://` is permitted only for `localhost`, `127.0.0.1`, and `[::1]`).
- `offload_review` enforces `allowedRoots` on `cwd`, uses async `execFile("git", ...)` with `--no-ext-diff` and `--no-textconv`, strict rev-range validation, `--end-of-options`, case-insensitive recursive `:(exclude,icase)` secret pathspecs, and payload truncation.
- All workspace files, diffs, and logs sent to the worker are wrapped in `<untrusted_workspace_data>` delimiters (with embedded closing tags neutralized) alongside an explicit system prompt guard against indirect prompt injection.

## 5. Strict Read-Only & Zero Runtime Dependencies
- None of the offload tools write to your workspace or execute project code. All edits and tests remain under Antigravity's primary agent and your permission policies.
- The MCP server runs on pure Node.js 20+ built-ins (zero runtime `node_modules`), and the Offload Monitor UI builds DOM strictly via `textContent` (no `innerHTML`).

## 6. Confidential / NDA Codebases (Important Caveat)
- Switching Preset to **`ollama`** keeps all raw bulk file reads and logs off third-party worker APIs (100% local worker processing).
- However, the worker's concise **digest** is still returned to your primary Antigravity agent conversation. If your NDA prohibits *any* derived code summaries from reaching a cloud-hosted primary LLM, do not use cloud-hosted primary agents on that codebase.
