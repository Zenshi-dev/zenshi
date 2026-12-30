---
name: generative-ui
description: Build sandboxed HTML widgets synced to theme tokens.
invoke: auto
slash: true
allowedTools:
  - read
  - write
metadata:
  icon: layout
  category: visualization
  command: ui
---

# `/ui` — Sandboxed Interactive HTML Micro-Widgets & Artifacts

Use `/ui` when an interactive diagram, explorable visualization, live calculator, or structured dashboard communicates more clearly than plain text.

## Sizing & Dual-Surface Placement
- **Inline `<agent-embed>` Micro-Widget (`<= 420px` tall)**: Embed directly in the response via `<agent-embed title="...">...</agent-embed>` ONLY for a single-purpose visual with at most one compact control row. Keep body flush and transparent (no outer card wrapper, no nested scrollboxes, and **never** use `100vh`, `min-h-screen`, or `height: 100%` on root containers).
- **Standalone Side-Pane Artifact (`> 420px` tall)**: Save a self-contained `.html` file via `write` whenever tabs, filters, wide tables, or multi-panel explorers need full vertical height in the Artifacts pane.

## Host Theme Token Synchronization (`--zenshi-*`)
Never hardcode static light-only or dark-only hex colors. Use the host-injected `--zenshi-*` custom properties (and built-in offline utility classes `.flex`, `.grid`, `.gap-2`, `.p-3`, `.rounded-md`, `.border`, `.bg-card`, `.bg-surface`, `.font-mono`, `.tabular-nums`):
- Surfaces: `var(--zenshi-bg)`, `var(--zenshi-surface)`, `var(--zenshi-card)`, `var(--zenshi-sidebar)`, `var(--zenshi-viewport)`
- Typography: `var(--zenshi-fg)`, `var(--zenshi-fg-secondary)`, `var(--zenshi-muted)`, `var(--zenshi-code-fg)`
- Borders & Focus: `var(--zenshi-border)`, `var(--zenshi-border-strong)`, `var(--zenshi-focus-ring)`
- Accents & Status: `var(--zenshi-primary)`, `var(--zenshi-primary-fg)`, `var(--zenshi-link)`, `var(--zenshi-success)`, `var(--zenshi-warning)`, `var(--zenshi-danger)`
- Live Canvas Sync: Redraw `<canvas>` elements on `window.addEventListener("themechange", draw)`.

## Sandbox & Accessibility Guardrails
1. **100% Offline Self-Contained**: Inline CSS and vanilla JS/SVG; zero remote CDN scripts, zero external fonts, zero network requests.
2. **Strict CSP Compatibility**: Avoid `eval`, `new Function`, and unescaped `innerHTML` of untrusted strings.
3. **Typography & Contrast**: Keep `12px` minimum text size (including SVG `<text>`), apply `tabular-nums` to numeric readouts, respect `@media (prefers-reduced-motion: reduce)`, and maintain WCAG 2.2 AA contrast (`>= 4.5:1` text, `>= 3.0:1` controls).
