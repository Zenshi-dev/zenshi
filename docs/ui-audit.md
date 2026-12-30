# Zenshi Desktop UI & Product Design Audit

## 1. Taste Baseline

1. **Product Intent**: Software engineers directing local-first coding, terminal, visual browser, and multi-agent workflows inside a precision editorial developer instrument — quiet cool-stone and obsidian surfaces, zero synthetic telemetry, high signal density, and physical motion only where state transitions earn it.
2. **Design-System Revisions (Hypotheses Tested Against Live Screens)**:
   - **Typography Stack** (`packages/desktop/DESIGN.md`, `packages/desktop/tokens.json`, `src/renderer/styles/design-tokens.css` — triggered by Home, Sidebar, and Settings Modal on Windows 11): Replaced unbundled webfonts (`Instrument Sans`, `IBM Plex Sans`) with native variable UI + CJK precision typography (`Segoe UI Variable Display`, `Segoe UI Variable Text`, `Segoe UI`, `PingFang SC`, `HarmonyOS Sans SC`, `Microsoft YaHei UI`) paired with `JetBrains Mono` / `Cascadia Mono`, `400` regular prose weight, and `500` control weight.
   - **Choreographed Motion Budget** (`packages/desktop/DESIGN.md`, `bundles/ui-slop-linter/src/rules.ts` — triggered by Startup Onboarding Gate & Chat Thinking Disclosure): Kept interactive micro/modal transitions strictly `<= 360ms` while authorizing velocity-matched first-run brand unblur-and-rise choreography (`onboardingIntro*`, `onboardingContent*`) and continuous low-contrast status text-mask shimmer (`shimmer-text-*`), both honoring `prefers-reduced-motion` and Calm Mode.
   - **Zero-Fake-Data & 24px Target Floor** (`src/main/workspace-service.ts`, `src/main/index.ts`, `src/renderer/components/sidebar/Sidebar.tsx` — triggered by First-Run Home, Model Popover, and Tablet/Phone Responsive Audit): Stripped pre-seeded unconfigured model endpoints and 0-message placeholder sessions, enforced WCAG 2.2 AA `>= 24x24px` target sizes, and added responsive slide-over drawer/overlay collapse below `960px` / `860px`.
3. **Target Feel**: Calm, zero-clutter local workbench opening with a velocity-matched brand rise into a local `scrypt`-hashed account gate, followed by a single unified inset canvas sheet, real waveform voice dictation, a centered floating Settings modal, and an on-demand Omnibox launcher pane.

## 2. Applied L1 & L2 Changes (Isolated Revertible Commits)

- **L1 Foundation (`6795117`)**: Native Windows 11 Variable + CJK typography, `6.5%` hairline borders, `6px` overlay scrollbars, strict CSP `<meta>` header, zero-fake endpoint & 0-message session migration, and responsive narrow-viewport sidebar drawer collapse.
- **L2-1 (`c5c841e`) — Startup Brand Choreography & Local Account Gate**: Velocity-matched dual-layer sharp+blur brand emblem rising from viewport center to crown a local `crypto.scryptSync` salted account registration and sign-in gate (`src/renderer/components/onboarding/OnboardingGate.tsx`).
- **L2-2 (`3a8a008`) — Centered Floating Settings Modal & Real Model Selector**: Replaced full-page settings dashboard with a focus-trapped, searchable centered modal (`常规 / 外观 / 语音 / 键盘快捷键 / 通知 / 模型 / 用量 / 权限 / 浏览器 / 运行环境`) anchored by the signed-in local user profile, plus a clean real-model composer popover (`src/renderer/components/settings/SettingsView.tsx`, `src/renderer/components/composer/Composer.tsx`).
- **L2-3 (`ad3e87e`) — Unified Inset Sheet & Omnibox Launcher Auxiliary Pane**: Merged Chat and `AuxPane` into one inset `rounded-xl` white sheet divided by a `1px` vertical hairline, defaulting the right pane to a centered Omnibox (`搜索或输入 URL`) and borderless action launcher (`src/renderer/components/aux-pane/AuxPane.tsx`, `src/renderer/App.tsx`).
- **L2-4 (`7753dca`) — Real PCM WAV Waveform Dictation & Shimmer Thinking Turn UX**: Replaced non-functional Web Speech stub with real `getUserMedia` WebAudio 16kHz 16-bit mono WAV recording, live 20-bar waveform + timer bar, Whisper API + offline Windows `System.Speech` transcription (`voice.transcribe`), and `.zenshi-shimmer-text` elapsed-seconds thinking disclosure + compact 1-line tool rows + editorial turn footer (`src/renderer/components/chat/ChatCanvas.tsx`).
- **L3-1 (Approved & Landed) — First-Class Main-Sheet `自动化` & `插件` Routes + Inline AuxPane `插件 ›` Submenu**:
  - Kept `自动化` (`src/renderer/components/sidebar/AutomationsView.tsx`) and `插件` (`src/renderer/components/sidebar/PluginsView.tsx`) as first-class main-sheet routes integrated with top-bar `← / →` sub-route history, hiding the conversation-only AuxPane toggle when outside `chat`.
  - Rebuilt `自动化` with a clean `880px` editorial layout, `[使用提示词创建]` + `[+ 新建]` header actions, conversational setup callout card, 3-step creation wizard modal (`任务 -> 运行位置 -> 时间与详情`), and drill-down run-history detail view.
  - Rebuilt `插件` with a sticky `max-w-4xl` header, `[插件市场 | 已安装]` segmented pill (defaulting to Marketplace curated shelves with 2-column borderless cards), `+ 添加 ▾` customization menu (`上传 Skill / 添加 MCP 服务器 / 关联或创建插件`), unified stacked sections on `已安装` (`插件 / Skill 与规则 / 自定义智能体 / MCP 服务器`), and drill-down plugin detail page.
  - Upgraded the Right AuxPane Launcher's `插件 ›` item (`src/renderer/components/aux-pane/AuxPane.tsx`) to open an inline anchored submenu of enabled UI/MCP extensions that open directly inside the side panel (`aux-plugin-view`) without displacing the active conversation, plus a genuine `⋮ 自定义分区` section-visibility menu.

## 3. Open Rows & Pending L3 Proposals (Start Next Audit Here)

- **[RESOLVED / L3 Proposal 1] Top-Level `自动化` & `插件` Navigation Model & AuxPane `插件 ›` Submenu**: Resolved per user approval — implemented as first-class main-sheet routes with sub-route `← / →` history, 3-step automation wizard, Marketplace shelves + unified Installed sections, and inline AuxPane `插件 ›` submenu.
- **[RESOLVED / L3 Proposal 2] Dedicated `AudioWorkletNode` Module (`public/audio-processor.js`)**: Migrated microphone PCM capture to `ZenshiAudioCaptureProcessor` (`zenshi-audio-capture` worklet) with `stop` tail-buffer flushing and automatic headless fallback, eliminating Chromium `ScriptProcessorNode` deprecation warnings.
- **[RESOLVED] Full Real-Electron Main + Preload + Sidecar Runtime Audit**: Eliminated residual pre-seeded scheduled tasks in `WorkspaceService.loadScheduledTasks()`, added live `session.setReasoningEffort` RPC propagation to `@zenshi/core`, added inline endpoint connectivity & model-discovery probing inside the Add Model form, and hardened stored API key preservation across partial routing edits.

## 4. Intended Design Calls & Rationale

- **Advanced Multi-Model RouteGraph Folded Inside `Settings -> 模型` Disclosure**: Kept intact for power users managing multi-endpoint 429 failover pools, but collapsed by default so first-time and single-model users see a calm, zero-noise provider list.
- **Idle Circular Waveform Button Triggers Live Voice Dictation**: When the composer input is empty, clicking either the inline `Mic` icon or the dark circular waveform CTA starts live microphone recording; once text or attachments are present, the circular CTA transforms into the primary cobalt Send arrow.
- **Unchecked Paths / Environments**: Offline OS speech fallback (`System.Speech.Recognition.SpeechRecognitionEngine`) was verified on Windows 11 (`win32`); macOS (`darwin`) traffic-light inset and Linux PipeWire microphone permission prompts were not exercised on live macOS/Linux hardware in this Windows session.

## 5. Desktop Hardening & Runtime Parity Pass (`38aee56` + current)

- **Router Tier & Metadata Closure**:
  - Normalized desktop tier aliases (`"reasoning" -> "flagship"`, `"standard" -> "balanced"`) in `packages/desktop/src/main/index.ts`, `packages/ai/src/router/strategies.ts`, and `packages/desktop/src/renderer/components/route-graph/RouteGraphCanvas.tsx` (eliminating `NaN` comparator drift in role-based `Orchestrator` and `fastest` sorting).
  - Wired `requestMetadata` end-to-end across `packages/core/src/loop.ts`, `packages/core/src/agent.ts`, and `packages/cli/src/orchestration-tools.ts` so every turn sends `workspace`, every compaction call sends `isCompaction: "true"`, and every subagent call sends `isSubagent: "true"`, `role: "subagent"`, and `parentSessionId` — activating real `SmartRouter` condition rules and `Orchestrator` executor routing.
- **Theme, Effort Slider & Visual Consistency**:
  - Reset `surfacePalette: "default"` when switching dark theme presets in `SettingsView.tsx` so pink Sakura heatmap tokens never leak onto dark blue presets (`Tokyo Night`).
  - Added cohesive `:root.dark[data-palette="sakura"]` surface tokens and updated `hasCuratedSurfacePalette` in `theme-presets.ts` so dark Sakura never gets clobbered by inline preset styles.
  - Linked the 28px starfield reasoning-effort slider fill and glow (`design-tokens.css`) to active palette tokens (`--zenshi-heatmap-accent` / `h1` / `h2`) instead of hardcoded cobalt blue.
  - Cleaned dead CSS rules (`.zenshi-working-dot-halo`, `@keyframes zenshi-working-dot-halo-kf`, `@keyframes zenshi-agent-state-dot`).
- **Route Graph Card Legibility & AuxPane Polish**:
  - Stacked endpoint `ep.model` below `ep.label` inside `RouteGraphCanvas.tsx` so long model IDs (e.g. `deepseek-v4.1-flash-1214`) never truncate friendly endpoint names down to `"D..."`; localized source session subtitles.
  - Unified `SubagentsTab` and `TasksTab` on the quiet monochrome `StatusRing`, added the missing `waiting` filter pill and live 1s running timer in `SubagentsTab`, achieved 100% 30-locale key coverage for all new `subagents.*` and `tasks.*` strings, and added unmount/re-click timer cleanup across `ChatCanvas`, `FilesChangedTab`, `SwarmTab`, `TasksTab`, and `CodeEditorTab`.
- **Verified**: `check-brand-hygiene` PASS (361 files), `zenshi-ui-lint` PASS (48 files, 0 BLOCK / 0 WARN), `check-token-budget` PASS (`667 < 1000`), monorepo `build` & `typecheck` PASS (15/15), `vitest run` PASS (62/62 files, 375/375 tests).
