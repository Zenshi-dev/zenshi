import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { killProcessTree } from "../src/main/sidecar.js";
import { TerminalManager } from "../src/main/terminal-manager.js";
import { TerminalsTab } from "../src/renderer/components/aux-pane/TerminalsTab.js";
import { createDesktopClient, type ZenshiDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { TerminalSessions } from "../src/renderer/lib/terminal-sessions.js";
import type { TerminalSessionInfo } from "../src/shared/contracts.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("../src/main/sidecar.js", () => ({ killProcessTree: vi.fn() }));

function child(pid: number | undefined) {
  const pipe = () => Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  return Object.assign(new EventEmitter(), {
    pid, exitCode: null, stdout: pipe(), stderr: pipe(), stdin: { end: vi.fn(), write: vi.fn() },
  });
}

function setup(defaultCwd = "/project") {
  const processes: ReturnType<typeof child>[] = [];
  vi.mocked(spawn).mockImplementation(() => {
    const proc = child(processes.length + 100);
    processes.push(proc);
    return proc as unknown as ReturnType<typeof spawn>;
  });
  const bus = new EventEmitter();
  const onExit = vi.fn((event) => bus.emit("terminal:exit", event));
  const manager = new TerminalManager({ defaultCwd, onExit, onData: (chunk) => bus.emit("terminal:data", chunk) });
  const invoke = vi.fn(async (method: string, params: { terminalId: string; maxChars?: number }) => {
    switch (method) {
      case "terminal.list": return manager.list();
      case "terminal.create": return manager.create();
      case "terminal.kill": return { ok: manager.kill(params.terminalId) };
      case "terminal.getScrollback": return manager.getScrollbackSnapshot(params.terminalId, params.maxChars);
      default: throw new Error(method);
    }
  });
  const client = {
    invoke,
    on(type: string, handler: () => void) {
      bus.on(type, handler);
      return () => bus.off(type, handler);
    },
  } as unknown as ZenshiDesktopClient;
  const store = new TerminalSessions(client);
  const disconnect = store.connect();
  const text = () => store.snapshot().chunks.map((chunk) => chunk.data).join("");
  const draw = () => renderToStaticMarkup(
    <I18nProvider mode="en-US">
      <TerminalsTab terminals={store.list()} terminalSessions={store} client={client} />
    </I18nProvider>,
  );
  return { manager, store, client, bus, onExit, processes, invoke, disconnect, text, draw };
}

beforeEach(() => { vi.clearAllMocks(); });

describe("#200 terminal sessions", () => {
  it.each(["C:\\work\\project", "/home/test/project", "/Users/test/project"])("keeps the live shell, output and history across panel mounts in %s", async (cwd) => {
    const { manager, store, client, processes, draw, text, disconnect, bus } = setup(cwd);
    store.beginRestore()(manager.list());
    await store.create();
    const first = store.list()[0]!;
    processes[0]!.stdout.emit("data", "before mount\n");
    await store.hydrate(first.id);
    await store.create();
    const second = store.list()[1]!;
    await store.hydrate(second.id);
    expect(store.snapshot().activeId).toBe(second.id);
    processes[0]!.stdout.emit("data", "background\n");
    processes[1]!.emit("exit", 7, null);
    processes[1]!.stderr.emit("data", "last diagnostic\n");
    expect(store.list()).toEqual(manager.list());
    expect(store.snapshot().activeId).toBe(first.id);
    expect(draw()).toContain(`Interactive terminal ${first.title}`);
    expect(text()).toBe("before mount\nbackground\n");
    expect(manager.write(first.id, "echo ok\n")).toBe(true);
    expect(manager.write(second.id, "ignored")).toBe(false);
    store.select(second.id);
    expect(draw()).toContain("Exited (code 7)");
    expect(text()).toBe("last diagnostic\n");
    store.select(first.id);
    processes[0]!.stdout.emit("data", "away\n");
    await store.refresh();
    await store.hydrate(first.id);
    expect(draw()).toContain("away");
    expect(text()).toBe(manager.getScrollback(first.id));
    disconnect();
    expect(bus.listenerCount("terminal:exit")).toBe(0);
    expect(bus.listenerCount("terminal:data")).toBe(0);
    const remounted = new TerminalSessions(client);
    await remounted.refresh();
    expect(remounted.snapshot().activeId).toBe(first.id);
    await remounted.hydrate(first.id);
    expect(remounted.snapshot().chunks[0]?.data).toBe(text());
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("removes only the requested tab and ignores late output, exits and stale list replies", async () => {
    const { manager, store, processes, onExit, text } = setup();
    await store.create(); await store.create(); await store.create();
    const [a, b, c] = store.list() as [TerminalSessionInfo, TerminalSessionInfo, TerminalSessionInfo];
    store.select(b.id);
    await store.hydrate(b.id);
    processes[1]!.stdout.emit("data", "retained");
    const snapshot = manager.list();
    const restore = store.beginRestore();
    await store.remove(a.id);
    expect(killProcessTree).toHaveBeenCalledExactlyOnceWith(processes[0]!.pid);
    processes[0]!.emit("exit", null, "SIGTERM");
    processes[0]!.stdout.emit("data", "orphan");
    expect(onExit).not.toHaveBeenCalled();
    await store.create();
    store.select(b.id);
    restore(snapshot);
    expect(store.list()).toEqual(manager.list());
    expect(store.snapshot().activeId).toBe(b.id);
    expect(text()).toBe("retained");
    await store.remove(b.id);
    expect(store.snapshot().activeId).toBe(c.id);
    expect(manager.getScrollback(b.id)).toBe("");
    expect(manager.kill(b.id)).toBe(false);
  });

  it("keeps a newer selection when close completes after remount and a new shell", async () => {
    const { store, manager, invoke, processes, text } = setup();
    await store.create();
    const survivor = store.snapshot().activeId!;
    await store.hydrate(survivor);
    processes[0]!.stdout.emit("data", "kept");
    await store.create();
    const closing = store.snapshot().activeId!;
    const ack = Promise.withResolvers<{ ok: boolean }>();
    invoke.mockImplementationOnce(() => ack.promise);
    const pending = store.remove(closing);
    expect(manager.kill(closing)).toBe(true);
    await store.refresh();
    await store.create();
    store.select(survivor);
    ack.resolve({ ok: true });
    await pending;
    expect(store.list()).toEqual(manager.list());
    expect(store.snapshot().activeId).toBe(survivor);
    expect(text()).toBe("kept");
    invoke.mockResolvedValueOnce({ ok: false });
    await store.remove(survivor);
    expect(store.list()).toEqual(manager.list());
    expect(store.snapshot().activeId).toBe(survivor);
  });

  it("replays exits across bootstrap and a delayed create without reviving an exited shell", async () => {
    const { store, manager, processes, invoke, draw } = setup();
    const a = manager.create();
    const b = manager.create();
    const restore = store.beginRestore();
    const boot = manager.list();
    processes[0]!.emit("exit", null, "SIGTERM");
    restore(boot);
    expect(store.snapshot().activeId).toBe(b.id);
    store.select(a.id);
    expect(draw()).toContain("SIGTERM");
    expect(manager.resize(a.id, 80, 24)).toBe(false);
    await store.remove(a.id);
    expect(killProcessTree).not.toHaveBeenCalled();
    const delayed = Promise.withResolvers<TerminalSessionInfo>();
    invoke.mockImplementationOnce(() => delayed.promise);
    const creating = store.create();
    const created = manager.create();
    processes[2]!.emit("exit", 2, null);
    delayed.resolve(created);
    await creating;
    expect(store.list()).toEqual(manager.list());
    expect(store.snapshot().activeId).toBe(b.id);
  });

  it("keeps the latest selection and list when create and refresh replies arrive out of order", async () => {
    const { store, manager, invoke, processes } = setup();
    await store.create();
    const first = store.list()[0]!;
    const oldList = Promise.withResolvers<readonly TerminalSessionInfo[]>();
    invoke.mockImplementationOnce(() => oldList.promise);
    const pendingList = store.refresh();
    const delayed = Promise.withResolvers<TerminalSessionInfo>();
    invoke.mockImplementationOnce(() => delayed.promise);
    const creating = store.create();
    const created = manager.create();
    await store.refresh();
    store.select(first.id);
    delayed.resolve(created);
    await creating;
    oldList.resolve([]);
    await pendingList;
    expect(store.list()).toEqual(manager.list());
    expect(store.snapshot().activeId).toBe(first.id);
    processes[1]!.emit("exit", 0, null);
    expect(store.snapshot().activeId).toBe(first.id);
    invoke.mockRejectedValueOnce(new Error("list unavailable"));
    await store.refresh();
    expect(store.list()).toEqual(manager.list());
  });

  it.each([true, false])("merges live output exactly once around a scrollback snapshot (includes live %s)", async (includesLive) => {
    const { manager, store, processes, invoke, text, bus } = setup();
    await store.create();
    const id = store.snapshot().activeId!;
    const proc = processes[0]!;
    proc.stdout.emit("data", "a".repeat(64_000) + "🙂same");
    const before = manager.getScrollbackSnapshot(id, 64_000);
    const delayed = Promise.withResolvers<typeof before>();
    invoke.mockImplementationOnce(() => delayed.promise);
    const hydrating = store.hydrate(id);
    proc.stderr.emit("data", "same");
    const after = manager.getScrollbackSnapshot(id, 64_000);
    delayed.resolve(includesLive ? after : before);
    await hydrating;
    expect(text()).toBe(includesLive ? after.scrollback : `${before.scrollback}same`);
    expect(store.snapshot().chunks.at(-1)?.stream).toBe("stderr");
    bus.emit("terminal:data", { terminalId: id, data: "same", stream: "stderr", offset: after.offset });
    expect(text().endsWith("🙂samesame")).toBe(true);
  });

  it.each(["clear", "close"])("does not restore discarded output after %s during hydration", async (action) => {
    const { store, invoke, text } = setup();
    await store.create();
    const id = store.snapshot().activeId!;
    const delayed = Promise.withResolvers<{ scrollback: string; offset: number }>();
    invoke.mockImplementationOnce(() => delayed.promise);
    const pending = store.hydrate(id);
    if (action === "clear") store.clear(id);
    else await store.remove(id);
    delayed.resolve({ scrollback: "discarded", offset: 9 });
    await pending;
    expect(text()).toBe("");
    expect(store.snapshot().activeId).toBe(action === "clear" ? id : null);
  });

  it("reports a failed spawn once and retains the diagnostic for the next mount", async () => {
    const { store, manager, onExit, text } = setup();
    const failed = child(undefined);
    vi.mocked(spawn).mockReturnValueOnce(failed as unknown as ReturnType<typeof spawn>);
    await store.create();
    const id = store.snapshot().activeId!;
    failed.emit("error", new Error("spawn failed"));
    failed.emit("exit", 0, null);
    expect(onExit).toHaveBeenCalledExactlyOnceWith({ terminalId: id, exitCode: 1, signal: null });
    expect(store.list()).toEqual(manager.list());
    await store.hydrate(id);
    expect(text()).toContain("Shell error: spawn failed");
  });

  it("recovers the preview bridge's early output and drops only closed sessions", async () => {
    const client = createDesktopClient();
    const store = new TerminalSessions(client);
    const disconnect = store.connect();
    try {
      await store.refresh();
      const original = store.list()[0]!;
      await store.create("/demo");
      const id = store.snapshot().activeId!;
      await store.hydrate(id);
      expect(store.snapshot().chunks[0]?.data).toContain("/demo");
      await store.remove(id);
      expect(store.list()).toEqual([original]);
      expect(store.snapshot().activeId).toBe(original.id);
    } finally { disconnect(); client.dispose(); }
  });
});
