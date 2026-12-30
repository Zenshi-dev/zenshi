# Weak-Model Structured Layout Fallback (`layout-spec.json`)

Smaller or local open-weight models often drift when authoring large free-form JSX + utility class trees. In weak-model mode, compress the generation action space: emit a validated `layout-spec.json` first, then expand it deterministically into typed components backed by `@theme` CSS tokens.

---

## 1. Allowed Primitives & Constraints

| Primitive | Allowed Slots / Props | Enforced Structural Guarantee |
| :--- | :--- | :--- |
| `AppShell` | `rail`, `main`, `inspector?` | Root `min-h-screen bg-bg text-ink font-body` |
| `NavRail` | `width: 208 \| 224 \| 240`, `items[]` | `1px` right border (`border-border`), solid `bg-surface`, zero blur |
| `SplitPane` | `ratio: "3:9" \| "4:8" \| "5:7" \| "7:5"`, `left`, `right` | Asymmetric grid split; forbids 3-column card soup |
| `HairlineSection` | `index?`, `title`, `children` | Top/bottom `1px` hairline rule + `24px` spacing; zero card nesting |
| `DataRow` | `density: "compact" \| "default"`, `columns[]` | `28px` or `36px` row height; automatic `tabular-nums` on numeric columns |
| `StatReadout` | `label`, `value`, `unit?`, `source: "runtime" \| "sample"` | Enforces `tabular-nums` and renders explicit `Sample` badge when `source === "sample"` |
| `SurfaceOverlay` | `title`, `dismissible: true`, `children` | Transient modal/popover with Escape close and `focus-visible` ring |

---

## 2. Nested Radius Law Formula

Every nested container expands with deterministic corner math:

```text
r_inner = max(0, r_outer - padding)
```

| Outer Radius (`r_outer`) | Inner Padding (`padding`) | Computed Inner Radius (`r_inner`) |
| :--- | :--- | :--- |
| `8px` | `4px` | `4px` |
| `8px` | `8px` | `0px` |
| `6px` | `4px` | `2px` |
| `4px` | `4px` | `0px` |

---

## 3. Minimal `layout-spec.json` Example

```json
{
  "schemaVersion": "1.0",
  "archetype": "precision-instrument-dark",
  "tokensRef": "./tokens.json",
  "shell": {
    "primitive": "AppShell",
    "rail": {
      "primitive": "NavRail",
      "width": 224,
      "title": "Workspace",
      "items": [
        { "id": "sessions", "index": "01", "label": "Sessions" },
        { "id": "diff", "index": "02", "label": "Changes" },
        { "id": "settings", "index": "03", "label": "Settings" }
      ]
    },
    "main": {
      "primitive": "SplitPane",
      "ratio": "7:5",
      "left": {
        "primitive": "HairlineSection",
        "index": "01",
        "title": "Active Runs",
        "rows": [
          { "primitive": "DataRow", "density": "compact", "columns": ["build", "142ms", "pass"] },
          { "primitive": "DataRow", "density": "compact", "columns": ["lint", "38ms", "pass"] }
        ]
      },
      "right": {
        "primitive": "HairlineSection",
        "index": "02",
        "title": "Latency Telemetry",
        "readouts": [
          { "primitive": "StatReadout", "label": "Median TTFT", "value": "184", "unit": "ms", "source": "runtime" },
          { "primitive": "StatReadout", "label": "Cache Hit Rate", "value": "91.2", "unit": "%", "source": "runtime" }
        ]
      }
    }
  }
}
```

---

## 4. Deterministic Expansion Rules

1. Every color class maps strictly to `@theme` semantic tokens (`bg-bg`, `bg-surface`, `text-ink`, `text-muted`, `border-border`, `bg-accent`, `text-accent-ink`).
2. Every spacing utility uses multiples of `4px` (`p-2`, `p-3`, `p-4`, `gap-4`, `py-6`); arbitrary `[...px]` values are forbidden.
3. No pictographic emoji are emitted inside `NavRail`, `HairlineSection` titles, or buttons.
4. Every interactive element includes `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`.
5. Run `zenshi-ui-lint` on the expanded output and enforce `0` `BLOCK` violations within `<= 3` repair rounds.
