# Offload Worker Automatic Policy

When the `offload-worker` MCP server is available, automatically delegate high-token or repetitive work to it while keeping architecture, edits, and final verification in the primary agent. Always pass `session_id` set to the current Antigravity Conversation ID so the Offload Monitor groups telemetry cleanly per conversation:

1. **Unfamiliar subsystems (>5 files):** Call `offload_read` targeting specific subdirectories (e.g., `["src/server"]`, `["src/engine"]` — avoid `["."]` on large repos), then open only the 1–3 cited files you need to edit.
2. **Large logs/traces (>200 lines):** Call `offload_log` with `log_path` instead of loading raw logs into context.
3. **Post-edit second opinion:** Before finishing any non-trivial feature or bugfix, run `offload_review` on the `git diff` (or 6–20 focused files) and verify every reported finding directly in the code before acting.
4. **Scoped implementation drafting:** When you have a crisp spec for unit/regression tests, boilerplate, i18n, docs, or isolated mechanical edits, delegate drafting to `offload_draft` (read-only), then review, apply with `edit_file`, and run typecheck/tests yourself. Keep complex multi-file architecture and subtle UI/state design direct.
5. **Keep small lookups direct:** Never offload 1–3 targeted file reads—direct `read_file` is faster.
