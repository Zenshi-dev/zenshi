---
name: xlsx
description: Analyze or generate spreadsheets (.xlsx).
invoke: auto
slash: false
metadata:
  icon: table
  category: documents
---

# Spreadsheet (`.xlsx`) Workflow

## Reading Workbooks
- Call `read({ path: "model.xlsx" })` to extract shared strings, worksheet names, and cell rows directly via the built-in OOXML reader.
- For large multi-sheet aggregation or statistical checks, run a quick Python (`openpyxl` / `pandas`) or Node script via `bash` to compute exact column totals and verify formula cells.

## Authoring Financial & Analytical Workbooks
- Always use live Excel formulas (`=SUM(...)`, `=INDEX(..., MATCH(...))`, `=IFERROR(...)`) for derived cells instead of hardcoding pre-computed numbers.
- Formatting standards:
  - Freeze header rows, apply explicit number formats (`#,##0`, `0.0%`, `yyyy-mm-dd`), and set column widths with headroom so values never render as `###`.
  - Distinguish hardcoded assumption inputs from formula outputs consistently, and verify zero `#REF!`, `#DIV/0!`, `#VALUE!`, or `#NAME?` errors before delivering.
