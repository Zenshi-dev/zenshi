import type { SessionDetail, SessionSummary } from "./contracts.js";
import { hasBlankContent } from "./blank-session.js";

export interface ArchiveDeletion {
  readonly projectId: string;
  readonly cwd: string;
  readonly emptyOnly: boolean;
  readonly selected: readonly Pick<SessionSummary, "id" | "updatedAt" | "messageCount" | "title">[];
}

export interface ArchiveDeletionResult {
  readonly deleted: readonly string[];
  readonly persistenceFailed?: boolean;
}

export function archiveSelectable(session: SessionSummary, emptyOnly: boolean): boolean {
  return session.archived === true && session.status !== "working" && session.status !== "waiting" &&
    (!emptyOnly || (session.messageCount === 0 && !session.hasSessionActivity && session.lastPromptAt == null &&
      session.branchCount === 1 && session.leafId == null));
}

interface ArchiveRecord extends SessionDetail {
  readonly activeRunToken?: string;
  readonly activeAssistantMsgId?: string;
  readonly compacting?: boolean;
  readonly activeGoal?: boolean;
  readonly hasPeerHistory?: boolean;
}

// Resolve each confirmed ID again immediately before removal. Never expand a selection at commit time.
export function deleteArchived(
  request: ArchiveDeletion,
  sessions: ReadonlyMap<string, ArchiveRecord>,
  protectedIds: ReadonlySet<string>,
  remove: (id: string) => boolean,
): ArchiveDeletionResult {
  const deleted: string[] = [];
  const seen = new Set<string>();
  for (const expected of request.selected) {
    const { id } = expected;
    if (seen.has(id) || protectedIds.has(id)) continue;
    seen.add(id);
    const record = sessions.get(id);
    if (!record || record.activeRunToken || record.activeAssistantMsgId || record.activeGoal ||
      record.compacting || record.queuedTurns.length) continue;
    const { summary } = record;
    if (!archiveSelectable(summary, request.emptyOnly) || summary.id !== id ||
      summary.projectId !== request.projectId || summary.cwd !== request.cwd ||
      summary.updatedAt !== expected.updatedAt || summary.messageCount !== expected.messageCount ||
      summary.title !== expected.title) continue;
    if (request.emptyOnly && (record.hasPeerHistory || !hasBlankContent(record))) continue;
    try {
      if (remove(id)) deleted.push(id);
    } catch {
      // Keep failed rows visible and continue with the rest of the confirmed selection.
    }
  }
  return { deleted };
}
