import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore } from "@zenshi/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { collapseBlankSessions } from "../src/shared/blank-session.js";
import { conversationProject } from "../src/shared/session-directory.js";
import type { DesktopRpcMap, DesktopRpcMethod } from "../src/shared/contracts.js";

const engine = vi.hoisted(() => ({ dir: "", ready: false, request: vi.fn() }));
vi.mock("electron", () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => engine.dir || os.tmpdir(), getVersion: () => "0.0.0", getLocale: () => "en-US",
    isPackaged: true, commandLine: { appendSwitch: vi.fn() }, requestSingleInstanceLock: () => false,
    quit: vi.fn(), on: vi.fn(),
  },
  BrowserWindow: vi.fn(), clipboard: {}, dialog: {}, globalShortcut: { unregisterAll: vi.fn() },
  ipcMain: {}, Menu: {}, MenuItem: {}, nativeImage: {}, nativeTheme: {}, net: {},
  Notification: { isSupported: () => false }, powerSaveBlocker: {}, protocol: { registerSchemesAsPrivileged: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }, screen: {}, session: {}, shell: {}, Tray: vi.fn(), WebContentsView: vi.fn(),
}));
vi.mock("../src/main/sidecar.js", async (original) => ({
  ...await original<typeof import("../src/main/sidecar.js")>(),
  SidecarSupervisor: class {
    getStatus() { return { state: engine.ready ? "ready" : "stopped" }; }
    request = engine.request;
  },
}));

let runtime: DesktopMainRuntime | undefined;
let root: string;
let state: string;
function launch() {
  runtime?.shutdownSyncCleanup();
  runtime = new DesktopMainRuntime();
  const { ipcBus } = runtime as unknown as { ipcBus: DesktopIpcBus };
  return async <M extends DesktopRpcMethod>(method: M, params: DesktopRpcMap[M]["params"]) => {
    const result = await ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
    if (!result.ok) throw new Error(result.message);
    return result.data as DesktopRpcMap[M]["result"];
  };
}

beforeEach(() => {
  engine.dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-chat-scratch-"));
  vi.spyOn(os, "homedir").mockReturnValue(engine.dir);
  vi.spyOn(WorkspaceService.prototype, "getGitStatus").mockRejectedValue(new Error("No repository"));
  root = path.join(engine.dir, "工作 目录");
  state = path.join(engine.dir, "zenshi-state");
  fs.mkdirSync(state);
  const settings = createDefaultSettings();
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({
    ...settings, appearance: { ...settings.appearance, defaultScratchDir: root, desktopNotifications: false },
    routing: { ...settings.routing, activeGroupId: "group/demo",
      groups: [{ id: "group/demo", label: "Demo", strategy: "sequential", endpointIds: ["demo"] }],
      endpoints: [{ id: "demo", model: "mock", label: "Demo", baseUrl: "http://localhost", enabled: true, billing: "local", dialect: "openai-chat" }] },
  }));
  engine.ready = false;
  const directories = new Map<string, string>();
  engine.request.mockReset().mockImplementation(async (method: string, params: Record<string, string>) => {
    if (method === "session.create") {
      const sessionId = `remote-${directories.size}`;
      directories.set(sessionId, params.cwd!);
      return { sessionId, model: params.group };
    }
    if (method === "session.prompt") {
      const cwd = directories.get(params.sessionId!)!;
      if (path.dirname(cwd) !== root) throw new Error("Unexpected working directory");
      fs.writeFileSync(path.join(cwd, "report.md"), params.prompt!, { flag: "wx" });
      return { finalText: "Saved", stopReason: "end_turn" };
    }
    return {};
  });
});
afterEach(() => {
  runtime?.shutdownSyncCleanup();
  runtime = undefined;
  vi.restoreAllMocks();
  fs.rmSync(engine.dir, { recursive: true, force: true, maxRetries: 3 });
});

describe("#184 and #185 project-bound input", () => {
  async function fixture() {
    const received: Array<{ cwd: string; text: string }> = [];
    const dirs = new Map<string, string>();
    const call = launch();
    Object.assign(runtime!, { mainWindow: { isDestroyed: () => false, isMinimized: () => false, show: vi.fn(), focus: vi.fn() } });
    const project = async (letter: string) => {
      const dir = path.join(engine.dir, letter);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "marker.txt"), `FROM-${letter}`);
      return call("projects.open", { path: dir });
    };
    const b = await project("B");
    const a = await project("A");
    expect((await call("projects.list", {}))[0]?.id).toBe(a.id);
    engine.request.mockImplementation(async (method: string, params: Record<string, string>) => {
      if (method === "session.create") {
        const sessionId = `remote-${dirs.size}`;
        dirs.set(sessionId, params.cwd!);
        return { sessionId, model: params.group };
      }
      if (method === "session.prompt") {
        received.push({ cwd: dirs.get(params.sessionId!)!, text: params.prompt! });
        return { finalText: "OK", stopReason: "end_turn" };
      }
      return {};
    });
    return { a, b, call, received };
  }

  it.each(["working", "waiting", "idle"] as const)("keeps a %s target in B with A first in the list", async (status) => {
    const { b, call, received } = await fixture();
    const chat = await call("session.create", { projectId: b.id });
    const rec = (runtime as unknown as { sessions: Map<string, { summary: typeof chat.summary }> }).sessions.get(chat.summary.id)!;
    rec.summary = { ...rec.summary, status };
    const expected = (await call("quickEntry.target", {}))!;
    expect(expected).toMatchObject({ cwd: b.path, label: b.name, available: true });
    engine.ready = true;
    const submitted = await call("quickEntry.submit", { prompt: "Read @marker.txt", expected });
    expect(submitted.ok).toBe(true);
    expect(submitted.sessionId === chat.summary.id).toBe(status === "idle");
    expect(received).toHaveLength(1);
    expect(received[0]?.cwd).toBe(b.path);
    expect(received[0]?.text).toContain("FROM-B");
    expect(received[0]?.text).not.toContain("FROM-A");
  });

  it("refuses stale Quick Entry bindings without dispatching a prompt", async () => {
    const { a, b, call, received } = await fixture();
    await call("session.create", { projectId: b.id });
    const expected = (await call("quickEntry.target", {}))!;
    await call("session.create", { projectId: a.id });
    engine.ready = true;
    expect(await call("quickEntry.submit", { prompt: "stale", expected })).toEqual({ ok: false });
    expect(received).toEqual([]);
    expect(await call("session.list", {})).toHaveLength(3);
  });

  it("does not relabel A as B after removal and resolves the next blank's mention in B", async () => {
    const { a, b, call, received } = await fixture();
    const chat = await call("session.openBlank", { projectId: a.id, protectedIds: [] });
    const remaining = (await call("projects.remove", { projectId: a.id })).projects;
    expect(conversationProject(remaining, chat.summary, b.id)).toBeNull();
    expect(await call("quickEntry.target", {})).toMatchObject({ available: false, label: "A" });
    const next = await call("session.openBlank", { projectId: remaining[0]!.id, preferredId: chat.summary.id, protectedIds: [] });
    expect(conversationProject(remaining, next.summary, b.id)?.path).toBe(b.path);
    expect(next.summary.id).not.toBe(chat.summary.id);
    engine.ready = true;
    await call("session.prompt", { sessionId: next.summary.id, prompt: "Read @marker.txt" });
    expect(received[0]).toMatchObject({ cwd: b.path, text: expect.stringContaining("FROM-B") });
    expect(received[0]?.text).not.toContain("FROM-A");
    expect((await call("session.get", { sessionId: chat.summary.id })).summary.cwd).toBe(a.path);
  });
});

describe("#161 per-conversation Scratch", () => {
  it("runs two chats in separate directories and reopens their reports after rename and restart", async () => {
    engine.ready = true;
    const call = launch();
    const first = await call("session.openBlank", { protectedIds: [] });
    expect(first.summary.id).toBe("sess-main");
    expect(path.dirname(first.summary.cwd)).toBe(root);
    await call("session.prompt", { sessionId: first.summary.id, prompt: "first" });
    const second = await call("session.openBlank", { protectedIds: [] });
    expect(second.summary.cwd).not.toBe(first.summary.cwd);
    expect(path.dirname(second.summary.cwd)).toBe(root);
    await call("session.prompt", { sessionId: second.summary.id, prompt: "second" });
    await call("session.rename", { sessionId: first.summary.id, title: "Renamed / 改名" });
    await call("settings.update", { patch: { appearance: { defaultScratchDir: path.join(engine.dir, "new") } } });
    engine.ready = false;
    const reopen = launch();
    for (const [summary, content] of [[first.summary, "first"], [second.summary, "second"]] as const) {
      const restored = await reopen("session.get", { sessionId: summary.id });
      expect(restored.summary.cwd).toBe(summary.cwd);
      expect((await reopen("workspace.readFile", { cwd: ".", filePath: "report.md" })).content).toBe(content);
    }
    expect(fs.existsSync(path.join(root, "report.md"))).toBe(false);
  });

  it("reuses only pristine Scratch blanks under the current root, including concurrent opens", async () => {
    const call = launch();
    const open = async (protectedIds: string[] = [], preferredId?: string) =>
      (await call("session.openBlank", { protectedIds, preferredId })).summary;
    const initial = await open();
    const explicit = (await call("session.create", { cwd: root })).summary;
    expect((await open([], explicit.id)).id).toBe(initial.id);
    const burst = await Promise.all(Array.from({ length: 6 }, () => open([initial.id])));
    const other = burst[0]!;
    expect(new Set(burst.map((s) => s.id)).size).toBe(1);
    expect(other.cwd).not.toBe(initial.cwd);
    expect(other.cwd).not.toBe(root);
    expect((await open([], initial.id)).id).toBe(initial.id);
    expect(collapseBlankSessions([initial, other, explicit], initial.id, new Set())).toEqual([initial, explicit]);
    expect(collapseBlankSessions([initial, other], initial.id, new Set([other.id]))).toHaveLength(2);
    await call("session.steer", { sessionId: initial.id, instruction: "queued" });
    expect((await open([], initial.id)).id).toBe(other.id);
    const nextRoot = path.join(engine.dir, "next");
    await call("settings.update", { patch: { appearance: { defaultScratchDir: nextRoot } } });
    const next = await open([], other.id);
    expect(path.dirname(next.cwd)).toBe(nextRoot);
    expect((await open()).id).toBe(next.id);
    expect((await call("session.get", { sessionId: other.id })).summary.cwd).toBe(other.cwd);
    await call("settings.update", { patch: { appearance: { defaultScratchDir: "relative" } } });
    expect(path.dirname((await open()).cwd)).toBe(path.join(engine.dir, "Zenshi", "Scratch"));
  });

  it("forks the transcript into its own cwd, keeps explicit paths and restores Scratch after a project switch", async () => {
    const call = launch();
    const src = (await call("session.create", { title: "Original" })).summary;
    const sessionFile = (id: string) => path.join(state, "sessions", `${id}.jsonl`);
    const store = await SessionStore.create({ cwd: src.cwd, filePath: sessionFile(src.id) });
    await store.close();
    fs.writeFileSync(path.join(src.cwd, "report.md"), "original");
    const copy = (await call("session.duplicate", { sessionId: src.id })).summary;
    expect(path.dirname(copy.cwd)).toBe(root);
    expect(copy.cwd).not.toBe(src.cwd);
    expect(fs.existsSync(path.join(copy.cwd, "report.md"))).toBe(false);
    const copiedStore = await SessionStore.open(sessionFile(copy.id));
    expect(copiedStore.getHeader().cwd).toBe(copy.cwd);
    await copiedStore.close();
    const explicit = (await call("session.create", { cwd: engine.dir })).summary;
    expect((await call("session.duplicate", { sessionId: explicit.id })).summary.cwd).toBe(engine.dir);
    const project = await call("projects.open", { path: engine.dir });
    const moved = await call("session.setWorkspace", { sessionId: src.id, projectId: project.id });
    expect(moved.cwd).toBe(project.path);
    const projectCopy = (await call("session.duplicate", { sessionId: src.id })).summary;
    expect(projectCopy.cwd).toBe(project.path);
    const nextRoot = path.join(engine.dir, "second-root");
    await call("settings.update", { patch: { appearance: { defaultScratchDir: nextRoot } } });
    const reopen = launch();
    expect((await reopen("session.setWorkspace", { sessionId: src.id, projectId: null })).cwd).toBe(src.cwd);
    const fresh = await reopen("session.setWorkspace", { sessionId: projectCopy.id, projectId: null });
    expect(path.dirname(fresh.cwd)).toBe(nextRoot);
    expect(fs.readFileSync(path.join(src.cwd, "report.md"), "utf8")).toBe("original");
    expect((await reopen("session.setWorkspace", { sessionId: src.id, projectId: project.id, cwd: root })).cwd).toBe(root);
  });

  it("leaves an old shared folder intact and reserves fresh folders for a copy and the last-chat fallback", async () => {
    const seed = await launch()("session.openBlank", { protectedIds: [] });
    runtime!.shutdownSyncCleanup();
    runtime = undefined;
    const legacy = { ...seed, summary: { ...seed.summary, scratch: undefined, title: "Legacy", cwd: root } };
    fs.writeFileSync(path.join(state, "sessions-index.json"), JSON.stringify({ schemaVersion: 1, sessions: [legacy] }));
    fs.writeFileSync(path.join(root, "report.md"), "legacy");
    const call = launch();
    const sessionId = legacy.summary.id;
    expect((await call("session.get", { sessionId })).summary.cwd).toBe(root);
    const copy = (await call("session.duplicate", { sessionId })).summary;
    expect(path.dirname(copy.cwd)).toBe(root);
    fs.writeFileSync(path.join(copy.cwd, "report.md"), "copy");
    await call("session.delete", { sessionId });
    await call("session.delete", { sessionId: copy.id });
    const remaining = await call("session.list", {});
    expect(remaining).toHaveLength(1);
    const fresh = (await call("session.openBlank", { protectedIds: [] })).summary;
    expect(fresh.id).toBe(remaining[0]!.id);
    expect(path.dirname(fresh.cwd)).toBe(root);
    expect([seed.summary.cwd, copy.cwd]).not.toContain(fresh.cwd);
    expect(fs.readFileSync(path.join(root, "report.md"), "utf8")).toBe("legacy");
    expect(fs.readFileSync(path.join(copy.cwd, "report.md"), "utf8")).toBe("copy");
  });

  it("keeps allocation isolated if the configured directory is unavailable", async () => {
    fs.writeFileSync(root, "not a directory");
    const call = launch();
    const a = (await call("session.openBlank", { protectedIds: [] })).summary;
    const b = (await call("session.create", {})).summary;
    expect(a.cwd).not.toBe(b.cwd);
    for (const cwd of [a.cwd, b.cwd]) {
      expect(fs.statSync(cwd).isDirectory()).toBe(true);
      expect(path.dirname(cwd)).toBe(path.join(state, "Scratch"));
    }
    expect(fs.readFileSync(root, "utf8")).toBe("not a directory");
  });

  it("mirrors Scratch, project, copy and empty-list behavior in the preview", async () => {
    const client = createDesktopClient();
    try {
      await client.invoke("settings.update", { patch: { appearance: { defaultScratchDir: "D:\\Chats\\" } } });
      const a = (await client.invoke("session.create", {})).summary;
      expect(path.win32.dirname(a.cwd)).toBe("D:\\Chats");
      expect((await client.invoke("session.openBlank", { protectedIds: [] })).summary.id).toBe(a.id);
      const copy = (await client.invoke("session.duplicate", { sessionId: a.id })).summary;
      expect(copy.cwd).not.toBe(a.cwd);
      const project = await client.invoke("session.setWorkspace", { sessionId: a.id, projectId: "proj-zenshi" });
      expect(project.cwd).toBe("/workspace/zenshi");
      expect((await client.invoke("session.setWorkspace", { sessionId: a.id, projectId: null })).cwd).toBe(a.cwd);
      await client.invoke("settings.update", { patch: { appearance: { defaultScratchDir: "/new" } } });
      for (const { id } of await client.invoke("session.list", {})) await client.invoke("session.delete", { sessionId: id });
      const rows = await client.invoke("session.list", {});
      expect(rows).toHaveLength(1);
      expect(path.posix.dirname(rows[0]!.cwd)).toBe("/new");
    } finally {
      client.dispose();
    }
  });
});
