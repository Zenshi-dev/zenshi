# Anti-Pattern Taxonomy, Negative Blacklist & 20 Static Linter Rules

All UI outputs are verified deterministically by `@zenshi/bundle-ui-slop-linter` (`zenshi-ui-lint`).

---

## 1. Anti-Slop Taxonomy (`AS-01`–`AS-09`)

| ID | Category | Typical Failure Mode | Crafted Alternative |
| :--- | :--- | :--- | :--- |
| `AS-01` | Color & Violet Gradient Clichés | Indigo/violet/purple gradients, neon glows, gradient headline text, untinted `#000000`/`#808080`, raw hex values | Subtle warm/cool neutral scale + 1 restrained accent (<= 10% area) via semantic CSS vars |
| `AS-02` | Gratuitous Glassmorphism | Stacking `backdrop-blur` on cards, sidebars, and panels indiscriminately | Opaque solid surfaces + `1px` hairline dividers; reserve light blur for transient overlays |
| `AS-03` | Typographic Laziness | Single default `Inter`/`Roboto`/`Arial`, flat scale, missing `tabular-nums`, unbounded prose > `75ch`, `< 11px` text | Explicit Display / Body / Mono triad, `1.25`+ ratio, `55–70ch` measure, `tabular-nums` |
| `AS-04` | Centered Hero & Card Soup | Centered hero + 2 pill CTAs, generic 3-column icon-title-paragraph cards, cards nested inside cards | Asymmetric splits (`4:8`, `5:7`, `7:5`), `HairlineSection` dividers, ordered lists |
| `AS-05` | Radius & Spacing Drift | Mixed radii (`sm`/`xl`/`3xl`), magic pixel values (`p-[13px]`), inner radius >= outer radius | `4px` modular spacing, <= 3 radius steps, Nested Radius Law `r_inner = max(0, r_outer - padding)` |
| `AS-06` | Decorative Emoji Controls | Putting pictographic emoji inside headings, buttons, tabs, or navigation labels | Consistent single-stroke vector icons (`1.5px` stroke) or typographic indices (`01`, `02`) |
| `AS-07` | Fake Telemetry & Sparklines | Fabricated `+127.4%` metrics, hardcoded rising SVG sparklines, static pulsing `"Live"` badges | Data honesty: bind real runtime state or label explicit `data-sample="true"` / empty states |
| `AS-08` | Sluggish / Gimmicky Motion | `bounce`/`elastic` easing, overshoot `y > 1.05`, `ease-in` entrances, `> 400ms` transitions, no reduced-motion | Crisp `100–280ms` `ease-out` feedback with `@media (prefers-reduced-motion: reduce)` |
| `AS-09` | Hollow Cliché Copy |Buzzwords (`Elevate`, `Unleash`, `Seamless`, `Next-gen`, `Empower`, `赋能`, `一站式`) & fake personas | Concrete verb + object + measurable behavior |

---

## 2. Machine-Checkable Negative Blacklist (`BN-01`–`BN-08`)

| Rule ID | Target | Detection Summary | Default Severity | Exemption |
| :--- | :--- | :--- | :--- | :--- |
| `BN-01` | Violet/Indigo Gradients | Gradient stops with Tailwind `indigo/violet/purple/fuchsia` or CSS hue in `[235°, 310°]` | `BLOCK` | `allow_violet_brand: true` in `DESIGN.md` |
| `BN-02` | Pure Dead Black / Gray | Hardcoded `#000`/`#000000`/`#808080` in backgrounds or text | `WARN` | `mono_strict: true` in `DESIGN.md` |
| `BN-03` | Gradient Headline Text | `bg-clip-text` + `text-transparent` + gradient, or CSS `background-clip: text` with gradient | `BLOCK` | None |
| `BN-04` | Single Default Font Stack | `Inter`, `Roboto`, `Arial`, or `Helvetica` declared without complementary Display/Mono roles | `BLOCK` | Explicit enterprise font override |
| `BN-05` | Functional Control Emoji | Unicode `\p{Extended_Pictographic}` inside `h1`–`h6`, `button`, `nav`, `a`, `label`, `[role="tab"]` | `BLOCK` | User-authored message body only |
| `BN-06` | Cliché Marketing Copy | `>= 2` matches of hollow buzzwords or synthetic placeholder brand/persona names | `WARN` | Quoted user source text |
| `BN-07` | Fake Live Pulse | `animate-pulse` / `animate-ping` on static `"Live"` / `"Online"` / `"Active"` badge | `BLOCK` | Bound to live connection state |
| `BN-08` | Arbitrary Magic Pixels | Tailwind `(p|m|gap|w|h|rounded)-\[[0-9.]+px\]` non-`1px` and non-4px-modular values | `BLOCK` | `1px` hairlines only |

---

## 3. Complete 20-Rule Static Slop Linter Table (13 `BLOCK` + 7 `WARN`)

| # | Rule ID | Severity | Taxonomy | What It Checks | Remediation |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `L-CLR-01` | `BLOCK` | `AS-01` / `BN-01` | Purple/indigo/violet/fuchsia gradients (Tailwind classes or CSS gradient hues in `235°–310°`) | Use semantic solid tokens from `tokens.json` |
| 2 | `L-CLR-02` | `WARN` | `AS-01` / `BN-02` | Untinted `#000000`, `#808080`, or stark `#ffffff` in surface/text rules | Replace with tinted neutral tokens |
| 3 | `L-CLR-03` | `BLOCK` | `AS-01` / `BN-03` | Gradient-clipped headline text (`bg-clip-text text-transparent` + gradient) | Use solid ink with strong typographic contrast |
| 4 | `L-CLR-04` | `BLOCK` | `AS-01` | Hardcoded raw `#hex`, `rgb()`, `hsl()`, or `bg-[#...]` bypassing semantic CSS vars | Reference `var(--color-*)` or `@theme` utility tokens |
| 5 | `L-GLS-01` | `BLOCK` | `AS-02` | More than 2 `backdrop-blur` / `backdrop-filter: blur(...)` uses per file or nested blur containers | Use opaque surfaces + `1px` hairline borders |
| 6 | `L-TYP-01` | `BLOCK` | `AS-03` / `BN-04` | Single default font stack (`Inter`/`Roboto`/`Arial`) with no Display or Mono role | Define Display, Body, and Mono roles in `tokens.json` |
| 7 | `L-TYP-02` | `BLOCK` | `AS-03` | Sub-legible text size `< 11px` (`text-[10px]`, `font-size: 9px`, etc.) | Raise minimum label size to `>= 11px` (body `>= 13px`) |
| 8 | `L-TYP-03` | `WARN` | `AS-03` | Numeric KPI/stat/table displays missing `tabular-nums` | Add `tabular-nums` / `font-variant-numeric: tabular-nums` |
| 9 | `L-TYP-04` | `WARN` | `AS-03` | Prose/paragraph containers exceeding `75ch` width or lacking a readable measure cap | Apply `max-w-[65ch]` or `var(--measure-max)` |
| 10 | `L-LAY-01` | `BLOCK` | `AS-04` | Nested card soup (bordered + surface/shadow + rounded containers nested depth `>= 3`) | Flatten inner groups using `HairlineSection` |
| 11 | `L-LAY-02` | `WARN` | `AS-04` | Centered hero with `>= 2` pill CTAs, or `grid-cols-3` repeating icon + heading + paragraph cards | Switch to asymmetric `SplitPane` or indexed list |
| 12 | `L-RAD-01` | `WARN` | `AS-05` | `> 3` distinct non-zero/non-full border-radius steps OR Nested Radius Law violation (`r_inner > max(0, r_outer - padding)`) | Converge to `<= 3` radius tokens and enforce nested radius law |
| 13 | `L-SPC-01` | `BLOCK` | `AS-05` / `BN-08` | Arbitrary magic pixel spacing/sizing classes (`p-[13px]`, `gap-[19px]`, etc.) not aligned to `4px` grid | Map to `4px` modular spacing scale (`4/8/12/16/24/32/48`) |
| 14 | `L-ICO-01` | `BLOCK` | `AS-06` / `BN-05` | Pictographic emoji inside headings, buttons, tabs, links, or nav controls | Replace with consistent SVG icon or typographic index |
| 15 | `L-DAT-01` | `BLOCK` | `AS-07` / `BN-07` | Static `"Live"`/`"Online"`/`"Active"` badges using `animate-pulse` or `animate-ping` | Remove fake pulse or bind to live runtime telemetry |
| 16 | `L-DAT-02` | `WARN` | `AS-07` | Hardcoded sparkline SVG `<polyline>`/`<path>` or fake telemetry numeric arrays without sample label | Bind real runtime data or add `data-sample="true"` |
| 17 | `L-MOT-01` | `BLOCK` | `AS-08` | Transitions/animations `> 400ms`, `bounce`/`elastic` easing, overshoot `y > 1.05`, or `ease-in` entrance | Use `var(--ease-craft)` and `100–280ms` (`<= 380ms` overlays) |
| 18 | `L-A11Y-01` | `BLOCK` | `AS-08` | Animations or transitions declared without `@media (prefers-reduced-motion: reduce)` or `motion-reduce:` | Add reduced-motion opacity fallback rule |
| 19 | `L-A11Y-02` | `BLOCK` | `AS-08` | `outline-none` / `outline: none` stripped without compensating `focus-visible:ring` / `:focus-visible` style | Restore high-contrast `focus-visible` focus indicator |
| 20 | `L-CPY-01` | `WARN` | `AS-09` / `BN-06` | `>= 2` cliché marketing buzzwords or synthetic placeholder brand/persona names | Rewrite with concrete functional descriptions |

---

## 4. Exit Codes & Repair Policy

- `0` — Pass (`0` `BLOCK` violations)
- `1` — Failed (`>= 1` `BLOCK` violations)
- `2` — Invalid configuration, missing target path, or malformed JSON input

Repair budget: at most **3 targeted repair rounds** to reach exit code `0`.
