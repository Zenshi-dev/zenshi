<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/zenshi-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/zenshi-banner-light.svg">
  <img alt="Zenshi" src="./docs/assets/zenshi-banner-light.svg" width="100%">
</picture>

<br/>

**English** · [简体中文](./README.zh-CN.md)

[![License](https://img.shields.io/badge/License-Apache_2.0-2563C9?style=flat-square)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.0-111215?style=flat-square)](https://nodejs.org/)
[![Routing](https://img.shields.io/badge/Router-15_Strategies-2563C9?style=flat-square)](./docs/SMART-ROUTING.md)
[![Skills](https://img.shields.io/badge/Skills-16_Built--in-3F424B?style=flat-square)](./docs/SKILLS-GUIDE.md)
[![Locales](https://img.shields.io/badge/Locales-30-3F424B?style=flat-square)](./packages/desktop/src/renderer/lib/locales-30.ts)

</div>

Zenshi is an open-source, local-first coding agent, multi-protocol model router, and modular desktop workbench engineered for low latency, sub-1K prompt overhead, real OS sandboxing, and calm visual craft.

---

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="./docs/assets/shot-onboarding.png" alt="First-run onboarding gate" />
      <p align="center"><sub>Clean local-first onboarding & salted account gate</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/shot-model-picker-sakura.png" alt="Model picker and dual-model Orchestrator" />
      <p align="center"><sub>Model picker with <code>Orchestrator</code> role-pair & accent-linked effort slider</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/assets/shot-route-graph.png" alt="Real-time multi-model route graph" />
      <p align="center"><sub>Live routing topology & dry-run next-hop preview</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/shot-context-popover.png" alt="Context ring and segmented token bar" />
      <p align="center"><sub>Minimal context ring & segmented prefix/message/tool breakdown</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/assets/shot-usage-heatmap-dark.png" alt="Dark Warm 6-tier token heatmap" />
      <p align="center"><sub>6-tier accent-linked token heatmap — Dark Warm</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/shot-usage-heatmap-sakura.png" alt="Sakura Light 6-tier token heatmap" />
      <p align="center"><sub>6-tier accent-linked token heatmap — Sakura Daylight</sub></p>
    </td>
  </tr>
</table>

---

## Architecture Highlights

- **Ultra-Lean 4-Primitive Kernel (`@zenshi/core`)**: Strictly 4 built-in primitives (`read`, `write`, `edit`, `bash`), a CI-enforced sub-1,000-token base prompt budget (`check:budget`), byte-identical prefix construction for KV prompt caching (`buildStablePromptPrefix`), steering & follow-up queues, deterministic tool output budgeting, end-to-end `requestMetadata` propagation (`workspace`, `isSubagent`, `isCompaction`), and pluggable `ToolGuard` policies.
- **4-Dialect, 15-Strategy Smart Router (`@zenshi/ai`)**: Unified streaming IR with bidirectional translators across `openai-chat`, `openai-responses`, `anthropic-messages`, and `gemini`. Multi-account/multi-key pooling with **15 routing strategies** (`smart`, `orchestrator`, `fastest`, `cheapest`, `context-fit`, `drain`, `pace`, `pace-drain`, `free-cheap`, `manual`, `sequential`, `round-robin`, `least-used`, `free-first`, `weighted`), automatic failover with per-key cooldowns and TTFT timeouts, live flight telemetry (`RouteTelemetryBus`), and opt-in stream-safe local secret masking (`SecretMasker`).
- **Branchable Session Tree (`@zenshi/session`)**: Crash-safe, append-only JSONL session log with parent-linked branching (`forkAt`), cache-preserving context reconstruction, and tool-boundary-safe compaction.
- **Native Rust Sandbox & Search Worker (`crates/zenshi-native`)**: Optional OS kernel-level write confinement plus warm zero-spawn glob, grep, and symbol outline execution.
- **Frozen Plugin ABI & Dual-Distribution Ecosystem (`@zenshi/plugin-sdk`, `@zenshi/plugin-host`)**: Frozen `apiVersion: "1.0"` public ABI, static private-import boundary enforcement, zero-upload local plugins and single-file `.zenshi/extensions/*.ts` hot `/reload`, verified registry `.lpkg` distribution with SHA-256 + Ed25519 signatures, and automatic quarantine/rollback.
- **16 Progressive-Disclosure Skills & Lifecycle Hooks (`@zenshi/skills`)**: On-demand skill loading across 4 disclosure layers, 5-level discovery priority, rule token budgeting, and command hooks (`SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop`).
- **Anti-Slop UI Craft Harness (`@zenshi/bundle-ui-slop-linter`, `@zenshi/bundle-ui-playwright-audit`)**: W3C DTCG `tokens.json` validation, WCAG 2.2 contrast checking, 20-rule static anti-slop linting (`13 BLOCK + 7 WARN`, CI-enforced at `0 BLOCK / 0 WARN`), and optional 3-viewport runtime audit tooling.
- **Desktop Workbench (`@zenshi/desktop`)**: Electron + React 19 + Tailwind v4 client featuring 30 locales, dual-mode theme engine (Light, Dark, Crystal, Alabaster, Sakura, Obsidian, Warm), built-in preview browser, multi-tab code editor, real PCM WAV waveform voice dictation, subagents & background tasks inspector, multi-agent swarm board, automations, plugins marketplace, and 6-tier accent-linked usage analytics.

---

## Privacy & Local-First Data Isolation

All runtime user data — conversation histories, local salted accounts, encrypted API keys, routing traces, and usage ledgers — is stored strictly outside the repository in your OS application data directory (e.g. `%APPDATA%\Zenshi\zenshi-state\` on Windows). Zero telemetry leaves your machine unless you explicitly configure a model endpoint.

---

## 5-Minute Quick Start

### Requirements

- Node.js `>= 22.0.0`
- pnpm `>= 9.0.0`

### 1. Install and Build

**POSIX (bash / zsh):**

```bash
pnpm install
pnpm build
```

**Windows PowerShell 5.1:**

```powershell
pnpm.cmd install
pnpm.cmd build
```

### 2. Run the CLI (6 Modes)

| Mode | Command / Entry | Purpose |
| --- | --- | --- |
| **1. Interactive TUI** | `node packages/cli/dist/bin.js` | Terminal workbench with Zenshi banner and interactive turn loop |
| **2. Headless Print** | `node packages/cli/dist/bin.js -p "Inspect src/index.ts"` | Single-shot non-interactive output for scripts and CI |
| **3. NDJSON Stream** | `node packages/cli/dist/bin.js --mode json -p "Summarize repo"` | Structured newline-delimited JSON event stream |
| **4. JSON-RPC 2.0** | `node packages/cli/dist/bin.js --mode rpc` | Bidirectional stdio JSON-RPC 2.0 sidecar server |
| **5. ACP Stdio** | `node packages/cli/dist/bin.js --mode acp` | Standard Agent Client Protocol stdio adapter |
| **6. Embedded SDK** | `import { createAgentSession } from "@zenshi/cli"` | In-process TypeScript agent embedding |

Common flags: `--cwd <path>`, `--model <id>`, `--group <routing-group>`, `--protocol <openai-chat|openai-responses|anthropic-messages|gemini>`, `--base-url <url>`, `--session <file.jsonl>`.

### 3. Launch the Desktop Workbench

```bash
# Development HMR
pnpm --filter @zenshi/desktop dev

# Build production Electron bundle
pnpm --filter @zenshi/desktop build:electron

# Build unpacked local QA directory package
pnpm --filter @zenshi/desktop pack:dir
```

On Windows PowerShell 5.1, replace `pnpm` with `pnpm.cmd`.

---

## Monorepo Layout

```text
├── packages/
│   ├── ai/                  # @zenshi/ai          — Streaming IR, 4-dialect translators, 15-strategy router & masker
│   ├── session/             # @zenshi/session     — Append-only JSONL session tree, branching & compaction
│   ├── core/                # @zenshi/core        — 4-primitive <1K token kernel & prefix-stable prompt builder
│   ├── cli/                 # @zenshi/cli         — 6-mode CLI (TUI, print, JSON, JSON-RPC 2.0, ACP) & SDK
│   ├── plugin-sdk/          # @zenshi/plugin-sdk  — Frozen versioned public ABI (`apiVersion: "1.0"`) & test kit
│   ├── plugin-host/         # @zenshi/plugin-host — Micro-Seam Kernel, local/registry loaders, compat & quarantine
│   ├── skills/              # @zenshi/skills      — Progressive-disclosure skill loader, hooks & workflow engines
│   └── desktop/             # @zenshi/desktop     — Electron workbench, route graph, editor, browser & updater
├── bundles/
│   ├── mcp-client/          # @zenshi/bundle-mcp-client          — Zero-dep MCP Stdio & Streamable HTTP client
│   ├── sandbox/             # @zenshi/bundle-sandbox             — Pluggable ToolGuard & workspace policy engine
│   ├── scheduler/           # @zenshi/bundle-scheduler           — 5-field cron & persistent task scheduler
│   ├── search/              # @zenshi/bundle-search              — Glob & grep search tools with .gitignore filtering
│   ├── swarm/               # @zenshi/bundle-swarm               — Multi-agent shared board & git worktree isolator
│   ├── ui-slop-linter/      # @zenshi/bundle-ui-slop-linter      — 20-rule static UI linter, DTCG & WCAG 2.2 validator
│   └── ui-playwright-audit/ # @zenshi/bundle-ui-playwright-audit — Optional 3-viewport runtime audit & blind critique
├── crates/
│   └── zenshi-native/       # Rust OS sandbox, warm zero-spawn search & symbol outline worker
├── skills/                  # 16 built-in progressive-disclosure skills
├── profiles/                # Declarative layered runtime presets (minimal, coding, desktop)
├── scripts/                 # Brand hygiene, token budget, workspace tsc & Apache-2.0 license gates
└── docs/                    # Architecture, plugin, skills, routing, audit & release documentation
```

---

## Verification & Quality Gates

```bash
# Full workspace gate (brand hygiene + <1K token budget + strict typecheck + all Vitest suites)
pnpm check:all

# Apache-2.0 dependency license compliance check (blocks GPL/AGPL/SSPL/BUSL/CC-BY-NC)
pnpm check:licenses

# Static 20-rule anti-slop UI linter (enforced at 0 BLOCK / 0 WARN)
node bundles/ui-slop-linter/dist/cli.js packages/desktop/src/renderer
```

---

## Documentation

- [Architecture & Package Boundaries](./docs/ARCHITECTURE.md)
- [Plugin Development & Compatibility Guide](./docs/PLUGIN-DEVELOPMENT.md)
- [Skills, Progressive Disclosure & Hooks Guide](./docs/SKILLS-GUIDE.md)
- [Smart Routing & Multi-Dialect Failover](./docs/SMART-ROUTING.md)
- [Enterprise Release & Hot-Sidecar QA Workflow](./docs/RELEASE-AND-QA-WORKFLOW.md)
- [Desktop UI Audit Notes](./docs/ui-audit.md)
- [Contributing Guidelines](./CONTRIBUTING.md)
- [Third-Party License Notices](./THIRD-PARTY-NOTICES.md)

---

## License

Licensed under the [Apache License, Version 2.0](./LICENSE).

Copyright 2026 `koko <kokozenshii0308@gmail.com>`.
