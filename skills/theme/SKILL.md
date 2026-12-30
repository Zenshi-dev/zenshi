---
name: theme
description: Design JSONC color themes with WCAG AA checks.
invoke: auto
slash: true
allowedTools:
  - read
  - write
  - edit
metadata:
  icon: palette
  category: customization
  command: theme
---

# `/theme` — Zenshi JSONC Theme & WCAG AA Contrast Spec

Use `/theme` to author, adjust, or audit custom Zenshi color themes stored as JSONC (`themes/<id>.jsonc`) inside a plugin or workspace theme directory.

## Theme File Specification (`themes/<id>.jsonc`)
- Format: JSON with comments (`//`, `/* */`) and deterministic token keys mapped directly to `--zenshi-*` semantic CSS custom properties.
- Required sections:
  - `id`, `name`, `appearance` (`"light" | "dark"`), `schemaVersion: 1`
  - `palette.surface`: `bg`, `panel`, `elevated`, `hover`, `active`
  - `palette.text`: `primary`, `secondary`, `muted`, `inverse`
  - `palette.border`: `subtle`, `default`, `strong`, `focus`
  - `palette.accent`: `primary`, `primaryHover`, `secondary`, `selection`
  - `palette.status`: `info`, `success`, `warning`, `danger`
  - `syntax`: `keyword`, `string`, `number`, `comment`, `function`, `type`, `operator`

## WCAG 2.2 AA Contrast Invariants
Verify sRGB relative luminance contrast ratios before accepting any theme:
- **Normal body text & code tokens** (`text.primary`, `text.secondary`, syntax tokens on `surface.bg` / `surface.panel`): **>= 4.5:1**.
- **Large headings, icons, borders, and focus rings** (`border.focus`, `accent.primary`, `status.*` indicators): **>= 3.0:1**.
- Never rely on low-opacity overlays alone to fake contrast; define explicit opaque surface steps for both light and dark modes.

## Preview & Application Discipline
- Present swatch values and computed contrast ratios alongside the generated JSONC file.
- Never silently overwrite the user's active theme preference; let the user preview and enable the theme explicitly.

Load `references/theme-tokens.md` on demand for the complete `--zenshi-*` CSS custom property mapping table.
