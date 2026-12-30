---
name: grill-me
description: Clarify ambiguous requirements before coding.
invoke: auto
slash: true
allowedTools:
  - read
metadata:
  icon: compass
  category: planning
  command: grill-me
---

# `/grill-me` — Structured Requirements Interrogation

Use this workflow before `/plan`, `/swarm`, or large multi-file implementations whenever requirements leave key design, boundary, or verification choices unspecified.

## Phase 1: Read-First Repository Probe
1. Inspect existing repository files (`package.json`, manifests, schemas, entrypoints, tests) using read-only tools first.
2. Never ask the user facts that are already present in the codebase.
3. Record observed repository constraints so questions only target genuine ambiguity.

## Phase 2: Focused Interrogation Rounds via `ask_question`
- **Always call the `ask_question` tool** instead of dumping plain-text bullet questions in prose!
- Group **1 to 4 crisp, high-leverage multiple-choice questions per round** inside a single `ask_question` call (`questions` array, each with a concise `header` chip, clear `question`, and `2 to 4` concrete `options`).
- **Put your recommended option FIRST** in each question's `options` list (e.g., `label: "SQLite WAL (Recommended)"`) with a one-line trade-off `description` on every option so the user can accept defaults in one click or type a custom note.
- Enforce a soft limit of **5 rounds** (and honor `"defaults"`, `"skip"`, or `"go"` immediately) so interrogation converges rapidly. Only fall back to numbered prose questions if `ask_question` reports headless/unattended execution.

## 5-Dimension Completeness Checklist
Cover each dimension through repository observation, user confirmation, or explicit default assumption:
1. **Scope & Non-Goals**: What is included in this milestone vs. explicitly deferred.
2. **Interface & Data Contracts**: Input/output shapes, persistence boundaries, and compatibility rules.
3. **Failure Modes & Edge Cases**: Concurrency, idempotency, empty states, retries, and resource bounds.
4. **Security & Permissions**: Trust boundaries, validation rules, and destructive-action gates.
5. **Acceptance Criteria**: Concrete commands, tests, or observable outcomes that define done.

## Phase 3: Emit `spec-brief.md`
Once all 5 dimensions converge (or the user triggers the escape hatch), output a concise `spec-brief.md` containing:
- Objective and observed repository facts
- 5-dimension readiness table
- Confirmed decisions table (`Dimension | Decision | Rationale | Source`)
- Explicit non-goals and open assumptions
- Recommended next route: direct execution, `/plan`, or `/swarm`

For the full output template, load `references/spec-brief-template.md` on demand.
