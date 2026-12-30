---
name: pdf
description: Generate, merge, or inspect PDF files.
invoke: auto
slash: false
metadata:
  icon: file
  category: documents
---

# PDF Authoring & Manipulation Workflow

## Reading & Auditing PDFs
- Use `read({ path: "spec.pdf", pages: "1-5" })` to extract page-indexed text directly without external binaries.
- For scanned image-only PDFs where text streams are empty, render target pages to PNG via Python (`pypdfium2` / `pdf2image`) or `pdftoppm` and inspect the rendered page image with `read`.

## Generating, Merging & Filling PDFs
- **Programmatic generation**: Use `reportlab` / `weasyprint` (Python) or `pdf-lib` / Chromium print-to-PDF (Node) with explicit page breaks, running page numbers, and embedded UTF-8/CJK-capable fonts.
- **Merging, splitting & forms**: Use `pypdf` or `pdf-lib` to slice page ranges, stamp watermarks, or populate AcroForm fields cleanly without flattening unless requested.
- Always re-read the generated output (`read({ path: "<output>.pdf", pages: "1-3" })`) to verify pagination and encoding.
