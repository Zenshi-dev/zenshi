import fsp from "node:fs/promises";
import path from "node:path";
import { atomicWriteUtf8, withPathQueue } from "./fs-utils.js";

export type TaskSchedule =
  | { readonly kind: "cron"; readonly expression: string; readonly utc?: boolean }
  | { readonly kind: "once"; readonly runAt: string };

export type TaskStatus = "enabled" | "paused" | "completed" | "cancelled";

export type TaskRunStatus = "success" | "error" | "cancelled";

export type TaskTriggerSource = "schedule" | "manual";

export interface TaskRunRecord {
  readonly runId: string;
  readonly taskId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly status: TaskRunStatus;
  readonly exitCode: number;
  readonly summary?: string;
  readonly error?: string;
  readonly triggeredBy: TaskTriggerSource;
}

export interface ScheduledTaskRecord {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly schedule: TaskSchedule;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly status: TaskStatus;
  readonly exactTiming: boolean;
  readonly jitterMs: number;
  readonly maxIterations?: number;
  readonly iterationCount: number;
  readonly maxHistoryEntries: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastRunAt?: string;
  readonly nextRunAt?: string;
  readonly history: readonly TaskRunRecord[];
}

export interface SchedulerStoreFile {
  readonly schemaVersion: 1;
  readonly updatedAt: string;
  readonly tasks: readonly ScheduledTaskRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    value === "enabled" ||
    value === "paused" ||
    value === "completed" ||
    value === "cancelled"
  );
}

function isTaskRunStatus(value: unknown): value is TaskRunStatus {
  return value === "success" || value === "error" || value === "cancelled";
}

function parseTaskSchedule(raw: unknown): TaskSchedule | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.kind === "cron" && typeof raw.expression === "string") {
    return {
      kind: "cron",
      expression: raw.expression,
      ...(typeof raw.utc === "boolean" ? { utc: raw.utc } : {}),
    };
  }
  if (raw.kind === "once" && typeof raw.runAt === "string") {
    return {
      kind: "once",
      runAt: raw.runAt,
    };
  }
  return undefined;
}

function parseTaskRunRecord(raw: unknown): TaskRunRecord | undefined {
  if (!isRecord(raw)) return undefined;
  if (
    typeof raw.runId !== "string" ||
    typeof raw.taskId !== "string" ||
    typeof raw.startedAt !== "string" ||
    typeof raw.finishedAt !== "string" ||
    typeof raw.durationMs !== "number" ||
    !isTaskRunStatus(raw.status) ||
    typeof raw.exitCode !== "number"
  ) {
    return undefined;
  }
  const triggeredBy: TaskTriggerSource = raw.triggeredBy === "manual" ? "manual" : "schedule";
  return {
    runId: raw.runId,
    taskId: raw.taskId,
    startedAt: raw.startedAt,
    finishedAt: raw.finishedAt,
    durationMs: raw.durationMs,
    status: raw.status,
    exitCode: raw.exitCode,
    ...(typeof raw.summary === "string" ? { summary: raw.summary } : {}),
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    triggeredBy,
  };
}

function parseScheduledTaskRecord(raw: unknown): ScheduledTaskRecord | undefined {
  if (!isRecord(raw)) return undefined;
  const schedule = parseTaskSchedule(raw.schedule);
  if (
    typeof raw.id !== "string" ||
    typeof raw.name !== "string" ||
    schedule === undefined ||
    !isTaskStatus(raw.status) ||
    typeof raw.exactTiming !== "boolean" ||
    typeof raw.jitterMs !== "number" ||
    typeof raw.iterationCount !== "number" ||
    typeof raw.maxHistoryEntries !== "number" ||
    typeof raw.createdAt !== "string" ||
    typeof raw.updatedAt !== "string"
  ) {
    return undefined;
  }

  const payload = isRecord(raw.payload) ? { ...raw.payload } : {};
  const history: TaskRunRecord[] = [];
  if (Array.isArray(raw.history)) {
    for (const item of raw.history) {
      const parsedRun = parseTaskRunRecord(item);
      if (parsedRun !== undefined) {
        history.push(parsedRun);
      }
    }
  }

  return {
    id: raw.id,
    name: raw.name,
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    schedule,
    payload,
    status: raw.status,
    exactTiming: raw.exactTiming,
    jitterMs: raw.jitterMs,
    ...(typeof raw.maxIterations === "number" ? { maxIterations: raw.maxIterations } : {}),
    iterationCount: raw.iterationCount,
    maxHistoryEntries: raw.maxHistoryEntries,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    ...(typeof raw.lastRunAt === "string" ? { lastRunAt: raw.lastRunAt } : {}),
    ...(typeof raw.nextRunAt === "string" ? { nextRunAt: raw.nextRunAt } : {}),
    history,
  };
}

/**
 * Atomic JSON-backed persistent store for scheduled tasks and run histories.
 */
export class SchedulerStore {
  public readonly filePath: string;

  public constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  private async readUnlocked(): Promise<ScheduledTaskRecord[]> {
    let raw: string;
    try {
      raw = await fsp.readFile(this.filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        return [];
      }
      throw err;
    }

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.tasks)) {
      throw new Error(`Invalid scheduler store file at ${this.filePath}`);
    }

    const tasks: ScheduledTaskRecord[] = [];
    for (const entry of parsed.tasks) {
      const record = parseScheduledTaskRecord(entry);
      if (record !== undefined) {
        tasks.push(record);
      }
    }
    return tasks;
  }

  private async writeUnlocked(tasks: readonly ScheduledTaskRecord[]): Promise<void> {
    const payload: SchedulerStoreFile = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      tasks,
    };
    await atomicWriteUtf8(this.filePath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  public async load(): Promise<readonly ScheduledTaskRecord[]> {
    return await this.readUnlocked();
  }

  public async saveAll(tasks: readonly ScheduledTaskRecord[]): Promise<void> {
    await withPathQueue(this.filePath, async () => {
      await this.writeUnlocked(tasks);
    });
  }

  public async get(id: string): Promise<ScheduledTaskRecord | undefined> {
    const tasks = await this.readUnlocked();
    return tasks.find((t) => t.id === id);
  }

  public async upsert(task: ScheduledTaskRecord): Promise<ScheduledTaskRecord> {
    return await withPathQueue(this.filePath, async () => {
      const tasks = await this.readUnlocked();
      const idx = tasks.findIndex((t) => t.id === task.id);
      const next =
        idx >= 0 ? tasks.map((t, i) => (i === idx ? task : t)) : [...tasks, task];
      await this.writeUnlocked(next);
      return task;
    });
  }

  public async remove(id: string): Promise<boolean> {
    return await withPathQueue(this.filePath, async () => {
      const tasks = await this.readUnlocked();
      const next = tasks.filter((t) => t.id !== id);
      if (next.length === tasks.length) {
        return false;
      }
      await this.writeUnlocked(next);
      return true;
    });
  }
}
