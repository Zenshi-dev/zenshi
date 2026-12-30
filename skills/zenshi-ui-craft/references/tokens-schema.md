# Design Contract & W3C DTCG `tokens.json` Schema

Layer 1 requires a validated `DESIGN.md` and `tokens.json` before writing UI component code. Both files are deterministic, version-controlled, and validated programmatically by `@zenshi/bundle-ui-slop-linter`.

---

## 1. `DESIGN.md` Frontmatter Specification

```markdown
---
schema_version: "1.0"
archetype: "warm-archival-paper"
polarity: "light"
tokens_ref: "./tokens.json"
anti_slop_profile: "strict"
allowed_radius_steps: ["0px", "4px", "8px"]
accent_budget_max_pct: 10
motion_budget_ms: 280
allow_violet_brand: false
mono_strict: false
---

# Design Rationale
- Domain: Local technical reading and structured code workspace.
- Palette: Warm paper substrate, graphite ink, single forest-green accent; no violet gradients.
- Typography: Editorial serif headings, humanist sans body, monospace tabular numbers.
- Layout: Fixed 220px navigation rail, 64ch reading stream, optional right inspector, zero nested cards.
```

---

## 2. W3C DTCG `tokens.json` Contract (`$type` / `$value`)

Every leaf design token MUST declare `$type` and `$value` in accordance with the W3C Design Tokens Community Group (DTCG) format:

```json
{
  "$schema": "https://zenshi.dev/schemas/design-tokens.dtcg.v1.json",
  "meta": {
    "archetype": "warm-archival-paper",
    "polarity": "light",
    "antiSlopProfile": "strict"
  },
  "color": {
    "bg": { "$type": "color", "$value": "#F6F4EF" },
    "surface": { "$type": "color", "$value": "#EDEAE2" },
    "ink": { "$type": "color", "$value": "#1A1916" },
    "muted": { "$type": "color", "$value": "#5E5B53" },
    "border": { "$type": "color", "$value": "#D4CFC3" },
    "accent": { "$type": "color", "$value": "#1E5631" },
    "accentInk": { "$type": "color", "$value": "#F6F4EF" },
    "semantic": {
      "ok": { "$type": "color", "$value": "#1E6B45" },
      "warn": { "$type": "color", "$value": "#9A5B13" },
      "danger": { "$type": "color", "$value": "#B42318" }
    }
  },
  "typography": {
    "display": { "$type": "fontFamily", "$value": ["Newsreader", "Source Han Serif SC", "Georgia", "serif"] },
    "body": { "$type": "fontFamily", "$value": ["IBM Plex Sans", "Noto Sans SC", "system-ui", "sans-serif"] },
    "mono": { "$type": "fontFamily", "$value": ["JetBrains Mono", "IBM Plex Mono", "monospace"] },
    "scaleRatio": { "$type": "number", "$value": 1.25 },
    "baseSize": { "$type": "dimension", "$value": "14px" },
    "measureMax": { "$type": "dimension", "$value": "66ch" }
  },
  "spacing": {
    "unit": { "$type": "dimension", "$value": "4px" },
    "1": { "$type": "dimension", "$value": "4px" },
    "2": { "$type": "dimension", "$value": "8px" },
    "3": { "$type": "dimension", "$value": "12px" },
    "4": { "$type": "dimension", "$value": "16px" },
    "6": { "$type": "dimension", "$value": "24px" },
    "8": { "$type": "dimension", "$value": "32px" },
    "12": { "$type": "dimension", "$value": "48px" }
  },
  "radius": {
    "none": { "$type": "dimension", "$value": "0px" },
    "sm": { "$type": "dimension", "$value": "4px" },
    "md": { "$type": "dimension", "$value": "8px" }
  },
  "motion": {
    "microMs": { "$type": "duration", "$value": "120ms" },
    "standardMs": { "$type": "duration", "$value": "200ms" },
    "overlayMs": { "$type": "duration", "$value": "280ms" },
    "easeOut": { "$type": "cubicBezier", "$value": [0.16, 1, 0.3, 1] },
    "reducedMotionStrategy": { "$type": "string", "$value": "opacity-only" }
  }
}
```

---

## 3. Automated Validation Invariants

`@zenshi/bundle-ui-slop-linter` verifies all invariants deterministically:

1. **WCAG 2.2 sRGB Relative Luminance & Contrast**:
   - `ink` on `bg` >= `4.5:1` (AAA target `>= 7.0:1`)
   - `ink` on `surface` >= `4.5:1`
   - `muted` on `bg` >= `4.5:1`
   - `accentInk` on `accent` >= `4.5:1`
   - `accent` on `bg` >= `3.0:1` (UI components & large headings)
   - `semantic.ok`, `semantic.warn`, `semantic.danger` on `bg` >= `4.5:1` (when defined)
2. **Color Hygiene**:
   - `accent` hue must not fall in `[235°, 310°]` with vivid saturation unless `allow_violet_brand: true`.
   - `bg`, `surface`, and `ink` must avoid untinted `#000000` / `#808080` unless `mono_strict: true`.
3. **Typography Roles**:
   - `display`, `body`, and `mono` must all be declared (`$type: "fontFamily"`).
   - Must not collapse to a single lazy default font (`Inter`, `Roboto`, `Arial`) without distinct secondary roles.
   - `baseSize >= 11px`, `measureMax <= 75ch`.
4. **Spacing & Radius**:
   - All `spacing` values must be integer multiples of `spacing.unit` (default `4px`).
   - At most 3 distinct non-zero/non-full `radius` steps.
5. **Motion Ergonomics**:
   - `microMs <= 200ms`, `standardMs <= 300ms`, `overlayMs <= 400ms`.
   - `easeOut` `cubicBezier` y-control points (`y1`, `y2`) must satisfy `<= 1.05` (no bouncy overshoot).

---

## 4. Tailwind v4 `@theme` Compilation Output

Compile `tokens.json` into a generated `tokens.css` consumed by all components:

```css
@theme {
  --color-bg: #F6F4EF;
  --color-surface: #EDEAE2;
  --color-ink: #1A1916;
  --color-muted: #5E5B53;
  --color-border: #D4CFC3;
  --color-accent: #1E5631;
  --color-accent-ink: #F6F4EF;

  --font-display: "Newsreader", "Source Han Serif SC", Georgia, serif;
  --font-body: "IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", "IBM Plex Mono", monospace;

  --radius-none: 0px;
  --radius-sm: 4px;
  --radius-md: 8px;

  --ease-craft: cubic-bezier(0.16, 1, 0.3, 1);
  --duration-micro: 120ms;
  --duration-standard: 200ms;
  --duration-overlay: 280ms;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 100ms !important;
    scroll-behavior: auto !important;
  }
}
```
