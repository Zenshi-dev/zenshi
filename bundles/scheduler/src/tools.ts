import type { TaskScheduler } from "./scheduler.js";

export interface SchedulerJsonSchemaProperty {
  readonly type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly items?: SchedulerJsonSchemaProperty;
  readonly properties?: Readonly<Record<string, SchedulerJsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface SchedulerToolParameterSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, SchedulerJsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface SchedulerToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: SchedulerToolParameterSchema;
}

export interface SchedulerToolExecutionContext {
  readonly cwd: string;
  readonly signal?: AbortSignal;
}

export interface SchedulerToolResult {
  readonly content: string;
  readonly isError: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SchedulerToolDefinition<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly schema: SchedulerToolSchema;
  execute(args: TArgs, ctx: SchedulerToolExecutionContext): Promise<SchedulerToolResult>;
}

export interface SchedulerBundleManifest {
  readonly id: "@zenshi/bundle-scheduler";
  readonly version: string;
  readonly apiVersion: `${number}.${number}`;
  readonly capabilities: {
    readonly optional: readonly string[];
  };
}

export const SCHEDULER_BUNDLE_MANIFEST: SchedulerBundleManifest = {
  id: "@zenshi/bundle-scheduler",
  version: "0.1.0",
  apiVersion: "1.0",
  capabilities: {
    optional: ["tools", "scheduled-tasks"],
  },
};

export const SCHEDULE_TASK_TOOL_SCHEMA: SchedulerToolSchema = {
  name: "schedule_task",
  description: "Create a persistent recurring 5-field cron task or one-shot scheduled timer.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Human-readable scheduled task name." },
      description: { type: "string", description: "Optional task description." },
      cron: {
        type: "string",
        description: "5-field cron expression (mutually exclusive with delay_ms/run_at).",
      },
      utc: { type: "boolean", description: "Evaluate cron fields in UTC (default false)." },
      delay_ms: {
        type: "integer",
        description: "Milliseconds from now for a one-shot timer.",
      },
      run_at: {
        type: "string",
        description: "ISO-8601 timestamp for a one-shot timer.",
      },
      exact_timing: {
        type: "boolean",
        description: "Disable jitter and fire at exact target timestamp.",
      },
      jitter_ms: {
        type: "integer",
        description: "Maximum bounded jitter in milliseconds when exact_timing is false.",
      },
      max_iterations: {
        type: "integer",
        description: "Maximum number of executions before auto-completing.",
      },
      payload: {
        type: "object",
        description: "Arbitrary JSON payload delivered to the task executor.",
      },
    },
    required: ["name"],
    additionalProperties: false,
  },
};

export const LIST_SCHEDULED_TASKS_TOOL_SCHEMA: SchedulerToolSchema = {
  name: "list_scheduled_tasks",
  description: "List all persistent scheduled tasks, their schedules, states, and run history.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
};

export const MANAGE_SCHEDULED_TASK_TOOL_SCHEMA: SchedulerToolSchema = {
  name: "manage_scheduled_task",
  description: "Pause, resume, immediately execute, cancel, or remove a scheduled task by ID.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["pause", "resume", "run_now", "cancel", "remove"],
        description: "Management action to perform.",
      },
      id: {
        type: "string",
        description: "Target scheduled task ID.",
      },
    },
    required: ["action", "id"],
    additionalProperties: false,
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createSchedulerTools(
  scheduler: TaskScheduler,
): readonly SchedulerToolDefinition[] {
  const scheduleTaskTool: SchedulerToolDefinition = {
    schema: SCHEDULE_TASK_TOOL_SCHEMA,
    async execute(args): Promise<SchedulerToolResult> {
      const name = typeof args.name === "string" ? args.name.trim() : "";
      if (!name) {
        return { content: "schedule_task requires a non-empty 'name'.", isError: true };
      }

      const cron = typeof args.cron === "string" ? args.cron.trim() : undefined;
      const delayMs = typeof args.delay_ms === "number" ? args.delay_ms : undefined;
      const runAt = typeof args.run_at === "string" ? args.run_at.trim() : undefined;
      const description = typeof args.description === "string" ? args.description : undefined;
      const exactTiming = typeof args.exact_timing === "boolean" ? args.exact_timing : undefined;
      const jitterMs = typeof args.jitter_ms === "number" ? args.jitter_ms : undefined;
      const maxIterations =
        typeof args.max_iterations === "number" ? args.max_iterations : undefined;
      const payload = isRecord(args.payload) ? args.payload : undefined;

      try {
        if (cron && (delayMs !== undefined || runAt !== undefined)) {
          return {
            content: "Specify either 'cron' or one-shot ('delay_ms'/'run_at'), not both.",
            isError: true,
          };
        }

        const task = cron
          ? await scheduler.addTask({
              name,
              description,
              cron,
              utc: typeof args.utc === "boolean" ? args.utc : undefined,
              exactTiming,
              jitterMs,
              maxIterations,
              payload,
            })
          : await scheduler.addTask({
              name,
              description,
              delayMs,
              runAt,
              exactTiming,
              jitterMs,
              payload,
            });

        return {
          content: JSON.stringify(task, null, 2),
          isError: false,
          metadata: { id: task.id, status: task.status },
        };
      } catch (err) {
        return {
          content: err instanceof Error ? err.message : String(err),
          isError: true,
        };
      }
    },
  };

  const listTasksTool: SchedulerToolDefinition = {
    schema: LIST_SCHEDULED_TASKS_TOOL_SCHEMA,
    async execute(): Promise<SchedulerToolResult> {
      const tasks = scheduler.listTasks();
      return {
        content: JSON.stringify(tasks, null, 2),
        isError: false,
        metadata: { count: tasks.length },
      };
    },
  };

  const manageTaskTool: SchedulerToolDefinition = {
    schema: MANAGE_SCHEDULED_TASK_TOOL_SCHEMA,
    async execute(args): Promise<SchedulerToolResult> {
      const action = typeof args.action === "string" ? args.action : "";
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) {
        return { content: "manage_scheduled_task requires a non-empty 'id'.", isError: true };
      }

      try {
        switch (action) {
          case "pause": {
            const task = await scheduler.pause(id);
            return { content: JSON.stringify(task, null, 2), isError: false };
          }
          case "resume": {
            const task = await scheduler.resume(id);
            return { content: JSON.stringify(task, null, 2), isError: false };
          }
          case "run_now": {
            const run = await scheduler.runNow(id);
            return {
              content: JSON.stringify(run, null, 2),
              isError: false,
              metadata: { runId: run.runId, exitCode: run.exitCode },
            };
          }
          case "cancel": {
            const task = await scheduler.cancel(id);
            return { content: JSON.stringify(task, null, 2), isError: false };
          }
          case "remove": {
            const removed = await scheduler.removeTask(id);
            return {
              content: JSON.stringify({ id, removed }),
              isError: !removed,
            };
          }
          default:
            return {
              content: `Unknown scheduler action "${action}".`,
              isError: true,
            };
        }
      } catch (err) {
        return {
          content: err instanceof Error ? err.message : String(err),
          isError: true,
        };
      }
    },
  };

  return [scheduleTaskTool, listTasksTool, manageTaskTool];
}
