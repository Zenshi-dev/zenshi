---
name: goal
description: Autonomous loop iterating until goal checks pass.
invoke: user-only
slash: true
allowedTools:
  - read
  - write
  - edit
  - bash
  - glob
  - grep
  - web_search
  - code_search
  - web_fetch
  - invoke_subagent
  - browser
metadata:
  icon: target
  category: orchestration
  command: goal
---

# `/goal` — Autonomous Long-Horizon Verification Loop

Use `/goal` when the user wants thorough, end-to-end execution that does not stop at partial drafts or unverified edits, continuing autonomously until every acceptance criterion is proven green.

## Phase 1: Measurable Acceptance Contract
Before modifying files, derive an explicit checklist of machine-verifiable exit gates from the user's goal:
1. **Functional Deliverables**: Every required file, API, UI behavior, and edge case.
2. **Verification Gates**: Exact build, typecheck, linter, unit/integration test, or browser visual inspection commands that prove completion.
3. **Hard Blockers**: Stop early ONLY if blocked by missing external credentials, destructive actions requiring human approval, or ambiguous requirements (use `ask_question` once up front if genuinely ambiguous).

## Phase 2: Iterative Execute -> Verify -> Self-Heal Loop
Repeat until **100% of Verification Gates exit 0**:
1. **Parallel Research**: Use `explore` subagents, `glob`, `grep`, `code_search`, or `web_search` in parallel to gather ground-truth evidence without guessing APIs.
2. **Surgical Implementation**: Batch multi-hunk edits cleanly; avoid placeholder stubs or `TODO` markers.
3. **Live Gate Execution**: Run the full build, typecheck, test suite, and (for web UI) built-in `browser` visual inspection.
4. **Root-Cause Self-Healing**: When any test, typecheck, or runtime probe fails, diagnose from first principles, fix the root cause, and re-run the entire gate suite. Never declare completion while a failing gate remains.

## Phase 3: Evidence-Backed Completion Report
Conclude only after every gate passes cleanly, reporting:
- Exact files created or modified
- Real command and test pass outputs proving each acceptance criterion
- Any residual operational notes
