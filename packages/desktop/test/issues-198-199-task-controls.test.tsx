import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import type { RpcHandlerRegistry } from "../src/main/ipc-bus.js";
import type { BackgroundTaskItem, DesktopEvent, ScheduledTaskItem } from "../src/shared/contracts.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { TasksTab } from "../src/renderer/components/aux-pane/TasksTab.js";
import { AutomationsView } from "../src/renderer/components/sidebar/AutomationsView.js";
import type { ZenshiDesktopClient } from "../src/renderer/lib/client.js";

vi.mock("electron", () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => path.join(os.tmpdir(), "zenshi-tasks-shell-unused"), isPackaged: true,
    commandLine: { appendSwitch: vi.fn() }, requestSingleInstanceLock: () => false, quit: vi.fn(), on: vi.fn(),
  },
  BrowserWindow: vi.fn(), clipboard: {}, dialog: {}, globalShortcut: {}, ipcMain: {}, Menu: {}, MenuItem: {},
  nativeImage: {}, nativeTheme: {}, net: {}, Notification: {}, powerSaveBlocker: {},
  protocol: { registerSchemesAsPrivileged: vi.fn() }, safeStorage: {}, screen: {}, session: {}, shell: {},
  Tray: vi.fn(), WebContentsView: vi.fn(),
}));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

// Use the real task handlers and workspace persistence, without starting the app or loading a profile.
function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-task-controls-"));
  dirs.push(dir);
  const scheduledFile = path.join(dir, "scheduled-tasks.json");
  const scheduledRunsFile = path.join(dir, "scheduled-runs.json");
  const defaults = createDefaultSettings();
  const workspace = Object.assign(Object.create(WorkspaceService.prototype), {
    scheduledFile, scheduledTasks: [],
    listProjects: () => [{ id: "fixture", path: dir }],
    getSettings: () => ({ ...defaults, routing: { ...defaults.routing, endpoints: [{
      id: "local", label: "test", enabled: true, billing: "local", baseUrl: "http://localhost",
      model: "mock", dialect: "openai-chat", apiKey: "fixture",
    }] } }),
    getEffectiveProjectSettings: () => defaults,
    getExtensionsDir: () => dir, getDisabledPluginIds: () => [],
  }) as WorkspaceService;
  const request = vi.fn();
  const events: DesktopEvent[] = [];
  const main = Object.assign(Object.create(DesktopMainRuntime.prototype), {
    sessionsDir: dir, sessions: new Map(), runningScheduledIds: new Set(), scheduledStops: new Map(),
    scheduledRunsFile, workspace, backgroundTasks: [], routerConfigured: true,
    emitEvent: (event: DesktopEvent) => events.push(event),
    sidecar: { getStatus: () => ({ state: "ready" }), request },
  }) as {
    buildRpcHandlers(): Required<RpcHandlerRegistry>;
    handleSidecarNotification(method: string, params: unknown): void;
    routerConfigured: boolean; syncRouterToEngine(): Promise<boolean>;
  };
  const handlers = main.buildRpcHandlers();
  const list = async () => handlers["tasks.list"]({});
  const stop = (taskId: string) => handlers["tasks.kill"]({ taskId });
  const input = (taskId: string) => handlers["tasks.sendInput"]({ taskId, input: "line\n" });
  const create = (kind: "once" | "cron" = "once") => workspace.createScheduledTask({
    kind, name: "Example", prompt: "Test", ...(kind === "cron" ? { cronExpression: "0 9 * * *" } : {}),
  }).id;
  const run = (id: string) => handlers["scheduled.runNow"]({ id });
  const history = () => JSON.parse(fs.readFileSync(scheduledRunsFile, "utf8")) as BackgroundTaskItem[];
  const schedules = () => JSON.parse(fs.readFileSync(scheduledFile, "utf8")) as ScheduledTaskItem[];
  return { main, request, events, list, stop, input, create, run, history, schedules };
}

function render(tasks: readonly BackgroundTaskItem[]) {
  return renderToStaticMarkup(<I18nProvider mode="en-US">
    <TasksTab tasks={tasks} client={{} as ZenshiDesktopClient} />
  </I18nProvider>);
}

describe("shared desktop task controls", () => {
  it("preserves both rows and routes by the displayed owner, with no optimistic stop on rejection", async () => {
    const h = harness();
    const update = (id: string, status = "running") => h.main.handleSidecarNotification("task.updated", {
      id, sessionId: `owner-${id}`, source: "command", title: `title-${id}`, command: id,
      status, logLines: [], startedAt: 1, cwd: ".",
    });
    update("a"); update("b"); update("a");
    const rows = await h.list();
    expect(rows.map((t) => t.id)).toEqual(["b", "a"]);
    const html = render(rows);
    expect(html).toContain("title-a");
    expect(html).toContain("title-b");
    expect(html).toContain("Standard input");
    h.request.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false })
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true });
    expect(await h.input("b")).toEqual({ ok: true });
    expect(h.request).toHaveBeenCalledWith("tasks.sendInput", { taskId: "b", sessionId: "owner-b", input: "line\n" });
    expect(await h.stop("b")).toEqual({ ok: false });
    expect(await h.stop("b")).toEqual({ ok: false });
    expect(await h.list()).toEqual(rows);
    expect(await h.stop("b")).toEqual({ ok: true });
    expect(h.request).toHaveBeenLastCalledWith("tasks.kill", { taskId: "b", sessionId: "owner-b" });
    expect(await h.list()).toMatchObject([{ id: "b", status: "stopped" }, { id: "a", status: "running" }]);
    expect(await h.input("b")).toEqual({ ok: false });
    expect(await h.stop("b")).toEqual({ ok: false });
    expect(await h.stop("absent")).toEqual({ ok: false });
    expect(h.request).toHaveBeenCalledTimes(4);
  });

  it.each(["router", "session"])("cancels during %s warm-up without submitting a prompt", async (phase) => {
    const h = harness();
    const ready = deferred<boolean>();
    h.main.routerConfigured = phase !== "router";
    h.main.syncRouterToEngine = () => ready.promise;
    h.request.mockImplementation(async (method: string) => {
      if (method === "session.create") await ready.promise;
      return { sessionId: "scheduled" };
    });
    const running = h.run(h.create());
    const [row] = await h.list();
    expect(row?.status).toBe("running");
    expect(render([row!])).not.toContain("Standard input");
    expect(await h.input(row!.id)).toEqual({ ok: false });
    expect(await h.stop(row!.id)).toEqual({ ok: true });
    expect(h.history()).toMatchObject([{ status: "stopped" }]);
    ready.resolve(true);
    expect((await running).task).toMatchObject({ lastStatus: "stopped", runCount: 1, enabled: false });
    expect(h.request.mock.calls.map(([method]) => method)).toEqual(phase === "router" ? [] : ["session.create", "session.dispose"]);
    if (phase === "session") expect(h.request).toHaveBeenLastCalledWith("session.dispose", {
      sessionId: "scheduled", scheduledRunId: row!.id,
    });
  });

  it.each(["resolve", "reject"])("records a single stopped outcome when prompt and abort race (%s)", async (completion) => {
    const h = harness();
    const prompt = deferred<object>(), started = deferred(), ack = deferred<object>();
    h.request.mockImplementation(async (method: string) => {
      if (method === "session.create") return { sessionId: "temp-B" };
      if (method === "session.prompt") { started.resolve(); return prompt.promise; }
      if (method === "session.abort") return ack.promise;
      return {};
    });
    const id = h.create("cron");
    const running = h.run(id);
    await started.promise;
    const row = (await h.list())[0]!;
    const first = h.stop(row.id), second = h.stop(row.id);
    expect(h.request).toHaveBeenCalledWith("session.abort", { sessionId: "temp-B", scheduledRunId: row.id });
    expect(h.request.mock.calls.filter(([method]) => method === "session.abort")).toHaveLength(1);
    if (completion === "resolve") prompt.resolve({ finalText: "late success" });
    else prompt.reject(new Error("cancelled"));
    expect((await h.list())[0]?.status).toBe("running");
    ack.resolve({ ok: true, sessionId: "temp-B", idle: true });
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect((await running).task).toMatchObject({ id, lastStatus: "stopped", runCount: 1, enabled: true });
    expect(await h.stop(row.id)).toEqual({ ok: false });
    expect(h.history()).toMatchObject([{ id: row.id, status: "stopped", finishedAt: expect.any(Number) }]);
    expect(h.history()[0]).not.toHaveProperty("exitCode");
    expect(h.schedules()).toMatchObject([{ id, lastStatus: "stopped", runCount: 1 }]);
    expect(h.events.flatMap((ev) => ev.type === "task:updated" ? [ev.payload.status] : [])).toEqual(["running", "stopped"]);
    expect(h.request.mock.calls.map(([method]) => method)).toEqual(["session.create", "session.prompt", "session.abort", "session.dispose"]);
  });

  it("persists an acknowledged stop immediately and ignores late success without touching a second run", async () => {
    const h = harness();
    const a = h.create(), b = h.create();
    const left = deferred<object>(), right = deferred<object>();
    const prompts = new Map<string, typeof left>();
    const bothStarted = deferred();
    h.request.mockImplementation(async (method: string, params: { sessionId: string; scheduledRunId: string }) => {
      if (method === "session.create") {
        const sessionId = `temp-${prompts.size}`;
        prompts.set(sessionId, prompts.size ? right : left);
        return { sessionId };
      }
      if (method === "session.prompt") {
        if (params.sessionId === "temp-1") bothStarted.resolve();
        return prompts.get(params.sessionId)!.promise;
      }
      return { ok: true, idle: true, sessionId: params.sessionId };
    });
    const runA = h.run(a), runB = h.run(b);
    await bothStarted.promise;
    const [rowB, rowA] = await h.list();
    expect(await h.stop(rowB!.id)).toEqual({ ok: true });
    expect(h.request).toHaveBeenLastCalledWith("session.abort", { sessionId: "temp-1", scheduledRunId: rowB!.id });
    expect(h.history()).toMatchObject([{ id: rowB!.id, status: "stopped" }, { id: rowA!.id, status: "running" }]);
    expect(h.schedules()).toMatchObject([{ id: b, lastStatus: "stopped", runCount: 1 }, { id: a, runCount: 0 }]);
    const stopped = h.history()[0];
    left.resolve({ finalText: "completed A" });
    right.resolve({ finalText: "late success B" });
    await Promise.all([runA, runB]);
    expect(h.history()[0]).toEqual(stopped);
    expect(h.history()[1]).toMatchObject({ id: rowA!.id, status: "done" });
    expect(h.schedules()).toMatchObject([{ id: b, lastStatus: "stopped", runCount: 1 }, { id: a, lastStatus: "success", runCount: 1 }]);
    const html = renderToStaticMarkup(<I18nProvider mode="en-US">
      <AutomationsView tasks={h.schedules()} activeProjectId={null} selectedTaskId={b} runLogs={h.history()}
        onCreateTask={vi.fn()} onToggleTask={vi.fn()} onRunNow={vi.fn()} onDeleteTask={vi.fn()} />
    </I18nProvider>);
    expect(html).toContain("Stopped");
    expect(html).not.toContain("late success B");
    expect(html).not.toContain("completed A");
  });

  it("keeps running on missing, mismatched or negative ACK, then accepts actual completion", async () => {
    const h = harness();
    const prompt = deferred<object>(), started = deferred();
    h.request.mockResolvedValueOnce({ sessionId: "temp" }).mockImplementationOnce(() => {
      started.resolve(); return prompt.promise;
    }).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: true, sessionId: "other" })
      .mockResolvedValueOnce({ ok: true, idle: false }).mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({});
    const running = h.run(h.create());
    await started.promise;
    const row = (await h.list())[0]!;
    for (let i = 0; i < 4; i++) {
      expect(await h.stop(row.id)).toEqual({ ok: false });
      expect(await h.list()).toEqual([row]);
      expect(h.schedules()[0]?.runCount).toBe(0);
    }
    prompt.resolve({ finalText: "success" });
    expect((await running).task.lastStatus).toBe("success");
    expect(h.history()).toMatchObject([{ status: "done", exitCode: 0 }]);
  });
});
