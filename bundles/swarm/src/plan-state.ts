import fsp from "node:fs/promises";
import path from "node:path";
import { atomicWriteUtf8, withPathQueue } from "./fs-utils.js";

export type PlanTaskStatus = "pending" | "in_progress" | "done" | "blocked";

export interface PlanGoal {
  readonly title: string;
  readonly line: string;
}

export interface PlanTask {
  readonly id: string;
  readonly title: string;
  readonly owner?: string;
  readonly summary?: string;
  readonly status?: PlanTaskStatus;
  readonly seq?: number;
}

export interface PlanThread {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly tasks: readonly PlanTask[];
  readonly members?: readonly string[];
}

export interface PlanScreenshot {
  readonly path: string;
  readonly caption: string;
  readonly agent: string;
  readonly ts: string;
}

export interface SwarmPlanState {
  readonly schemaVersion: 1;
  readonly sessionId?: string;
  readonly updatedAt: string;
  readonly goal: PlanGoal;
  readonly tasks: readonly PlanTask[];
  readonly threads: readonly PlanThread[];
  readonly screenshots: readonly PlanScreenshot[];
}

export interface SavePlanInput {
  readonly goal: PlanGoal;
  readonly tasks: readonly PlanTask[];
  readonly threads: readonly PlanThread[];
  readonly screenshots?: readonly PlanScreenshot[];
}

export interface AddScreenshotInput {
  readonly path: string;
  readonly caption: string;
  readonly agent: string;
  readonly ts?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlanTaskStatus(value: unknown): value is PlanTaskStatus {
  return (
    value === "pending" ||
    value === "in_progress" ||
    value === "done" ||
    value === "blocked"
  );
}

function validatePlanTask(raw: unknown, context: string): PlanTask {
  if (!isRecord(raw)) {
    throw new Error(`${context}: expected task object.`);
  }
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
    throw new Error(`${context}: task.id must be a non-empty string.`);
  }
  if (typeof raw.title !== "string" || raw.title.trim().length === 0) {
    throw new Error(`${context}: task.title must be a non-empty string.`);
  }
  if (raw.status !== undefined && !isPlanTaskStatus(raw.status)) {
    throw new Error(`${context}: invalid task.status "${String(raw.status)}".`);
  }
  if (raw.seq !== undefined && (typeof raw.seq !== "number" || !Number.isInteger(raw.seq))) {
    throw new Error(`${context}: task.seq must be an integer.`);
  }

  return {
    id: raw.id,
    title: raw.title,
    ...(typeof raw.owner === "string" ? { owner: raw.owner } : {}),
    ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}),
    ...(raw.status !== undefined ? { status: raw.status } : {}),
    ...(raw.seq !== undefined ? { seq: raw.seq } : {}),
  };
}

function validatePlanThread(raw: unknown, index: number): PlanThread {
  const ctx = `threads[${index}]`;
  if (!isRecord(raw)) {
    throw new Error(`${ctx}: expected thread object.`);
  }
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
    throw new Error(`${ctx}: thread.id must be a non-empty string.`);
  }
  if (typeof raw.title !== "string" || raw.title.trim().length === 0) {
    throw new Error(`${ctx}: thread.title must be a non-empty string.`);
  }
  if (typeof raw.goal !== "string") {
    throw new Error(`${ctx}: thread.goal must be a string.`);
  }
  if (!Array.isArray(raw.tasks)) {
    throw new Error(`${ctx}: thread.tasks must be an array.`);
  }
  const tasks = raw.tasks.map((task, idx) => validatePlanTask(task, `${ctx}.tasks[${idx}]`));
  const members =
    Array.isArray(raw.members) && raw.members.every((m) => typeof m === "string")
      ? [...raw.members]
      : undefined;

  return {
    id: raw.id,
    title: raw.title,
    goal: raw.goal,
    tasks,
    ...(members !== undefined ? { members } : {}),
  };
}

function validatePlanScreenshot(raw: unknown, index: number): PlanScreenshot {
  const ctx = `screenshots[${index}]`;
  if (!isRecord(raw)) {
    throw new Error(`${ctx}: expected screenshot object.`);
  }
  if (
    typeof raw.path !== "string" ||
    typeof raw.caption !== "string" ||
    typeof raw.agent !== "string" ||
    typeof raw.ts !== "string"
  ) {
    throw new Error(`${ctx}: screenshot requires string path, caption, agent, and ts.`);
  }
  return {
    path: raw.path,
    caption: raw.caption,
    agent: raw.agent,
    ts: raw.ts,
  };
}

/**
 * Strictly validate an untrusted JSON payload against the `plan.json` Overview schema.
 */
export function validatePlanState(raw: unknown): SwarmPlanState {
  if (!isRecord(raw)) {
    throw new Error("plan.json root must be an object.");
  }
  if (!isRecord(raw.goal)) {
    throw new Error("plan.json requires a goal object.");
  }
  if (typeof raw.goal.title !== "string" || typeof raw.goal.line !== "string") {
    throw new Error("plan.json goal requires string title and line.");
  }
  if (!Array.isArray(raw.tasks)) {
    throw new Error("plan.json tasks must be an array.");
  }
  if (!Array.isArray(raw.threads)) {
    throw new Error("plan.json threads must be an array.");
  }
  if (!Array.isArray(raw.screenshots)) {
    throw new Error("plan.json screenshots must be an array.");
  }

  return {
    schemaVersion: 1,
    ...(typeof raw.sessionId === "string" && raw.sessionId.trim().length > 0
      ? { sessionId: raw.sessionId }
      : {}),
    updatedAt:
      typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    goal: {
      title: raw.goal.title,
      line: raw.goal.line,
    },
    tasks: raw.tasks.map((task, idx) => validatePlanTask(task, `tasks[${idx}]`)),
    threads: raw.threads.map((thread, idx) => validatePlanThread(thread, idx)),
    screenshots: raw.screenshots.map((shot, idx) => validatePlanScreenshot(shot, idx)),
  };
}

export function createEmptyPlanState(
  goal: PlanGoal = { title: "", line: "" },
  sessionId?: string,
): SwarmPlanState {
  return {
    schemaVersion: 1,
    ...(sessionId !== undefined ? { sessionId } : {}),
    updatedAt: new Date().toISOString(),
    goal,
    tasks: [],
    threads: [],
    screenshots: [],
  };
}

/**
 * Atomic JSON-backed store for `plan.json` — the read-only data truth consumed
 * by Desktop's Swarm Overview pane (`goal`, `tasks`, `threads`, `screenshots`).
 */
export class PlanStateStore {
  public readonly filePath: string;

  public constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  private async readUnlocked(): Promise<SwarmPlanState | undefined> {
    let raw: string;
    try {
      raw = await fsp.readFile(this.filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        return undefined;
      }
      throw err;
    }
    return validatePlanState(JSON.parse(raw));
  }

  private async writeUnlocked(plan: SwarmPlanState): Promise<void> {
    await atomicWriteUtf8(this.filePath, `${JSON.stringify(plan, null, 2)}\n`);
  }

  public async init(initialGoal?: PlanGoal, sessionId?: string): Promise<SwarmPlanState> {
    return await withPathQueue(this.filePath, async () => {
      const existing = await this.readUnlocked();
      if (existing !== undefined) {
        if (existing.sessionId && sessionId && existing.sessionId !== sessionId) {
          throw new Error("Swarm plan belongs to a different session.");
        }
        if (sessionId !== undefined && sessionId !== existing.sessionId) {
          const updated: SwarmPlanState = {
            ...existing,
            sessionId,
            updatedAt: new Date().toISOString(),
          };
          await this.writeUnlocked(updated);
          return updated;
        }
        return existing;
      }
      const created = createEmptyPlanState(initialGoal, sessionId);
      await this.writeUnlocked(created);
      return created;
    });
  }

  public async load(): Promise<SwarmPlanState> {
    return (await this.readUnlocked()) ?? createEmptyPlanState();
  }

  public async readSnapshot(): Promise<SwarmPlanState> {
    return await this.load();
  }

  public async save(input: SavePlanInput): Promise<SwarmPlanState> {
    return await withPathQueue(this.filePath, async () => {
      const existing = await this.readUnlocked();
      const candidate: SwarmPlanState = validatePlanState({
        schemaVersion: 1,
        ...(existing?.sessionId !== undefined ? { sessionId: existing.sessionId } : {}),
        updatedAt: new Date().toISOString(),
        goal: input.goal,
        tasks: input.tasks,
        threads: input.threads,
        screenshots: input.screenshots ?? existing?.screenshots ?? [],
      });
      await this.writeUnlocked(candidate);
      return candidate;
    });
  }

  public async setGoal(goal: PlanGoal): Promise<SwarmPlanState> {
    return await withPathQueue(this.filePath, async () => {
      const current = (await this.readUnlocked()) ?? createEmptyPlanState(goal);
      const next: SwarmPlanState = {
        ...current,
        goal: { title: goal.title, line: goal.line },
        updatedAt: new Date().toISOString(),
      };
      await this.writeUnlocked(next);
      return next;
    });
  }

  public async upsertTask(task: PlanTask): Promise<SwarmPlanState> {
    const validated = validatePlanTask(task, "upsertTask");
    return await withPathQueue(this.filePath, async () => {
      const current = (await this.readUnlocked()) ?? createEmptyPlanState();
      const idx = current.tasks.findIndex((t) => t.id === validated.id);
      const tasks =
        idx >= 0
          ? current.tasks.map((t, i) => (i === idx ? validated : t))
          : [...current.tasks, validated];
      const next: SwarmPlanState = {
        ...current,
        tasks,
        updatedAt: new Date().toISOString(),
      };
      await this.writeUnlocked(next);
      return next;
    });
  }

  public async upsertThread(thread: PlanThread): Promise<SwarmPlanState> {
    const validated = validatePlanThread(thread, 0);
    return await withPathQueue(this.filePath, async () => {
      const current = (await this.readUnlocked()) ?? createEmptyPlanState();
      const idx = current.threads.findIndex((t) => t.id === validated.id);
      const threads =
        idx >= 0
          ? current.threads.map((t, i) => (i === idx ? validated : t))
          : [...current.threads, validated];
      const next: SwarmPlanState = {
        ...current,
        threads,
        updatedAt: new Date().toISOString(),
      };
      await this.writeUnlocked(next);
      return next;
    });
  }

  public async addScreenshot(input: AddScreenshotInput): Promise<SwarmPlanState> {
    const validated = validatePlanScreenshot(
      {
        path: input.path,
        caption: input.caption,
        agent: input.agent,
        ts: input.ts ?? new Date().toISOString(),
      },
      0,
    );
    return await withPathQueue(this.filePath, async () => {
      const current = (await this.readUnlocked()) ?? createEmptyPlanState();
      const next: SwarmPlanState = {
        ...current,
        screenshots: [...current.screenshots, validated],
        updatedAt: new Date().toISOString(),
      };
      await this.writeUnlocked(next);
      return next;
    });
  }
}
