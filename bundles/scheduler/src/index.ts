/**
 * `@zenshi/bundle-scheduler` — Zero-dependency 5-field cron parser/evaluator,
 * JSON-backed persistent task store, jitter-aware timer engine, and plugin tools.
 */

export {
  CronExpressionError,
  computeNextCronRunAt,
  daysInMonth,
  isLeapYear,
  isValidCronExpression,
  matchesCron,
  nextRunAt,
  parseCronExpression,
  type CronEvalOptions,
  type CronFieldValues,
  type ParsedCronExpression,
} from "./cron.js";

export {
  SchedulerStore,
  type ScheduledTaskRecord,
  type SchedulerStoreFile,
  type TaskRunRecord,
  type TaskRunStatus,
  type TaskSchedule,
  type TaskStatus,
  type TaskTriggerSource,
} from "./store.js";

export {
  DEFAULT_CRON_JITTER_MS,
  DEFAULT_MAX_HISTORY_ENTRIES,
  MAX_SAFE_TIMEOUT_MS,
  TaskScheduler,
  type AddCronTaskInput,
  type AddOneShotTaskInput,
  type AddScheduledTaskInput,
  type SchedulerEvent,
  type SchedulerEventListener,
  type TaskExecutionContext,
  type TaskExecutionResult,
  type TaskExecutor,
  type TaskSchedulerOptions,
} from "./scheduler.js";

export {
  LIST_SCHEDULED_TASKS_TOOL_SCHEMA,
  MANAGE_SCHEDULED_TASK_TOOL_SCHEMA,
  SCHEDULER_BUNDLE_MANIFEST,
  SCHEDULE_TASK_TOOL_SCHEMA,
  createSchedulerTools,
  type SchedulerBundleManifest,
  type SchedulerJsonSchemaProperty,
  type SchedulerToolDefinition,
  type SchedulerToolExecutionContext,
  type SchedulerToolParameterSchema,
  type SchedulerToolResult,
  type SchedulerToolSchema,
} from "./tools.js";
