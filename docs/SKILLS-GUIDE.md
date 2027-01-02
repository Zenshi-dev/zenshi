# Zenshi Skills, Progressive Disclosure & Hooks Guide

Zenshi loads skill descriptions at startup and reads instructions and references on demand.

---

## Built-In Skills

Built-in skills live under `skills/` and are explicitly registered in `BUILTIN_SKILL_NAMES` (never blind-scanned):

| Skill Directory | Slash Command | Invoke Mode | Purpose |
| --- | --- | --- | --- |
| `grill-me` | `/grill-me` | `auto` | Structured requirements interrogation (`GrillMeSession`) turning ambiguous asks into a concise decision brief before coding |
| `swarm` | `/swarm` | `user-only` | Multi-agent parallel coordination using a shared message board and isolated git worktrees |
| `zenshi-ui-craft` | `/ui-craft` | `auto` | 4-layer anti-slop UI engineering harness: DTCG `tokens.json`, 6 archetypes, 7 layout primitives, 20-rule linter gate, and optional 3-viewport Playwright audit |
| `plan` | `/plan` | `auto` | Strict read-only codebase exploration (`PlanSession` + `assertPlanReadOnlyTool`) producing a validated DAG task plan (`validatePlanDag`) |
| `workflow` | `/workflow` | `auto` | Deterministic multi-stage fan-out and fan-in agent orchestration pipelines |
| `theme` | `/theme` | `auto` | JSONC theme design and WCAG 2.2 AA contrast validation |
| `plugin-dev` | `/plugin` | `user-only` | Scaffolding, manifest validation, testing, and `.lpkg` packaging for local and registry plugins |
| [`zenshi-development`](../skills/zenshi-development/SKILL.md) | — | `auto` | Read-only [plugin workflow](PLUGIN-DEVELOPMENT.md) and [command example with an offline test](../skills/zenshi-development/references/command.md) |
| `goal` | `/goal` | `user-only` | Run a goal loop with verification |
| `docx`, `pptx`, `xlsx` | — | `auto` | Create and edit documents, presentations and spreadsheets |
| `pdf`, `pdf-reading` | — | `auto` | Create, inspect or read PDFs in page ranges |
| `draft-design-system` | — | `auto` | Draft a design system |
| `generative-ui` | `/ui` | `auto` | Self-contained sandboxed HTML micro-widgets synchronized to active design tokens |
| `learn-memory` | `/learn` (alias `/memory`) | `auto` | Cross-session memory curation and durable repository rules gated by `MemoryCurationGate` with unified diff preview and explicit user confirmation |

---

## 4-Layer Progressive Disclosure Architecture

Rather than dumping every skill manual into turn 1, `@zenshi/skills` enforces strict layered loading so the base system prompt + core tools + skill catalog stays under `1,000` tokens (`COMBINED_BASE_TOKEN_LIMIT`):

| Layer | Loaded When | Budget / Guarantee | Contents |
| --- | --- | --- | --- |
| **Layer 0 — Core Kernel** | Always (prefix-cached) | `~615` tokens (`CORE_BASE_PROMPT_TOKENS`) | `BASE_SYSTEM_PROMPT` + 4 core primitive tool schemas (`read`, `write`, `edit`, `bash`) |
| **Layer 1 — Skill Index** | Always (compact catalog) | Layer 0 + Layer 1 `< 1,000` tokens | Frontmatter `name` + concise one-line `description` + slash command metadata (`renderSkillIndex()`) |
| **Layer 2 — Skill Body** | On slash command or auto-match | `<= 2,000` tokens recommended (`DEFAULT_SKILL_BODY_TOKEN_LIMIT`) | Active `SKILL.md` workflow instructions injected for the current turn |
| **Layer 3 — Targeted References** | On demand during active step | Loaded per sub-task only | Deep specs inside `skills/<name>/references/*.md` (for example `archetypes.md`, `tokens-schema.md`, `anti-patterns.md`) |

Supplementary executable tooling (validators, linters, audit scripts) runs as tools or commands outside the prompt context so zero source boilerplate consumes context tokens.

### 5-Level Discovery Priority & Rule Budgeting

`discoverSkillsAndRules()` resolves skills and repository rule files deterministically from highest to lowest precedence (recording overrides cleanly in `OverriddenSkillRecord`):

1. Starting at the working directory, check `.zenshi/skills/` then `.agents/skills/` at each level through the Git root. Without a repository, check only the working directory. Project rules come from `.zenshi/rules/` and root instruction files.
2. Project `.zenshi/skills.json` entries, nearest first.
3. User `~/.zenshi/skills/` then `~/.agents/skills/`. User rules come from `~/.zenshi/`.
4. Built-in skills (`BUILTIN_SKILL_NAMES`).
5. Global `~/.zenshi/skills.json` and managed extension entries.

Each root accepts `<name>/SKILL.md` or a direct `SKILL.md`. Links to the same file count once. Settings → Skills shows shared project and user skills separately. Disabling one leaves the files in place and lets the next enabled copy with the same name take precedence. Edit shared skills in their source directory.

Repository rule files are individually capped at `24 KB` on clean line boundaries (`DEFAULT_RULE_FILE_MAX_BYTES = 24_000`) and globally budgeted at `20,000` tokens (`DEFAULT_GLOBAL_RULES_TOKEN_BUDGET`). Rules beyond the inline budget automatically downgrade to lightweight path pointers (`PointerBudgetedRule`) so the agent can `read` them only when relevant.

---

## Authoring a Custom Skill

Create a directory containing `SKILL.md` inside `<repo>/.zenshi/skills/<skill-name>/` (project-scoped) or `~/.zenshi/skills/<skill-name>/` (user-scoped):

```markdown
---
name: api-review
description: Audit HTTP route handlers for auth, validation, and idempotency gaps.
invoke: auto
slash: true
allowedTools:
  - read
metadata:
  category: security
  command: api-review
---

# API Route Review

1. Read changed route handlers and schema definitions first.
2. Check authentication middleware, input validation, and error status mapping.
3. Report findings grouped by severity with exact file paths and line ranges.
```

**Frontmatter tips:**
- Keep `description` to one crisp sentence (it appears in Layer 1 on every session).
- Use `invoke: user-only` for high-impact workflows that should only run when explicitly invoked by slash command.
- Keep heavy templates or long checklists in `references/*.md` and link to them from `SKILL.md` so Layer 2 stays compact.

---

## Authoring Lifecycle Hooks

`@zenshi/skills`'s `HookRunner` dispatches external command hooks across 6 lifecycle events:

- `SessionStart`
- `PreToolUse` (supports regex `matcher` against `toolName`)
- `PostToolUse` (supports regex `matcher` against `toolName`)
- `PreInvocation`
- `PostInvocation`
- `Stop`

### Example `hooks.json`

```json
{
  "PreToolUse": [
    {
      "matcher": "^bash$",
      "hooks": [
        {
          "type": "command",
          "command": "node",
          "args": ["./scripts/guard-shell.mjs"],
          "timeoutMs": 3000,
          "failMode": "fail-closed"
        }
      ]
    }
  ],
  "PostToolUse": [
    {
      "matcher": "^(write|edit)$",
      "hooks": [
        {
          "type": "command",
          "command": "node",
          "args": ["./scripts/post-edit-check.mjs"],
          "timeoutMs": 5000,
          "failMode": "fail-open"
        }
      ]
    }
  ]
}
```

### Hook Stdin / Stdout Contract & Trust Levels

- **Stdin JSON (`HookStdinPayload`):** Receives `event`, `sessionId`, `cwd`, `timestamp`, plus optional `toolName`, `toolInput`, `toolOutput`, `toolError`, `skillName`, `stopReason`, and `turnNumber`.
- **Stdout JSON (`HookStdoutResponse`):** Returns optional `decision` (`"allow"`, `"deny"`, `"block"`, `"continue"`, `"stop"`), `reason`, `additionalContext`, `updatedToolInput`, or `continuePrompt`.
- **Trust & Fail Mode (`resolveHookFailMode`):** Hooks carry a `trustLevel` (`"user"`, `"workspace"`, `"policy"`, `"security"`). Policy and security hooks default to `fail-closed` so errors or timeouts never silently bypass protection; user/workspace hooks default to `fail-open` unless `failMode: "fail-closed"` is explicitly set.
