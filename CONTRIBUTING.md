# Contributing to Offload Worker

Thanks for helping make **Offload Worker** faster, safer, and cleaner for Antigravity users!

## Design Principles

1. **Zero runtime dependencies:** `scripts/server.mjs` and `scripts/core.mjs` must run on plain Node.js 18+ without `npm install`. Only the optional UI bundler (`build/build-ui.mjs`) uses `devDependencies`, and its output is pre-bundled into `dist/monitor.html`.
2. **Architect + Worker separation:** Never sacrifice primary-agent code quality. The worker is read-only/draft-only; Antigravity always verifies citations, inspects exact edit targets, applies edits, and runs tests.
3. **Secret-first safety:** Never commit keys, never echo secrets in MCP tool responses, keep secret-file blocking and outbound content redaction strict, and store user config exclusively in `${PLUGIN_DATA}/config.json`.
4. **Stay light:** Prefer crisp, scannable UI and minimal configuration over feature bloat.

## Repository Layout

```text
offload-worker/
├── plugin.json              # Antigravity plugin manifest
├── mcp_config.json          # Stdio MCP server entrypoint
├── rules/AGENTS.md          # Automatic delegation policy
├── skills/offload-worker/   # Detailed routing skill
├── scripts/
│   ├── core.mjs             # Provider client, file collector, redactor, telemetry, benchmark
│   ├── server.mjs           # Zero-dep stdio JSON-RPC 2.0 MCP server + App UI bridge
│   ├── setup-wizard.mjs     # CLI setup wizard (alternative to In-App Wizard)
│   ├── benchmark.mjs        # Reproducible 4-gate self-benchmark
│   └── smoke-test.mjs       # Offline unit & MCP protocol test suite
├── src/ui/                  # Offload Monitor side-pane UI source (HTML/CSS/ESM)
├── build/build-ui.mjs       # esbuild bundler -> dist/monitor.html
├── dist/monitor.html        # Pre-bundled single-file MCP App UI
└── benchmarks/              # Controlled planted-bug & clean-control fixtures
```

## Development Workflow

### 1. Run the Offline Test Suite (No API Key or `npm install` Needed)

```bash
npm test
```

### 2. Edit & Rebuild the Offload Monitor UI

```bash
npm install
npm run build:ui
```

> Changes to `dist/monitor.html` take effect as soon as you close and reopen the **Offload Monitor** pane in Antigravity. Changes to `scripts/core.mjs` or `scripts/server.mjs` take effect after toggling the plugin **Off → On** in Antigravity Customizations.

### 3. Run the Live 4-Gate Self-Benchmark (Optional, Requires API Key or Ollama)

```bash
npm run benchmark
```

## Pull Request Checklist

- [ ] `npm test` passes cleanly on Node 20+ (and Windows paths are handled via `node:path`).
- [ ] If `src/ui/*` changed, `npm run build:ui` was run and `dist/monitor.html` is updated.
- [ ] No runtime secrets, `config.json`, or `metrics.jsonl` files are staged.
- [ ] Security-sensitive changes (file collection, redaction, `git diff`, URL validation) include an offline test case in `scripts/smoke-test.mjs`.
