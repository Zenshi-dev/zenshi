# Curated Aesthetic Archetypes

Six mutually exclusive visual archetypes grounded in timeless graphic design principles (Swiss typographic grid, industrial functionalism, editorial serif hierarchy, high-density instrumentation, and WCAG 2.2 AA/AAA legibility). Select exactly one archetype in `DESIGN.md` before writing UI code.

---

## 1. `swiss-editorial-light`

- **Design Discipline**: Swiss international typographic grid — asymmetric column balance, disciplined negative space, crisp 1px rules, and strong scale contrast.
- **Best For**: Documentation portals, knowledge bases, release sites, long-form technical interfaces.
- **Polarity**: Light
- **Grid & Density**: 12-column asymmetric splits (`4:8`, `5:7`), comfortable vertical rhythm (`24px` section breaks), `65ch` maximum prose measure.
- **Typography Triad**:
  - Display: `"Newsreader", "Source Han Serif SC", Georgia, serif`
  - Body: `"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif`
  - Mono: `"IBM Plex Mono", "JetBrains Mono", monospace`
- **Verified WCAG 2.2 Palette**:
  - `bg`: `#F5F3EE` | `surface`: `#ECE9E1` | `border`: `#D5D0C5`
  - `ink`: `#181816` (`16.03:1` vs `bg`, AAA)
  - `muted`: `#5A5852` (`6.41:1` vs `bg`, AA+)
  - `accent`: `#C43B1B` (`4.75:1` vs `bg`, AA) | `accentInk`: `#F5F3EE`
- **Radius Steps**: `0px`, `4px`, `6px`
- **Motion Budget**: Micro `100ms`, Standard `180ms`, Overlay `260ms`, `cubic-bezier(0.16, 1, 0.3, 1)`

---

## 2. `precision-instrument-dark`

- **Design Discipline**: High-density precision laboratory instrument — matte warm-charcoal surfaces, single high-contrast phosphor accent, hairline structural framing, zero decorative glow.
- **Best For**: Coding workbenches, terminal companions, observability consoles, local developer tools.
- **Polarity**: Dark
- **Grid & Density**: Multi-pane docked layout, high density (`28px–32px` row height), zero nested cards.
- **Typography Triad**:
  - Display: `"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif` (tracked uppercase mono section anchors)
  - Body: `"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif`
  - Mono: `"JetBrains Mono", "IBM Plex Mono", monospace` (`tabular-nums` default)
- **Verified WCAG 2.2 Palette**:
  - `bg`: `#141513` | `surface`: `#1C1E1A` | `border`: `#2E312B`
  - `ink`: `#E8E6DF` (`14.67:1` vs `bg`, AAA)
  - `muted`: `#9A978E` (`6.27:1` vs `bg`, AA+)
  - `accent`: `#D99B38` (`7.59:1` vs `bg`, AAA) | `accentInk`: `#141513`
- **Radius Steps**: `0px`, `2px`, `4px`
- **Motion Budget**: Micro `90ms`, Standard `160ms`, Overlay `240ms`, `cubic-bezier(0.2, 0, 0, 1)`

---

## 3. `warm-archival-paper`

- **Design Discipline**: Archival print & editorial serif hierarchy — low-glare warm paper substrate, deep graphite ink, restrained botanical accent, generous margins for prolonged reading.
- **Best For**: Research notebooks, writing environments, document review workspaces, structured reading tools.
- **Polarity**: Light
- **Grid & Density**: Narrow navigation rail (`220px`) + single-axis reading flow (`64ch` measure) + optional collapsible inspector.
- **Typography Triad**:
  - Display: `"Newsreader", "Source Han Serif SC", Georgia, serif`
  - Body: `"Source Sans 3", "IBM Plex Sans", "Noto Sans SC", sans-serif`
  - Mono: `"IBM Plex Mono", monospace`
- **Verified WCAG 2.2 Palette**:
  - `bg`: `#F6F4EF` | `surface`: `#EDEAE2` | `border`: `#D4CFC3`
  - `ink`: `#1A1916` (`15.99:1` vs `bg`, AAA)
  - `muted`: `#5E5B53` (`6.17:1` vs `bg`, AA+)
  - `accent`: `#1E5631` (`7.86:1` vs `bg`, AAA) | `accentInk`: `#F6F4EF`
- **Radius Steps**: `0px`, `4px`, `8px`
- **Motion Budget**: Micro `120ms`, Standard `200ms`, Overlay `280ms`, `cubic-bezier(0.16, 1, 0.3, 1)`

---

## 4. `industrial-mono-console`

- **Design Discipline**: Industrial functionalism — monospace-dominant typography, crisp tabular columns, unambiguous state indicators, zero ornamental chrome.
- **Best For**: Build pipelines, log auditors, protocol inspectors, deployment and infrastructure tooling.
- **Polarity**: Dark or Light (blueprint pair)
- **Grid & Density**: Ultra-high density tabular and split-stream layout (`28px` rows), strict left-aligned gridlines.
- **Typography Triad**:
  - Display: `"IBM Plex Mono", monospace`
  - Body: `"IBM Plex Sans", "Noto Sans SC", sans-serif`
  - Mono: `"JetBrains Mono", "IBM Plex Mono", monospace`
- **Verified WCAG 2.2 Palette (Dark Variant)**:
  - `bg`: `#101418` | `surface`: `#171D23` | `border`: `#26303A`
  - `ink`: `#EAECEF` (`15.63:1` vs `bg`, AAA)
  - `muted`: `#8F9AA6` (`6.47:1` vs `bg`, AA+)
  - `accent`: `#6FA8DC` (`7.32:1` vs `bg`, AAA) | `accentInk`: `#101418`
- **Radius Steps**: `0px`, `2px`
- **Motion Budget**: Micro `80ms`, Standard `150ms`, Overlay `220ms`, `cubic-bezier(0.2, 0, 0, 1)`

---

## 5. `high-density-workbench`

- **Design Discipline**: Keyboard-first desktop studio — seamless resizable panes, crisp optical hierarchy, restrained dual-layer elevation reserved strictly for overlays, aligned numeric tables.
- **Best For**: Financial consoles, data tables, multi-panel desktop studios, configuration editors.
- **Polarity**: Light or Dark
- **Grid & Density**: Fixed navigation rail (`208px` or `48px` collapsed) + resizable `SplitPane` (`3:9` / `7:5`) + `DataRow` lists (`32px`).
- **Typography Triad**:
  - Display: `"IBM Plex Sans", "Noto Sans SC", sans-serif` (semibold tight tracking `-0.02em`)
  - Body: `"IBM Plex Sans", "Noto Sans SC", sans-serif`
  - Mono: `"JetBrains Mono", monospace` (`tabular-nums` mandatory on all numeric cells)
- **Verified WCAG 2.2 Palette (Light Variant)**:
  - `bg`: `#F7F6F2` | `surface`: `#ECEEEB` | `border`: `#D2D6DC`
  - `ink`: `#11161C` (`16.81:1` vs `bg`, AAA)
  - `muted`: `#525B66` (`6.37:1` vs `bg`, AA+)
  - `accent`: `#1B4965` (`8.88:1` vs `bg`, AAA) | `accentInk`: `#F7F6F2`
- **Radius Steps**: `0px`, `4px`, `6px`
- **Motion Budget**: Micro `100ms`, Standard `180ms`, Overlay `260ms`, `cubic-bezier(0.16, 1, 0.3, 1)`

---

## 6. `signal-poster-brutalist`

- **Design Discipline**: High-contrast editorial poster functionalism — zero border-radius, crisp `1px–2px` structural rules, bold condensed or heavy display headlines paired with clinical monospace metadata.
- **Best For**: Open-source launch pages, technical manifestos, architectural showcases, event pages.
- **Polarity**: Light
- **Grid & Density**: Asymmetric poster columns (`5:7`, `8:4`), explicit numbering (`01`, `02`, `03`), open negative space.
- **Typography Triad**:
  - Display: `"Space Grotesk", "IBM Plex Sans", sans-serif` (bold display scale ratio `>= 1.333`)
  - Body: `"IBM Plex Sans", "Noto Sans SC", sans-serif`
  - Mono: `"IBM Plex Mono", monospace`
- **Verified WCAG 2.2 Palette**:
  - `bg`: `#F4F2EC` | `surface`: `#E7E4DC` | `border`: `#1B1B19`
  - `ink`: `#151513` (`16.40:1` vs `bg`, AAA)
  - `muted`: `#4E4D47` (`7.42:1` vs `bg`, AAA)
  - `accent`: `#B83312` (`5.35:1` vs `bg`, AA+) | `accentInk`: `#F4F2EC`
- **Radius Steps**: `0px` (strict sharp corners)
- **Motion Budget**: Micro `90ms`, Standard `150ms`, Overlay `220ms`, `cubic-bezier(0.2, 0, 0, 1)`
