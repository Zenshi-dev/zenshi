---
name: docx
description: Create, read, or edit Word (.docx) files.
invoke: auto
slash: false
metadata:
  icon: file-text
  category: documents
---

# Word Document (`.docx`) Workflow

## Reading Existing `.docx` Files
- Call `read({ path: "report.docx" })` directly — the native OOXML reader extracts paragraphs, headings, tables, headers, and footers without external dependencies.
- When editing an existing `.docx` template while preserving styles, unpack its ZIP entries (`word/document.xml`, `word/styles.xml`) into a scratch directory, modify `<w:t>` runs cleanly with valid XML escaping, and repackage with standard DEFLATE compression.

## Authoring New `.docx` Documents
- Prefer generating `.docx` programmatically via Node (`docx` package) or Python (`python-docx`) in a self-contained script inside a scratch folder, then verify the output with `read({ path: "<output>.docx" })`.
- Typography & layout standards:
  - Set explicit page margins (`1 in` / `1440 dxa`), clear heading hierarchy (`Heading 1`..`Heading 3`), and consistent body spacing (`after: 120 dxa`).
  - Use explicit column widths (`DXA`) on tables, header row shading, and subtle cell borders rather than ASCII art tables.
  - Never leave placeholder tokens (`TODO`, `Lorem ipsum`) in delivered documents.
