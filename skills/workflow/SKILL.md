---
name: workflow
description: Run multi-stage fan-out/fan-in agent pipelines.
invoke: auto
slash: true
allowedTools:
  - read
  - write
  - bash
metadata:
  icon: git-branch
  category: orchestration
  command: workflow
---

# `/workflow` — Deterministic Fan-Out / Fan-In Pipeline Orchestration

Use `/workflow` when a task naturally decomposes into repeatable, script-driven stages—such as fanning out analysis across many modules, chaining specialized stages in a pipeline, and aggregating validated structured outputs.

## When to Choose `/workflow` vs. `/swarm`
- Choose **`/workflow`** when orchestration is deterministic code: fixed stages, parallel fan-out over an explicit list of targets, typed JSON contracts between stages, and deterministic fan-in aggregation.
- Choose **`/swarm`** when peers need open-ended asynchronous collaboration over a shared message board.

## Core Pipeline Patterns
1. **Fan-Out (`parallel`)**: Map independent items (files, packages, audit angles, test suites) across bounded concurrent workers with isolated inputs.
2. **Staged Pipeline (`pipeline` / `phase`)**: Feed verified output artifacts from Stage N directly into Stage N+1 with explicit stage boundaries.
3. **Fan-In Aggregation**: Collect per-item results deterministically, sort by stable keys, cross-check invariants, and emit a consolidated report.

## Engineering Guardrails
- **Strict JSON Handoffs**: Validate every stage output against an explicit schema before passing it downstream.
- **Bounded Concurrency & Timeouts**: Cap simultaneous workers and enforce per-step timeouts so one stalled item cannot hang the pipeline.
- **Idempotent Artifacts**: Write intermediate stage outputs to deterministic scratch paths so interrupted pipelines can inspect or resume cleanly.
- **Fail-Fast vs. Partial Collection**: Declare explicitly whether a stage aborts on first error or collects per-item failures into the final summary.
- **Zero Side-Effect Leakage**: Keep read-only audit stages strictly isolated from mutating repair stages.
