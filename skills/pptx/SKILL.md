---
name: pptx
description: Build, inspect, or edit slide decks (.pptx).
invoke: auto
slash: false
metadata:
  icon: presentation
  category: documents
---

# Slide Deck (`.pptx`) Workflow

## Inspecting `.pptx` Decks
- Call `read({ path: "deck.pptx" })` (or pass `pages: "1-5"` for slide ranges) to inspect slide text in presentation order directly through the built-in OOXML reader.

## Creating or Updating Presentations
- Generate `.pptx` decks programmatically via `pptxgenjs` (Node) or `python-pptx` (Python) with a 16:9 widescreen layout (`13.333 x 7.5 in`).
- Slide craft guidelines:
  - One primary takeaway per slide; headline states the conclusion rather than a generic topic noun.
  - Maintain `>= 0.5 in` outer safe margins and consistent 2-color or 3-color semantic palette (surface, primary ink, single accent).
  - VerifyZero text overlap: keep bullet lists to `<= 5` concise lines and size data tables/charts within explicit bounding boxes.
  - After writing the `.pptx`, run `read({ path: "<output>.pptx" })` to confirm every slide's extracted text order and completeness.
