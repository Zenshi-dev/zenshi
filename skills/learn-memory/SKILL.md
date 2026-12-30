---
name: learn-memory
description: Save confirmed user memories and repo rules.
invoke: auto
slash: true
allowedTools:
  - read
  - write
  - edit
metadata:
  icon: bookmark
  category: knowledge
  command: learn
  aliases: memory
---

# `/learn` & `/memory` — User-Confirmed Memory & Rule Curation

Use `/learn` or `/memory` to distill verified debugging lessons, recurring repository conventions, or cross-session user preferences into clean, auditable rules or memory records.

## Mandatory Explicit Confirmation Diff Gate
**Never persist memories or repository rules silently.** Every proposed write MUST follow this four-step gate:
1. **Distill**: Extract concise, reusable guidance backed by concrete provenance (file path, error resolved, or explicit user preference). Exclude one-off noise or transient task state.
2. **Choose Scope**:
   - `project-rule`: Durable repository conventions stored in `.zenshi/rules/*.md` (team-shareable, versioned with code).
   - `session-memory` / `user-memory`: Cross-session preferences or local workflow notes with optional `expiresAt` timestamp.
3. **Present Diff Preview**: Show the exact unified diff (`before` vs `after`), target file path, summary, provenance, and expiration policy.
4. **Wait for Explicit User Confirmation**: Persist atomically ONLY after the user approves (or edits and approves) the diff. If rejected, discard cleanly with zero file writes.

## Quality & Hygiene Rules
- Keep each rule atomic, testable, and concise so rules remain well within the 24 KB per-file limit and global rules token budget.
- Update or supersede stale entries instead of appending conflicting duplicates.
- Never store credentials, API keys, tokens, or private personal secrets in rules or memory files.
- Prune expired memories cleanly when curating existing records.
