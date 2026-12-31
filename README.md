<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/zenshi-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/zenshi-banner-light.svg">
  <img alt="Zenshi" src="./docs/assets/zenshi-banner-light.svg" width="100%">
</picture>

<br/>

**English** · [简体中文](./README.zh-CN.md)

<p>
  Local-first AI coding workbench, multi-protocol model router, and multi-agent swarm studio.<br/>
  Native desktop app for <strong>Windows, macOS, and Linux</strong> plus a 6-mode CLI &amp; TypeScript SDK — powered by an ultra-lean &lt;1K-token kernel and a bundled <strong>Rust 2024</strong> OS sandbox &amp; search engine.
</p>

<p>
  <a href="https://github.com/koko2376/zenshi/releases/latest"><strong>Download Zenshi Desktop</strong></a>
  ·
  <a href="#screenshots">Screenshots</a>
  ·
  <a href="#quick-start">Quick Start</a>
  ·
  <a href="https://github.com/koko2376/zenshi-plugins">Plugins Registry</a>
</p>

<p>
  <a href="https://github.com/koko2376/zenshi/releases/latest"><img src="https://img.shields.io/github/v/release/koko2376/zenshi?style=flat-square&color=2563C9" alt="Latest Release"/></a>
  <a href="https://github.com/koko2376/zenshi/stargazers"><img src="https://img.shields.io/github/stars/koko2376/zenshi?style=flat-square&color=111215" alt="GitHub Stars"/></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2563C9?style=flat-square" alt="License"/></a>
  <a href="./crates/zenshi-native/Cargo.toml"><img src="https://img.shields.io/badge/Rust-2024_Edition-3F424B?style=flat-square" alt="Rust 2024"/></a>
  <a href="./packages/desktop/src/renderer/lib/locales-30.ts"><img src="https://img.shields.io/badge/Locales-30-3F424B?style=flat-square" alt="30 Locales"/></a>
</p>

<img src="./docs/assets/shot-hero-workbench.png" alt="Zenshi Desktop Workbench — Daylight canvas with glyph wave field, horizon aura, and multi-model smart router" width="960"/>

</div>

**Download:** Prebuilt installers for **Windows** (`.exe` installer & portable), **macOS** (Apple Silicon `.dmg` / `.zip`), and **Linux** (`.AppImage` / `.deb`) — all shipping with the precompiled Rust `zenshi-native` binary and built-in auto-updates — are published on [GitHub Releases](https://github.com/koko2376/zenshi/releases/latest). You don't need to build anything to get started.

---

## Screenshots

Captured directly from the **v0.1.6** desktop build (demo workspace, zero personal data).

| Model Console & Persistent Reasoning | Multi-Agent Swarm Topology |
| --- | --- |
| [![Compact model console with effort slider and persistent reasoning](./docs/assets/shot-model-picker-sakura.png)](./docs/assets/shot-model-picker-sakura.png) | [![Dark mode workbench with Swarm topology graph](./docs/assets/shot-swarm-board.png)](./docs/assets/shot-swarm-board.png) |
| Compact model picker, dual-model `Orchestrator`, damped effort slider, and protocol-adaptive persistent reasoning (`∞`). | Multi-agent Swarm coordinator, live worker topology graph, shared board, and git worktree isolation. |

<details>
<summary>More views: Smart Routing 5+1 &amp; Pipeline, Plugins Marketplace</summary>

<br/>

| Smart Routing & Failover Pipeline | Plugins Marketplace |
| --- | --- |
| [![Smart routing 5+1 strategies and live topology](./docs/assets/shot-route-graph.png)](./docs/assets/shot-route-graph.png) | [![Plugins marketplace with verified badges and rankings](./docs/assets/shot-plugins-market.png)](./docs/assets/shot-plugins-market.png) |
| 5 core routing strategies (`smart`, `orchestrator`, `sequential`, `round-robin`, `weighted`) + expandable catalog, live topology, floating chat HUD, and endpoint pipeline ordering. | Official & community plugin catalog with Trending / Most Liked / Most Used sorting, Verified filters, local folder loading, and Git URL install. |

</details>

---

## Engineered to Stay Light

| Metric | Measured Value |
| --- | --- |
| Base system prompt budget | **&lt; 1,000 tokens** (CI-enforced via `check:budget`, byte-stable KV cache prefix) |
| CLI cold-start overhead | **~0 ms** above bare Node.js (`~215 ms` total `--version`, `~10 ms` SDK init) |
| Idle desktop memory (all 4 Electron processes) | **~237 MB** total working set (30 locales lazy-loaded on demand) |
| Desktop installer / hot-sidecar delta | **~94 MB** Win x64 setup · **~210 KB** `.tar.gz` hot-sidecar runtime delta |
| 4K / multi-GPU rendering | Offscreen glyph backdrop cache + WebGL2 hardware D3D11 + dynamic resolution scaling (DRS) |

---

## Core Capabilities

| Area | What Zenshi provides |
| --- | --- |
| **4-Primitive Agent Kernel** | Strictly 4 core primitives (`read`, `write`, `edit`, `bash`) in `@zenshi/core` with deterministic tool output budgeting, steering / follow-up queues, proactive persistent memory (`USER.md` / `MEMORY.md`), and pluggable `ToolGuard` policies. |
| **4-Dialect Smart Router** | Unified streaming IR with bidirectional translation across `openai-chat`, `openai-responses`, `anthropic-messages`, and `gemini`. Multi-key provider pools, automatic 429/5xx failover with per-key cooldowns, floating route HUD, and stream-safe secret masking. |
| **Confirmation-Preview Revert** | One-click **Undo to this point** on any user turn with a workspace file-change preview modal (`Create` / `Delete` / `+N -M` + inline unified diff), optional conversation-only rewind, and automatic prompt + attachment restoration into the composer. |
| **Rust 2024 Native Engine** | Bundled `crates/zenshi-native` provides OS kernel-level write confinement (Win32 Restricted Token / Low-IL, Linux/macOS sandboxing) plus a warm zero-spawn `glob`, `grep`, and symbol-outline worker. |
| **Swarm & Subagents** | Parallel isolated subagents, per-worker model & effort routing, shared Swarm message board, visual Bezier topology graph, and git worktree isolation. |
| **Privacy & Streamer Mode** | Selective live privacy redaction (API keys, emails, IPs, credentials) plus lightweight hover-to-reveal visual mosaic blur for local paths, filenames, and usernames. All runtime state lives strictly outside the repo in OS app data (`%APPDATA%\Zenshi\zenshi-state\`). |
| **Frozen Plugin ABI & Skills** | Versioned `apiVersion: "1.0"` plugin SDK, zero-upload local `.zenshi/extensions/*.ts` hot `/reload`, verified `.lpkg` marketplace distribution, 16 progressive-disclosure skills, and lifecycle hooks. |
| **Built-in Workbench Tools** | Sandboxed preview browser, multi-tab code editor, persistent PTY terminals, cron automations, PCM WAV voice dictation, 30 locales, Light / Sakura / Dark themes, and system-proxy-aware streaming auto-updates. |

---

## Quick Start

### 1. Desktop App (Recommended)

Download the latest installer for Windows, macOS, or Linux from [GitHub Releases](https://github.com/koko2376/zenshi/releases/latest), configure any model endpoint (OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Ollama, or custom OpenAI-compatible API), and start working immediately.

### 2. Build from Source

Requirements: **Node.js `>= 22.0`**, **pnpm `>= 9.0`** (optional: **Rust `1.85+`** if rebuilding `crates/zenshi-native`).

```bash
pnpm install
pnpm build

# Launch desktop workbench in dev mode
pnpm --filter @zenshi/desktop dev

# Build production Electron bundle
pnpm --filter @zenshi/desktop build:electron
```

On Windows PowerShell 5.1, use `pnpm.cmd` instead of `pnpm`.

### 3. CLI (6 Runtime Modes)

| Mode | Command / Entry | Purpose |
| --- | --- | --- |
| **Interactive TUI** | `node packages/cli/dist/bin.js` | Terminal workbench with interactive turn loop |
| **Headless Print** | `node packages/cli/dist/bin.js -p "Inspect src/index.ts"` | Single-shot output for scripts and CI |
| **NDJSON Stream** | `node packages/cli/dist/bin.js --mode json -p "Summarize repo"` | Structured newline-delimited JSON events |
| **JSON-RPC 2.0** | `node packages/cli/dist/bin.js --mode rpc` | Bidirectional stdio sidecar server |
| **ACP Stdio** | `node packages/cli/dist/bin.js --mode acp` | Standard Agent Client Protocol adapter |
| **Embedded SDK** | `import { createAgentSession } from "@zenshi/cli"` | In-process TypeScript embedding |

---

## Repository Layout

| Path | What it is |
| --- | --- |
| `packages/ai/` | Streaming IR, 4-dialect protocol translators, multi-key smart router, failover, and `SecretMasker` |
| `packages/session/` | Crash-safe append-only JSONL session tree, branching (`forkAt`), and tool-safe compaction |
| `packages/core/` | 4-primitive `<1K`-token kernel, prefix-stable prompt builder, and steering/follow-up queues |
| `packages/cli/` | 6-mode CLI, JSON-RPC / ACP servers, filesystem checkpoint time-machine, and embedded SDK |
| `packages/desktop/` | Electron + React 19 + Tailwind v4 workbench, Swarm board, route graph, browser, editor, and updater |
| `packages/plugin-sdk/` | Frozen `apiVersion: "1.0"` public plugin ABI and test harness |
| `packages/plugin-host/` | Micro-seam plugin loader, compatibility checks, Ed25519/SHA-256 verification, and quarantine |
| `packages/skills/` | Progressive-disclosure skill loader, rule token budgeting, and lifecycle hooks |
| `bundles/` | Modular capabilities: `mcp-client`, `sandbox`, `scheduler`, `search`, `swarm`, `ui-slop-linter`, `ui-playwright-audit` |
| `crates/zenshi-native/` | Rust 2024 OS kernel sandbox and warm zero-spawn search/symbol worker |
| `skills/` & `profiles/` | 16 built-in progressive-disclosure skills and layered runtime profiles |
| `docs/` | Architecture, plugin development, skills, routing, audit, and release guides |

---

## Verification & Quality Gates

```bash
pnpm check:all       # Brand hygiene + <1K token budget + strict workspace tsc + full Vitest suites
pnpm check:licenses  # Apache-2.0 dependency license compliance check
```

---

## Documentation

- [Architecture & Package Boundaries](./docs/ARCHITECTURE.md)
- [Plugin Development & Compatibility Guide](./docs/PLUGIN-DEVELOPMENT.md)
- [Skills, Progressive Disclosure & Hooks Guide](./docs/SKILLS-GUIDE.md)
- [Smart Routing & Multi-Dialect Failover](./docs/SMART-ROUTING.md)
- [Enterprise Release & Hot-Sidecar QA Workflow](./docs/RELEASE-AND-QA-WORKFLOW.md)
- [Contributing Guidelines](./CONTRIBUTING.md) · [Third-Party Notices](./THIRD-PARTY-NOTICES.md)

---

## License

Licensed under the [Apache License, Version 2.0](./LICENSE).

Copyright 2026 `koko <kokozenshii0308@gmail.com>`.
