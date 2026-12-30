---
name: pdf-reading
description: Read large PDFs via page-range chunks.
invoke: auto
slash: false
metadata:
  icon: book-open
  category: documents
---

# Large PDF Progressive Reading Strategy

When analyzing manuals, papers, or specifications larger than 10 pages:
1. **Start with the table of contents**: Call `read({ path: "<file>.pdf", pages: "1-5" })` first to inspect the title page, abstract, and outline/TOC alongside total page count metadata.
2. **Read targeted windows**: Jump directly to relevant sections in `5–15` page windows (e.g. `read({ path: "<file>.pdf", pages: "24-32" })`) rather than flooding the active context window with the entire document at once.
3. **Cite exact page numbers**: Record `Page N` references alongside extracted formulas, tables, or requirements so conclusions remain verifiable even after context compaction.
