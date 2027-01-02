import type { SessionDetail, SessionSummary } from "./contracts.js";

/** Empty after a rollback, a custom route, or a pending task is not a new chat. */
export function isPristineBlank(s: SessionSummary): boolean {
  return s.title === "New Conversation" && s.status === "idle" && !s.archived && !s.pinned &&
    !s.hasSessionActivity && s.messageCount === 0 && s.unreadCount === 0 &&
    s.leafId === null && s.branchCount === 1 && s.lastPromptAt == null &&
    s.contextUsedTokens === 0 && s.estimatedCostUsd === 0 && s.groupSource !== "session" &&
    !s.subagentModel && !s.swarmModel && !s.subagentReasoningEffort;
}

export function hasBlankContent(detail: SessionDetail): boolean {
  return detail.messages.length === 0 && detail.queuedTurns.length === 0 &&
    detail.branches.length === 1 && detail.branches[0]?.branchId === "main" &&
    detail.branches[0].leafId === "root" && detail.branches[0].messageCount === 0;
}

function workspaceKey(projectId: string, cwd: string): string {
  return JSON.stringify([projectId, cwd]);
}

/** Prefer the open blank, then the most recent one. Keep all stored records intact. */
function workspaceBlanks(
  sessions: readonly SessionSummary[],
  activeId: string | null,
  protectedIds: ReadonlySet<string>,
): Map<string, SessionSummary> {
  const blanks = new Map<string, SessionSummary>();
  for (const s of sessions) {
    if (!isPristineBlank(s) || protectedIds.has(s.id)) continue;
    const key = workspaceKey(s.projectId, s.cwd);
    const current = blanks.get(key);
    if (!current || s.id === activeId || (current.id !== activeId && s.updatedAt > current.updatedAt)) {
      blanks.set(key, s);
    }
  }
  return blanks;
}

export function findWorkspaceBlank(
  records: Iterable<SessionDetail>,
  projectId: string,
  cwd: string,
  activeId: string | null,
  protectedIds: ReadonlySet<string>,
): SessionSummary | undefined {
  const candidates: SessionSummary[] = [];
  for (const record of records) {
    const s = record.summary;
    if (s.projectId === projectId && s.cwd === cwd && hasBlankContent(record)) candidates.push(s);
  }
  return workspaceBlanks(candidates, activeId, protectedIds).get(workspaceKey(projectId, cwd));
}

export function collapseBlankSessions(
  sessions: readonly SessionSummary[],
  activeId: string | null,
  protectedIds: ReadonlySet<string>,
): readonly SessionSummary[] {
  const blanks = workspaceBlanks(sessions, activeId, protectedIds);
  return sessions.filter((s) => protectedIds.has(s.id) || !isPristineBlank(s) ||
    blanks.get(workspaceKey(s.projectId, s.cwd)) === s);
}
