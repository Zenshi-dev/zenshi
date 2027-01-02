# Zenshi System Architecture

Zenshi separates its fast, minimal coding-agent kernel from protocol translation, extensibility, progressive skills, optional capability bundles, and the desktop shell so each layer evolves independently with strict compile-time and runtime contracts.

---

## High-Level System Topology

```mermaid
flowchart TD
    UserCLI["CLI 6 Modes (TUI / Print / JSON / RPC / ACP / SDK)"] --> CoreKernel
    DesktopUI["Desktop Renderer (React 19 + Tailwind v4 + Zenshi Route Graph)"] --> DesktopMain["Electron Main Process (IPC Bus + Updater + Hot-Sidecar Manager)"]
    DesktopMain --> SidecarRPC["@zenshi/cli JSON-RPC 2.0 Sidecar"]
    SidecarRPC --> CoreKernel

    CoreKernel["@zenshi/core (4 Primitives + <1K Base Prompt + Prefix Cache)"] --> SessionTree["@zenshi/session (Append-Only JSONL Tree + Compaction)"]
    CoreKernel --> SmartRouter["@zenshi/ai (Streaming IR + 4 Translators + 6-Strategy Router)"]
    CoreKernel --> PluginHost["@zenshi/plugin-host (Micro-Seam Kernel + Local/Registry Loader)"]
    CoreKernel --> SkillsEngine["@zenshi/skills (4-Layer Disclosure + Lifecycle Hooks)"]

    PluginHost --> PluginSDK["@zenshi/plugin-sdk (Frozen apiVersion 1.0 ABI)"]
    PluginSDK --> ExtPlugins["Local Extensions & Signed .lpkg Registry Plugins"]
    PluginHost --> Bundles["Optional First-Party Bundles (MCP / Search / Sandbox / Swarm / Scheduler / UI Craft)"]

    SmartRouter --> Gateway["Optional Loopback HTTP Gateway (127.0.0.1)"]
    SmartRouter --> Providers["Upstream Endpoints (OpenAI Chat / Responses / Anthropic / Gemini)"]
    SmartRouter --> Telemetry["RouteTelemetryBus (Live Flight Events)"]
    Telemetry --> DesktopUI
```

---

## Workspace Package Boundaries

### Core Packages (`packages/*`)

| Package | Responsibility | Must NOT Contain |
| --- | --- | --- |
| `@zenshi/ai` | Unified Streaming IR, zero-dep SSE codec, 4-dialect bidirectional translators, 6-strategy `SmartRouter`, `AccountPool` failover, `RouteTelemetryBus`, opt-in `SecretMasker`, loopback `LocalGateway` | Agent loop state, filesystem tools, Electron or UI code |
| `@zenshi/session` | Crash-safe append-only JSONL session storage (`SessionStore`), parent-linked `SessionTree` (`forkAt`), cache-stable `buildSessionContext()`, tool-boundary-safe compaction | Provider HTTP calls, UI state |
| `@zenshi/core` | Strict 4-primitive tool registry (`read`, `write`, `edit`, `bash`), `< 1,000` token `BASE_SYSTEM_PROMPT`, byte-identical `buildStablePromptPrefix()`, `runAgentLoop`, steering/follow-up queues, `ToolGuard` policy composition | Extra non-primitive tools, skill catalog bloat, framework dependencies |
| `@zenshi/plugin-sdk` | Frozen `apiVersion: "1.0"` public types, `definePlugin()`, `defineSeam()`, `createEffectScope()`, `validatePluginManifest()`, `SchemaMigrationRegistry`, `createMockPluginHost()` test kit | Internal workspace runtime dependencies |
| `@zenshi/plugin-host` | `MicroSeamKernel`, `SeamRegistry`, `compat/v1` adapter & capability negotiation, `PluginCircuitBreaker` & `QuarantineManager`, local zero-upload loader with forbidden-import scanner, Ed25519 + SHA-256 `PluginRegistryClient`, safe YAML `zenshi.patch.yml` loader | Hardcoded third-party plugin business logic |
| `@zenshi/skills` | 5-level skill & rule discovery, `SkillLoader` progressive disclosure, combined Layer 0 + Layer 1 token budget enforcer, `HookRunner` lifecycle dispatcher, built-in workflow engines (`/grill-me`, `/plan`, `/learn`) | Unbounded prompt injection |
| `@zenshi/cli` | 5 CLI execution modes (`tui`, `print`, `json`, `rpc`, `acp`), zero-dep arg parser, Zenshi terminal banner, and embedded `createAgentSession()` SDK | Electron main/renderer dependencies |
| `@zenshi/desktop` | Electron main process, typed IPC bus, preload bridge, React 19 workbench renderer, `RouteGraphCanvas` Zenshi flight visualizer, `AppUpdaterService`, `HotSidecarRuntimeManager`, redacted QA diagnostics exporter | Direct unguarded Node exposure to renderer |

### Optional First-Party Bundles (`bundles/*`)

| Bundle | Responsibility | Optionality |
| --- | --- | --- |
| `@zenshi/bundle-mcp-client` | Zero-dep Model Context Protocol client (`Stdio` & `Streamable HTTP`) | Opt-in per profile/config |
| `@zenshi/bundle-sandbox` | Pluggable `ToolGuard` workspace realpath enforcement, command filtering & review approvals | Opt-in policy layer |
| `@zenshi/bundle-scheduler` | 5-field cron parser, one-shot timers & persistent task scheduler | Opt-in automation |
| `@zenshi/bundle-search` | `.gitignore`-aware and binary-safe glob & grep tools | Opt-in search layer |
| `@zenshi/bundle-swarm` | Shared multi-agent coordination board & [workspace backends](WORKSPACE-BACKENDS.md) | Opt-in multi-agent mode |
| `@zenshi/bundle-ui-slop-linter` | Pure Node 20-rule static anti-slop UI linter, W3C DTCG `tokens.json` validator & WCAG 2.2 checker | Design/UI verification gate |
| `@zenshi/bundle-ui-playwright-audit` | 3-viewport (`320`, `768`, `1440`) runtime DOM probes & Blind Two-Pass Critique packager (`playwright` optional peer) | Opt-in runtime UI audit |

---

## Core Architectural Invariants

### 1. Sub-1,000-Token Kernel & KV Cache Stability

`@zenshi/core` keeps the base system prompt plus all 4 tool schemas strictly under 1,000 tokens (verified on every CI run by `scripts/check-token-budget.mjs`). `buildStablePromptPrefix()` emits canonical, byte-identical prefix bytes and SHA hashes across turns so upstream prompt caches hit reliably without jitter from volatile timestamps or dynamically reshuffled tool definitions.

### 2. Append-Only Session Tree & Tool-Boundary-Safe Compaction

`@zenshi/session` persists every turn, model switch, branch label, and compaction summary as an immutable JSONL record referencing its parent entry ID. Branching (`forkAt`) never mutates prior history, and compaction cuts strictly on valid conversation boundaries so a `tool_call` is never orphaned from its matching `tool_result`.

### 3. Frozen Plugin ABI Boundary

Every external plugin communicates strictly through `@zenshi/plugin-sdk`. Before loading any local code plugin or extension, `@zenshi/plugin-host`'s static import scanner (`scanForbiddenImports`) rejects any module attempting to import internal workspace packages (`@zenshi/core`, `@zenshi/ai`, `@zenshi/session`, `@zenshi/cli`, `@zenshi/desktop`, `@zenshi/plugin-host`).

### 4. Declarative Runtime Profiles (`profiles/*.patch.yml`)

Layered presets (`profiles/minimal.patch.yml`, `profiles/coding.patch.yml`, `profiles/desktop.patch.yml`) compose kernel limits, router defaults, and enabled bundles through `@zenshi/plugin-host`'s safe YAML parser (`parseSafeYaml`, which explicitly rejects executable YAML JS tags) with full provenance inspection via `dumpConfig()`.

### 5. Decoupled Desktop Shell & Hot-Sidecar Runtime

### Measured Resource Footprint

| Metric | Measured Value |
| --- | --- |
| Base system prompt budget | `< 1,000` tokens (CI-enforced via `check:budget`, byte-stable KV cache prefix) |
| CLI cold-start overhead | `~0 ms` above bare Node.js (`~215 ms` total `--version`, `~10 ms` SDK init) |
| Idle desktop memory (4 Electron processes) | `~237 MB` total working set (30 locales lazy-loaded on demand) |
| Desktop installer / hot-sidecar delta | `~94 MB` Windows x64 setup, `~210 KB` `.tar.gz` hot-sidecar runtime delta |
| High-DPI / multi-GPU rendering | Offscreen glyph backdrop cache, Windows D3D11 hardware path, and dynamic resolution scaling (DRS) |

`@zenshi/desktop` runs the agent core inside a managed `@zenshi/cli` JSON-RPC 2.0 Sidecar process. This isolates native shell stability from fast-moving agent/router updates and enables atomic ~1–2 MB Hot-Sidecar runtime updates with automatic boot-failure rollback. See [RELEASE-AND-QA-WORKFLOW.md](./RELEASE-AND-QA-WORKFLOW.md).
