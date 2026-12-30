---
schema_version: "1.0"
archetype: "desktop-coding-workbench"
polarity: "light"
tokens_ref: "./tokens.json"
anti_slop_profile: "strict"
allowed_radius_steps: ["0px", "6px", "12px", "16px"]
accent_budget_max_pct: 8
motion_budget_ms: 360
allow_violet_brand: false
mono_strict: false
---

# Zenshi Desktop Design System Contract

This document and its companion W3C DTCG manifest ([tokens.json](./tokens.json)) form the formal design contract for `@zenshi/desktop`, synchronized 1:1 with `src/renderer/styles/design-tokens.css`.

## 0. Taste Baseline & Audited Contract Revisions

1. **Product Intent**: Software engineers directing local-first coding, terminal, visual browser, and multi-agent workflows inside a calm, precision editorial developer instrument — quiet monochrome paper/obsidian surfaces, zero synthetic telemetry, high signal density, and physical motion only where state transitions earn it.
2. **Design-System Revisions Triggered by Live Audit**:
   - **Typography Stack (Triggered by Home, Sidebar & Settings Modal on Windows 11)**: Replaced unbundled webfont assumptions (`Instrument Sans`, `IBM Plex Sans`) with native variable UI + CJK precision stacks (`Segoe UI Variable Display` / `Segoe UI Variable Text`, `Segoe UI`, `PingFang SC`, `HarmonyOS Sans SC`, `Microsoft YaHei UI`) paired with `JetBrains Mono` / `Cascadia Mono`, `400` prose weight, and `500` control weight.
   - **Choreographed First-Run & Ambient Status Motion (Triggered by Startup Onboarding Gate & Chat Thinking Disclosure)**: Standard interactive hover/press/dialog transitions remain strictly `<= 360ms`. Two earned exceptions are authorized: velocity-matched first-run brand unblur-and-rise choreography (`onboarding-intro-*`) and continuous low-contrast status text-mask shimmer (`shimmer-text-*`, `infinite`), both honoring `prefers-reduced-motion: reduce` and explicit Calm Mode.
   - **Zero-Fake-Data & Target-Size Floor (Triggered by First-Run Sidebar, Model Selector & Tablet/Phone Audit)**: Unconfigured installations expose zero placeholder model endpoints and hide 0-message draft sessions from sidebar history; all interactive controls satisfy WCAG 2.2 AA `2.5.8` minimum target dimensions (`>= 24x24px`) and collapse cleanly without horizontal clipping down to `390px` width and `200%` zoom.

## 1. Visual Architecture & Neutral Palette

- **Surfaces**: Unified cool-stone outer shell + single inset floating sheet in Light (`#F7F8FA` shell/sidebar, `#F3F4F6` two-tier composer tray, `#FFFFFF` unified canvas sheet) and tinted obsidian Dark (`#111215` shell/sidebar, `#1C1E23` composer tray, `#17181C` unified canvas sheet). Untinted dead `#000000` and `#808080` are prohibited.
- **Primary Accent**: Restrained non-violet cobalt (`#2563EB` / `#2A6EC0` Light, `#4F8FF7` Dark) reserved strictly for active focus rings, primary calls to action, and live status markers (`<= 8%` viewport area).
- **Contrast Guarantee**: All foreground/background pairs meet or exceed WCAG 2.2 AA (`>= 4.5:1` body text, `>= 3.0:1` UI components and graphic markers).

## 2. Typography & Measure

- **Display**: `Segoe UI Variable Display`, `Segoe UI`, `PingFang SC`, `HarmonyOS Sans SC`, `Microsoft YaHei UI`
- **Body**: `Segoe UI Variable Text`, `Segoe UI`, `PingFang SC`, `HarmonyOS Sans SC`, `Microsoft YaHei UI` (`14px` prose, `13px` dense chrome, `>= 11px` floor for captions and metadata)
- **Monospace**: `JetBrains Mono`, `Cascadia Mono`, `IBM Plex Mono`, `Consolas` with `font-variant-numeric: tabular-nums` on all numeric telemetry, timers, token counts, costs, and diff line numbers
- **Reading Column**: Centered `--zenshi-col-max: 760px` (`68ch` prose ceiling) for conversation turns and settings prose.

## 3. Spacing, Radius & Motion Guardrails

- **Spacing Grid**: Strict `4px` modular base (`4px`, `8px`, `12px`, `16px`, `24px`, `32px`).
- **Border Radius Tiers**: Strictly 3 non-zero tiers (`6px` sm, `12px` md, `16px` lg) plus `0px` and `9999px` pills; nested containers honor concentric radius `r_inner <= max(0, r_outer - padding)` (`16px` outer composer tray `- 4px` padding `= 12px` inner card).
- **Motion Ergonomics**: Standard micro transitions `120ms–220ms`, modal/overlay transitions `<= 360ms`, exponential ease-out `[0.16, 1, 0.3, 1]`, full `prefers-reduced-motion` and explicit Calm Mode fallback.
