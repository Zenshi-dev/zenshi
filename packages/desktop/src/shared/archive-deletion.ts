import type { SessionDetail, SessionSummary } from "./contracts.js";
import { hasBlankContent, isPristineBlank, isSidebarBlank } from "./blank-session.js";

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

export interface ConversationBatch extends ArchiveDeletion {
  readonly action: "archive" | "delete";
  readonly archived: boolean;
  readonly scratchRoot?: string;
  readonly selected: readonly SessionSummary[];
}

// New Scratch conversations have independent directories but share one management scope.
// Explicit directories, legacy rows and projects remain scoped to their exact path.
export function managedScratchRoot(s: SessionSummary): string | undefined {
  return !s.projectId && s.scratch?.cwd === s.cwd && s.scratch.root ? s.scratch.root : undefined;
}

export interface ConversationBatchResult extends ArchiveDeletionResult {
  readonly archived?: readonly string[];
}

/** Pin, archive and route changes need not bump updatedAt. Scratch metadata is cloned over IPC. */
export function sameConversation(current: SessionSummary | undefined, expected: SessionSummary): boolean {
  if (!current) return false;
  const keys = new Set([...Object.keys(current), ...Object.keys(expected)] as (keyof SessionSummary)[]);
  for (const key of keys) {
    if (current[key] === expected[key]) continue;
    if (key === "scratch" && current.scratch && expected.scratch &&
        current.scratch.root === expected.scratch.root && current.scratch.cwd === expected.scratch.cwd) continue;
    return false;
  }
  return true;
}

export function conversationSelectable(
  s: SessionSummary, archived: boolean, emptyOnly: boolean, inheritedGroupId?: string,
): boolean {
  if (Boolean(s.archived) !== archived || s.pinned || s.status === "working" || s.status === "waiting") return false;
  if (!emptyOnly) return true;
  const row = archived ? { ...s, archived: false } : s;
  // A confirmed selection can include old root sentinels and previously inherited
  // routes. Without a trusted project default keep the strict compatibility rule.
  if (inheritedGroupId) return isSidebarBlank(row, inheritedGroupId);
  return isPristineBlank(row) && (s.cacheHitRatePct ?? 0) === 0 &&
    (s.groupSource === "inherited" || !s.groupId?.startsWith("model/"));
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

function inUse(record: ArchiveRecord): boolean {
  return Boolean(record.activeRunToken || record.activeAssistantMsgId || record.activeGoal ||
    record.compacting || record.queuedTurns.length || record.summary.status === "working" || record.summary.status === "waiting");
}

export function canDeleteConfirmed(record: ArchiveRecord | undefined, expected: SessionSummary): boolean {
  return !!record && !inUse(record) && sameConversation(record.summary, expected);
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
    if (!record || inUse(record)) continue;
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

/** Both actions use an immutable workspace selection. Never convert an archive into a delete. */
export function manageConversations(
  request: ConversationBatch,
  sessions: ReadonlyMap<string, ArchiveRecord>,
  protectedIds: ReadonlySet<string>,
  remove: (id: string) => boolean,
  archive: (id: string) => boolean,
  inheritedGroupId?: string,
): ConversationBatchResult {
  const { action, archived, emptyOnly, selected, projectId, cwd } = request;
  if ((action !== "delete" && action !== "archive") || (archived && action === "archive") ||
      typeof archived !== "boolean" || typeof emptyOnly !== "boolean") return { deleted: [] };
  const root = request.scratchRoot;
  if (root !== undefined && (typeof root !== "string" || !root || projectId ||
      !selected[0] || selected[0].cwd !== cwd || managedScratchRoot(selected[0]) !== root)) return { deleted: [] };
  const confirmed = new Map(selected.map((s) => [s.id, s]));
  const apply = (id: string) => {
    const record = sessions.get(id);
    const expected = confirmed.get(id);
    if (!record || !expected || protectedIds.has(id) || !canDeleteConfirmed(record, expected)) return false;
    const { summary } = record;
    const inScope = root === undefined ? summary.cwd === cwd : managedScratchRoot(summary) === root;
    if (summary.id !== id || summary.projectId !== projectId || !inScope ||
        !conversationSelectable(summary, archived, emptyOnly, inheritedGroupId)) return false;
    if (emptyOnly && (record.hasPeerHistory || !hasBlankContent(record))) return false;
    return action === "archive" ? archive(id) : remove(id);
  };
  const changed: string[] = [];
  for (const id of confirmed.keys()) {
    try {
      if (apply(id)) changed.push(id);
    } catch {
      // Keep failed rows available for retry.
    }
  }
  return action === "archive" ? { archived: changed, deleted: [] } : { deleted: changed };
}
