import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TaskScheduler,
  type SchedulerEvent,
} from "../src/scheduler.js";
import {
  SCHEDULER_BUNDLE_MANIFEST,
  createSchedulerTools,
} from "../src/tools.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "zenshi-scheduler-"));
  tempDirs.push(dir);
  return dir;
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  intervalMs = 15,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("TaskScheduler runtime, persistence, jitter, maxIterations, and cleanup", () => {
  it("executes a one-shot timer, records history with exitCode & duration, completes, and leaks zero timers", async () => {
    const dir = await makeTempDir();
    const storePath = path.join(dir, "tasks.json");
    const runs: string[] = [];

    const scheduler = new TaskScheduler({
      storePath,
      executor: async (ctx) => {
        runs.push(ctx.task.name);
        return { exitCode: 0, summary: "one-shot ok" };
      },
    });

    await scheduler.start();
    const task = await scheduler.addTask({
      name: "quick-ping",
      delayMs: 35,
      payload: { target: "health" },
    });

    expect(scheduler.getActiveTimerCount()).toBe(1);
    await waitForCondition(() => scheduler.getTask(task.id)?.status === "completed");

    const finished = scheduler.getTask(task.id)!;
    expect(runs).toEqual(["quick-ping"]);
    expect(finished.iterationCount).toBe(1);
    expect(finished.history).toHaveLength(1);
    expect(finished.history[0]?.status).toBe("success");
    expect(finished.history[0]?.exitCode).toBe(0);
    expect(finished.history[0]?.summary).toBe("one-shot ok");
    expect(finished.history[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(scheduler.getActiveTimerCount()).toBe(0);

    scheduler.dispose();
  });

  it("applies exactTiming (0 jitter) vs bounded jitter deterministically", async () => {
    const dir = await makeTempDir();
    const storePath = path.join(dir, "tasks.json");
    const fixedNow = new Date("2026-06-01T10:00:00.000Z");
    const scheduledEvents: Array<{ taskId: string; targetAt: string; appliedJitterMs: number }> = [];

    const scheduler = new TaskScheduler({
      storePath,
      now: () => fixedNow,
      random: () => 0.5,
      executor: async () => ({ exitCode: 0 }),
    });
    scheduler.onEvent((event: SchedulerEvent) => {
      if (event.type === "task:scheduled") {
        scheduledEvents.push({
          taskId: event.taskId,
          targetAt: event.targetAt,
          appliedJitterMs: event.appliedJitterMs,
        });
      }
    });

    await scheduler.start();

    const exactTask = await scheduler.addTask({
      id: "exact-cron",
      name: "Exact Top-of-Hour",
      cron: "0 11 * * *",
      utc: true,
      exactTiming: true,
      jitterMs: 20_000,
    });

    const jitterTask = await scheduler.addTask({
      id: "jitter-cron",
      name: "Jittered Top-of-Hour",
      cron: "0 11 * * *",
      utc: true,
      exactTiming: false,
      jitterMs: 20_000,
    });

    const exactEv = scheduledEvents.find((e) => e.taskId === exactTask.id)!;
    const jitterEv = scheduledEvents.find((e) => e.taskId === jitterTask.id)!;

    expect(exactEv.appliedJitterMs).toBe(0);
    expect(exactEv.targetAt).toBe("2026-06-01T11:00:00.000Z");

    // random() === 0.5 of 20_000ms -> exactly +10_000ms
    expect(jitterEv.appliedJitterMs).toBe(10_000);
    expect(jitterEv.targetAt).toBe("2026-06-01T11:00:10.000Z");

    expect(scheduler.getActiveTimerCount()).toBe(2);
    scheduler.stop();
    expect(scheduler.getActiveTimerCount()).toBe(0);
    scheduler.dispose();
  });

  it("persists tasks & run histories across reloads and auto-stops at maxIterations", async () => {
    const dir = await makeTempDir();
    const storePath = path.join(dir, "tasks.json");

    let runNumber = 0;
    const schedulerA = new TaskScheduler({
      storePath,
      executor: async () => {
        runNumber += 1;
        if (runNumber === 1) {
          throw new Error("simulated transient failure");
        }
        return { exitCode: 0, summary: `run-${runNumber}` };
      },
    });

    await schedulerA.start();
    const cronTask = await schedulerA.addTask({
      id: "bounded-cron",
      name: "Bounded Cron",
      cron: "*/5 * * * *",
      utc: true,
      maxIterations: 2,
    });
    const pausedTask = await schedulerA.addTask({
      id: "paused-cron",
      name: "Paused Cron",
      cron: "0 * * * *",
      utc: true,
      paused: true,
    });

    // Run 1 fails -> recorded as error with exitCode 1; task remains enabled (1 < 2) and preserves nextRunAt
    const nextRunBeforeManual = schedulerA.getTask(cronTask.id)?.nextRunAt;
    expect(nextRunBeforeManual).toBeDefined();
    const run1 = await schedulerA.runNow(cronTask.id);
    expect(run1.status).toBe("error");
    expect(run1.exitCode).toBe(1);
    expect(run1.error).toContain("simulated transient failure");
    expect(schedulerA.getTask(cronTask.id)?.status).toBe("enabled");
    expect(schedulerA.getTask(cronTask.id)?.nextRunAt).toBe(nextRunBeforeManual);
    expect(schedulerA.getTask(cronTask.id)?.iterationCount).toBe(1);

    schedulerA.dispose();
    expect(schedulerA.getActiveTimerCount()).toBe(0);

    // Reload from disk into a fresh TaskScheduler instance
    const schedulerB = new TaskScheduler({
      storePath,
      executor: async () => {
        runNumber += 1;
        return { exitCode: 0, summary: `reloaded-run-${runNumber}` };
      },
    });
    await schedulerB.start();

    const reloadedCron = schedulerB.getTask(cronTask.id)!;
    const reloadedPaused = schedulerB.getTask(pausedTask.id)!;
    expect(reloadedCron.iterationCount).toBe(1);
    expect(reloadedCron.history).toHaveLength(1);
    expect(reloadedPaused.status).toBe("paused");
    // Only the enabled task armed a timer on reload
    expect(schedulerB.getActiveTimerCount()).toBe(1);

    // Run 2 hits maxIterations === 2 -> automatically transitions to completed and disarms timer!
    const run2 = await schedulerB.runNow(cronTask.id);
    expect(run2.status).toBe("success");
    expect(run2.exitCode).toBe(0);

    const completed = schedulerB.getTask(cronTask.id)!;
    expect(completed.status).toBe("completed");
    expect(completed.iterationCount).toBe(2);
    expect(completed.history).toHaveLength(2);
    expect(schedulerB.getActiveTimerCount()).toBe(0);

    // Verify resume & cancel on paused task
    await schedulerB.resume(pausedTask.id);
    expect(schedulerB.getTask(pausedTask.id)?.status).toBe("enabled");
    expect(schedulerB.getActiveTimerCount()).toBe(1);

    await schedulerB.cancel(pausedTask.id);
    expect(schedulerB.getTask(pausedTask.id)?.status).toBe("cancelled");
    expect(schedulerB.getActiveTimerCount()).toBe(0);

    schedulerB.dispose();
  });

  it("prevents any timer execution after stop()/dispose() and exposes scheduler plugin tools", async () => {
    const dir = await makeTempDir();
    const storePath = path.join(dir, "tasks.json");
    let fired = 0;

    const scheduler = new TaskScheduler({
      storePath,
      executor: async () => {
        fired += 1;
        return { exitCode: 0, summary: "ran" };
      },
    });
    await scheduler.start();

    expect(SCHEDULER_BUNDLE_MANIFEST.id).toBe("@zenshi/bundle-scheduler");
    const tools = createSchedulerTools(scheduler);
    const byName = new Map(tools.map((t) => [t.schema.name, t]));
    const ctx = { cwd: dir };

    const addRes = await byName.get("schedule_task")!.execute(
      { name: "soon-task", delay_ms: 80, payload: { k: 1 } },
      ctx,
    );
    expect(addRes.isError).toBe(false);
    const taskId = String(addRes.metadata?.id);

    const listRes = await byName.get("list_scheduled_tasks")!.execute({}, ctx);
    expect(listRes.isError).toBe(false);
    expect(listRes.metadata?.count).toBe(1);

    // Pause then run_now via manage tool
    const pauseRes = await byName
      .get("manage_scheduled_task")!
      .execute({ action: "pause", id: taskId }, ctx);
    expect(pauseRes.isError).toBe(false);

    // Schedule another one-shot and immediately stop() before it fires -> zero leaks & 0 fires
    await byName.get("schedule_task")!.execute({ name: "cancelled-by-stop", delay_ms: 40 }, ctx);
    expect(scheduler.getActiveTimerCount()).toBe(1);

    scheduler.stop();
    expect(scheduler.getActiveTimerCount()).toBe(0);

    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(fired).toBe(0);

    scheduler.dispose();
  });

  it("auto-stops a scheduled recurring cron task after maxIterations via timer ticks", async () => {
    const dir = await makeTempDir();
    const storePath = path.join(dir, "tasks.json");
    let runs = 0;

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
      const scheduler = new TaskScheduler({
        storePath,
        executor: async () => {
          runs += 1;
          return { exitCode: 0, summary: `tick-${runs}` };
        },
      });

      await scheduler.start();
      const task = await scheduler.addTask({
        id: "every-minute-bounded",
        name: "Every Minute (Max 2)",
        cron: "* * * * *",
        utc: true,
        exactTiming: true,
        maxIterations: 2,
      });

      expect(scheduler.getActiveTimerCount()).toBe(1);

      // Advance 1 minute -> iteration 1 runs, persists, and re-arms for minute 2
      await vi.advanceTimersByTimeAsync(60_000);
      await scheduler.flush();
      expect(runs).toBe(1);
      expect(scheduler.getTask(task.id)?.status).toBe("enabled");
      expect(scheduler.getActiveTimerCount()).toBe(1);

      // Advance 1 more minute -> iteration 2 hits maxIterations=2 and auto-completes!
      await vi.advanceTimersByTimeAsync(60_000);
      await scheduler.flush();
      expect(runs).toBe(2);
      expect(scheduler.getTask(task.id)?.status).toBe("completed");
      expect(scheduler.getActiveTimerCount()).toBe(0);

      // Advancing further fires nothing
      await vi.advanceTimersByTimeAsync(180_000);
      await scheduler.flush();
      expect(runs).toBe(2);

      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
