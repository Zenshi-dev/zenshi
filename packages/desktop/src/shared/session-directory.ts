import type { ProjectWorkspace, QuickEntryTarget, SessionSummary } from "./contracts.js";

type SessionDirectory = Pick<SessionSummary, "cwd" | "scratch">;

/** A selected sidebar project cannot change the directory of an existing chat. */
export function conversationProject(
  projects: readonly ProjectWorkspace[], session: SessionSummary | undefined, selectedId: string | null,
): ProjectWorkspace | null {
  const id = session ? session.projectId : selectedId;
  return id ? projects.find((project) => project.id === id && (!session || project.path === session.cwd)) ?? null : null;
}

export function quickEntryTarget(projects: readonly ProjectWorkspace[], session?: SessionSummary): QuickEntryTarget | null {
  if (!session) return null;
  const project = conversationProject(projects, session, null);
  const scratch = !session.projectId && session.scratch?.cwd === session.cwd;
  return { sessionId: session.id, projectId: session.projectId, cwd: session.cwd,
    label: project?.name || (scratch ? "Scratch" : session.cwd.split(/[\\/]/).filter(Boolean).at(-1) || session.cwd),
    available: !session.projectId || !!project };
}

export function isCurrentTarget(target: QuickEntryTarget, expected?: QuickEntryTarget): boolean {
  return target.available && (!expected || (expected.available && expected.sessionId === target.sessionId &&
    expected.projectId === target.projectId && expected.cwd === target.cwd));
}

type AllocateScratch = () => NonNullable<SessionSummary["scratch"]>;

/** A project or explicit directory takes precedence without losing the chat's own Scratch folder. */
export function sessionDirectory(
  cwd: string | undefined,
  allocate: AllocateScratch,
  previous?: SessionSummary,
): SessionDirectory {
  if (cwd !== undefined) return { cwd, scratch: previous?.scratch ?? null };
  const scratch = previous?.scratch ?? allocate();
  return { cwd: scratch.cwd, scratch };
}

export function duplicateDirectory(source: SessionSummary, allocate: AllocateScratch): SessionDirectory {
  // Older non-project summaries have no provenance. Leave the original in place and isolate the copy.
  const keepCwd = source.projectId || source.scratch === null || (source.scratch && source.scratch.cwd !== source.cwd);
  return sessionDirectory(keepCwd ? source.cwd : undefined, allocate);
}
