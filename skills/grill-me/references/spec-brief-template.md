# Spec Brief Template

```markdown
# Spec Brief: <Feature or Change Title>

## Objective
<One concise paragraph describing the user-facing goal.>

## 5-Dimension Readiness Checklist
| Dimension | Status |
| :--- | :--- |
| Scope & Non-Goals | `confirmed-by-user` |
| Interface & Data Contracts | `confirmed-by-user` |
| Failure Modes & Edge Cases | `assumed-default` |
| Security & Permissions | `covered-by-scan` |
| Acceptance Criteria | `confirmed-by-user` |

## Repository Facts (Read-First Scan)
- `<path>`: <Observed constraint or convention>

## Confirmed Decisions
| Dimension | Decision | Rationale | Source |
| :--- | :--- | :--- | :--- |
| Scope | <Decision> | <Trade-off> | `user` |

## Non-Goals
- <Explicitly deferred item>

## Assumptions & Defaults
- <Recorded assumption when user accepted default or skipped>

## Recommended Next Step
- Proceed via `/plan` (or `/swarm` / direct execution).
```
