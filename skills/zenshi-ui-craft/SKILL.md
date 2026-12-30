---
name: zenshi-ui-craft
description: Anti-slop UI craft with DTCG tokens and viewport checks.
command: /ui-craft
version: "2.0.0"
license: Apache-2.0
---

# Zenshi UI Craft

Dual-mode UI engineering harness designed to prevent statistical-mean template drift on compact models while unleashing full art-direction autonomy on frontier models.

## Mode Selection (Choose Before Writing Code)

Select the operating mode that matches the target surface and creative scope:

1. **Mode A — Guarded / Embedded Mode** (Use for `<agent-embed>` inline chat widgets, host workbench panels, dense internal tools, or compact/open-weight models):
   - Follow Layers 1–4 strictly (`DESIGN.md` + `tokens.json` -> 6 curated archetypes -> semantic CSS variables & 7 layout primitives -> mandatory `zenshi-ui-lint` `0 BLOCK` gate).
   - For `<agent-embed>` widgets inside the host chat stream, inherit host `--zenshi-*` variables directly without redefining root backgrounds or outer card borders so the widget sits flush inside the conversation column.
2. **Mode B — Autonomous Flagship Mode** (Use when a frontier model builds standalone web applications, brand landing pages, editorial experiences, interactive Canvas/WebGL visuals, or bespoke animations):
   - **Full Creative Freedom**: Skip the 6 fixed archetypes, skip `<= 380ms` motion caps, and skip `DESIGN.md` / `tokens.json` scaffolding unless requested by the user. Custom display typography, expressive color systems, WebGL/SVG art, and multi-stage choreographed motion are fully unlocked.
   - **Anti-Convergence Calibration (Mandatory)**: Never collapse toward statistical-mean SaaS defaults (generic white-on-violet gradients, default Inter/Roboto stacks, 3-column equal-height feature card grids, single-word italic headline accents, tracked-out `ALL CAPS` eyebrows above every heading, or decorative `→` button suffixes). Commit to one unmistakable, domain-grounded aesthetic direction and strip one redundant ornament before coding.
   - **Live Visual Verification Gate**: Instead of static regex rules, verify the rendered page across `320px / 768px / 1440px` viewports (using the built-in browser or visual DOM audit) to ensure zero horizontal overflow, zero clipped text, legible contrast, and `prefers-reduced-motion` safety.

## Layer 1 — Design-First Contract (Mode A Pre-Code Gate)

Before creating or editing any UI component (`.tsx`, `.jsx`, `.html`, `.css`), ensure the target directory contains valid design contracts:

1. **`DESIGN.md`**: YAML frontmatter (`schema_version`, `archetype`, `polarity`, `tokens_ref`, `anti_slop_profile`, `allowed_radius_steps`, `accent_budget_max_pct`, `motion_budget_ms`) plus a concise design rationale (<= 10 lines).
2. **`tokens.json`**: W3C DTCG format using `$type` and `$value` for `color`, `typography`, `spacing`, `radius`, and `motion`. See [tokens-schema.md](./references/tokens-schema.md).
3. Validate `tokens.json` (schema + WCAG 2.2 AA/AAA sRGB contrast: text >= `4.5:1`, large text/UI >= `3.0:1`) before writing UI code.

## Layer 2 — Subject Grounding, Curated Archetypes & Anti-Template Calibration

Never start from an unconstrained blank canvas or fall back to generic SaaS templates:

1. **Subject-Matter Grounding First**: Identify the domain, audience, density need, and signature visual anchor before picking colors or layout. Self-audit your mental draft and strip second-generation template tells:
   - Never accent a single isolated word inside a headline with italic or a different color.
   - Avoid tracked-out `ALL CAPS` eyebrow spam above every heading, decorative `→` suffixes on buttons, or `01 / 02 / 03` numbering unless the content is genuinely sequential.
   - Do not apply identical rounded card wrappers or fade-and-slide-up entrances to every section; group peers with `1px` hairlines and whitespace, and remove one unnecessary ornament before writing code.
2. Select one of the 6 curated archetypes from [archetypes.md](./references/archetypes.md):
   - `swiss-editorial-light` — Swiss typographic grid, asymmetric editorial rhythm
   - `precision-instrument-dark` — High-density matte dark workbench, hairline dividers
   - `warm-archival-paper` — Warm low-glare reading canvas, editorial serif hierarchy
   - `industrial-mono-console` — Industrial functionalism, monospace-first telemetry
   - `high-density-workbench` — Multi-pane split desktop studio, tabular numeric density
   - `signal-poster-brutalist` — High-contrast typographic contrast, crisp 0px borders
3. Enforce all 8 machine-checkable blacklist rules (`BN-01`–`BN-08`) documented in [anti-patterns.md](./references/anti-patterns.md).
4. **Escape Hatch**: If the user explicitly requests an exempted style (e.g., violet brand hue or strict monochrome), record `allow_violet_brand: true` or `mono_strict: true` in `DESIGN.md` frontmatter rather than bypassing verification silently.

## Layer 3 — Semantic Tokens, Structural Primitives & Laws

1. **Tailwind v4 `@theme` Semantic CSS Variables**: Compile `tokens.json` into `@theme` custom properties (`--color-bg`, `--color-surface`, `--color-ink`, `--color-muted`, `--color-border`, `--color-accent`, `--font-display`, `--font-body`, `--font-mono`, `--radius-*`, `--duration-*`, `--ease-craft`). Never emit raw `#hex`, `rgb()`, or magic pixel classes in UI components.
2. **7 Structural Layout Primitives** (prefer over nested card soup):
   - `AppShell` — Root viewport frame (`rail`, `main`, `inspector` slots)
   - `NavRail` — Fixed navigation rail with `1px` hairline border, zero glassmorphism
   - `SplitPane` — Asymmetric split ratios (`3:9`, `4:8`, `5:7`, `7:5`)
   - `HairlineSection` — Content grouping via `1px` rules + whitespace, no boxed card chrome
   - `DataRow` — Dense tabular rows with `tabular-nums` alignment (`28px` / `36px`)
   - `StatReadout` — Metric readout requiring explicit data `source` (`runtime` or `sample`)
   - `SurfaceOverlay` — Transient modal/popover layer with Escape close and `focus-visible` ring
3. **Nested Radius Law**: Every nested container must satisfy `r_inner = max(0, r_outer - padding)`.
4. **Motion & Accessibility**: Keep UI transitions within `100–280ms` (`<= 380ms` for overlays), use `ease-out` entrances, include `@media (prefers-reduced-motion: reduce)` fallbacks, and preserve visible `focus-visible` rings.
5. **Weak-Model / Compact-Context Fallback**: When operating under tight context or smaller open-weight models, emit `layout-spec.json` per [weak-model-layout.md](./references/weak-model-layout.md) first, then expand deterministically into typed components.

## Layer 4 — Mandatory Slop Linter Gate

1. Execute `@zenshi/bundle-ui-slop-linter` (`zenshi-ui-lint <target_dir>`) against all generated UI files, `tokens.json`, and `DESIGN.md`.
2. **Exit Code Contract**:
   - `0` — Pass (zero `BLOCK` violations; warnings reviewed)
   - `1` — `BLOCK` violations detected (must repair before delivery)
   - `2` — Invalid configuration, missing target, or malformed input
3. **Bounded Repair Loop (`<= 3` rounds)**:
   - Zero `BLOCK` tolerance: fix every `BLOCK` diagnostic minimally and re-run `zenshi-ui-lint`.
   - If `BLOCK` violations remain after 3 repair rounds, stop and report the exact violation table and conflicting constraints to the user.

## Progressive Disclosure References

Load only the reference file needed for the active step:
- Archetype token palettes & typographic grids: [references/archetypes.md](./references/archetypes.md)
- W3C DTCG `tokens.json` & WCAG 2.2 contract: [references/tokens-schema.md](./references/tokens-schema.md)
- Anti-pattern taxonomy (`AS-01`–`AS-09`), `BN-01`–`BN-08` & 20 linter rules: [references/anti-patterns.md](./references/anti-patterns.md)
- Weak-model `layout-spec.json` schema & expansion rules: [references/weak-model-layout.md](./references/weak-model-layout.md)
