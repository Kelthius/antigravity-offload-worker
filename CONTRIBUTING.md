# Contributing to Offload Worker

Thanks for helping make **Offload Worker** faster, safer, and cleaner for Antigravity users!

## Design Principles

1. **Zero runtime dependencies:** `scripts/server.mjs`, `scripts/core.mjs`, and `scripts/lib/*.mjs` must run on plain Node.js 20+ without `npm install`. Only the optional UI bundler (`build/build-ui.mjs`) uses `devDependencies`, and its output is pre-bundled into `dist/monitor.html`.
2. **Architect + Worker separation:** Never sacrifice primary-agent code quality. The worker is read-only/draft-only; Antigravity always verifies citations, inspects exact edit targets, applies edits, and runs tests.
3. **Secret-first safety:** Never commit keys, never echo secrets in MCP tool responses, keep secret-file blocking and outbound content redaction strict, enforce `isAllowedBaseUrl()` on every request, and store user config exclusively in `${PLUGIN_DATA}/config.json`.
4. **Honest telemetry & benchmarks:** Server-side aggregation is the single source of truth; benchmark fixtures must remain blind (no spoiler comments or giveaway prompts).

## Repository Layout

```text
offload-worker/
├── plugin.json              # Antigravity plugin manifest
├── mcp_config.json          # Stdio MCP server entrypoint
├── rules/AGENTS.md          # Automatic delegation policy
├── skills/offload-worker/   # Detailed routing skill
├── scripts/
│   ├── core.mjs             # Public barrel re-exporting scripts/lib/*.mjs
│   ├── lib/
│   │   ├── config.mjs       # Presets, env vars, config persistence (no network I/O)
│   │   ├── setup.mjs        # Write-only API key save + live connection test
│   │   ├── security.mjs     # Secret-file blocking, redaction, URL, delimiter & root guards
│   │   ├── collector.mjs    # Async/sync BFS collector, brace globs, OOM guard, file/diff ref verifier
│   │   ├── client.mjs       # OpenAI-compatible HTTP client, abort/cancel, retries, effort fallback
│   │   ├── telemetry.mjs    # Inode-aware metrics.jsonl cache, safe rotation, memoized snapshots
│   │   ├── tools.mjs        # Shared tool executor + 5 offload_* runners + stats
│   │   └── benchmark.mjs    # Blind 4-gate self-benchmark + verdict scoring
│   ├── server.mjs           # Zero-dep stdio JSON-RPC 2.0 MCP server + App UI bridge
│   ├── setup-wizard.mjs     # Thin CLI setup wrapper calling saveApiKeyAndTest()
│   ├── benchmark.mjs        # CLI entrypoint for the 4-gate self-benchmark
│   └── smoke-test.mjs       # Offline unit, mock-HTTP E2E, and MCP protocol test suite
├── src/ui/                  # Offload Monitor side-pane UI source (HTML/CSS/ESM)
├── build/build-ui.mjs       # esbuild bundler -> dist/monitor.html
├── dist/monitor.html        # Pre-bundled single-file MCP App UI
└── benchmarks/              # Blind planted-bug & clean-control fixtures
```

## Development Workflow

### 1. Run the Offline Test Suite (No API Key or `npm install` Needed)

```bash
npm test
node scripts/setup-wizard.mjs --check
```

### 2. Edit & Rebuild the Offload Monitor UI

```bash
npm install
npm run build:ui
```

> Changes to `dist/monitor.html` take effect as soon as you close and reopen the **Offload Monitor** pane in Antigravity. Changes to `scripts/` take effect after toggling the plugin **Off → On** in Antigravity Customizations.

### 3. Run the Live 4-Gate Self-Benchmark (Optional, Requires API Key or Ollama)

```bash
npm run benchmark
```

## Pull Request Checklist

- [ ] `npm test` and `node scripts/setup-wizard.mjs --check` pass cleanly on Node 20+.
- [ ] If `src/ui/*` changed, `npm run build:ui` was run and `dist/monitor.html` is committed (enforced by CI via `git diff --exit-code dist/monitor.html`).
- [ ] No runtime secrets, `config.json`, or `metrics.jsonl` files are staged.
- [ ] Security-sensitive changes (file collection, redaction, `git diff`, URL validation, `allowedRoots`) include offline tests in `scripts/smoke-test.mjs`.
