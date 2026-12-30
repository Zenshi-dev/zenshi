---
name: plan
description: Inspect code read-only and draft a DAG plan.
invoke: auto
slash: true
allowedTools:
  - read
metadata:
  icon: map
  category: planning
  command: plan
---

# `/plan` — Read-Only Analysis & Executable DAG Specification

Use `/plan` before non-trivial code changes to separate repository investigation from implementation and make execution order, risk, and verification explicit.

## Phase 1: Strict Read-Only Analysis
- Inspect relevant files, types, interfaces, tests, and build scripts using read-only tools (`read`, `glob`, `grep`, and read-only `bash` checks) only.
- **Never edit source files or run mutating commands** during the analysis phase; mutating file and shell tools are locked while Plan Mode is active.
- Summarize exact file paths, existing invariants, and dependency edges discovered.

## Phase 2: Structured Task DAG
Break the work into discrete, verifiable task nodes forming an acyclic directed graph (DAG):
- **Unique ID & Title**: Short stable identifier (`T1`, `T2`, ...) and concrete deliverable title.
- **Explicit Dependencies (`dependsOn`)**: Reference prerequisite task IDs; validate zero cycles and zero missing references.
- **Parallel Execution Waves**: Group tasks whose dependencies are satisfied into deterministic waves so independent work can run concurrently or feed into `/swarm`.
- **File Impact Matrix**: List exact files to create or modify per task.
- **Verification Commands**: Attach exact build, typecheck, lint, or test commands to prove each task succeeded.
- **Risk & Rollback Notes**: Highlight high-risk transitions and how to revert cleanly.

## Phase 3: Present Plan via `exit_plan_mode` Approval Gate
Once your read-only analysis and structured markdown plan are ready:
1. Build a complete markdown plan containing:
   - Goal and read-only analysis findings
   - Mermaid `flowchart TD` dependency graph
   - Execution waves with file targets, verification commands, and rollback hints
   - Explicit stop conditions (when to halt and report back)
2. **Always call `exit_plan_mode({ planSummary })`** passing that structured markdown plan in `planSummary`. This saves the plan artifact under `.zenshi/plans/` and presents the interactive **Proceed** approval card to the user.
3. Only proceed with code modifications after `exit_plan_mode` returns user approval (which transitions the session out of read-only planning mode). If the user declines, stay read-only and refine the plan based on their feedback.
