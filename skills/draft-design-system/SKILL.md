---
name: draft-design-system
description: Derive UI tokens, scale, and layout rules.
invoke: auto
slash: false
metadata:
  icon: sliders
  category: design
---

# Design System Derivation & UI Token Discipline

Before implementing or refactoring a product interface:
1. **Establish Product Character in 3 Lines**: Identify target user, primary workflow density (editorial workspace, developer studio, or operational console), and restraint baseline.
2. **Semantic Token Hierarchy**:
   - Define paired light/dark surface elevations (`canvas`, `surface-1`, `surface-2`), ink hierarchy (`fg-primary`, `fg-secondary`, `fg-muted`), hairline borders (`1px` subtle alpha), and a single deliberate accent hue.
   - Never hardcode raw hex/RGB literals inside component trees; bind every color, radius, and shadow to CSS custom properties.
3. **Spatial & Typographic Rhythm**:
   - Lock spacing to a strict `4px` modular grid (`4, 8, 12, 16, 24, 32px`), `<= 3` non-zero radius tiers per view (`Nested Radius Law: r_inner <= max(0, r_outer - padding)`), and `>= 11px` legible type floor with `tabular-nums` on live counters.
   - Let layout and alignment explain structure — omit redundant helper subtitles, stacked decorative borders/glows, and generic purple/indigo AI gradients.
