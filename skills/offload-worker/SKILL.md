---
name: offload-worker
description: Offload heavy multi-file codebase reading, huge log diagnosis, cross-model adversarial code reviews, parallel per-file sweeps, and tightly-specced code/test drafting to an external worker model (default Muse Ember 1.1) via the offload-worker MCP server to save Antigravity context and quota without sacrificing edit accuracy.
---

# Offload Worker Routing Guide

Use the `offload-worker` MCP tools to keep high-volume raw files, noisy logs, and mechanical drafting **out** of Antigravity's primary context window while keeping all architecture, final edits, and test verification inside Antigravity.

## When to Offload (High ROI)

1. **Broad codebase discovery (10–50 files or unfamiliar subsystem):**
   Target **specific subdirectories** (e.g., `["src/server"]`, `["src/engine"]`, `["src/client"]`) rather than `["."]` so you don't hit `max_files` on unrelated folders. Call `offload_read` with a specific question, then use its verified `file:line` pointers to open only the 1–3 files you need to edit.
2. **Large logs, test suites, or build traces (>200 lines):**
   Call `offload_log` with `log_path` so raw noise never enters Antigravity's conversation history.
3. **Independent second-opinion code review:**
   Before finishing a non-trivial feature or refactor, call `offload_review` (defaults to `git diff HEAD`, or pass **6–20 focused files** per subsystem call to stay well under MCP timeouts). Always verify reported findings against the real code before acting.
4. **Architect-plans → Worker-drafts (`offload_draft`):**
   Best for **unit/regression tests, boilerplate, i18n, docs, and tightly-specced isolated fixes**. Pass the target/reference files + an exact spec (`output_mode`: `"patch"`, `"tests"`, or `"files"`). Never let the worker guess architecture; review its draft, apply via `edit_file`, and run typecheck/tests yourself.
5. **Repetitive multi-file sweeps (5–25 files):**
   Call `offload_batch` for parallel audits, test-gap detection, docstring drafts, or migration inventories.
6. **Checking proof & ROI:**
   Call `offload_stats` anytime to inspect verified API models, net token compression %, latency, and citation accuracy.

## When NOT to Offload (Keep Direct in Antigravity)

- Reading 1–3 specific files you already know you need to edit (direct `read_file` is faster).
- Complex multi-file architecture, subtle state-machine design, or nuanced UI/visual polish.
- Making direct disk edits or running tests (Antigravity owns all writes and verification).
- Files containing secrets/credentials (automatically blocked by the worker).
