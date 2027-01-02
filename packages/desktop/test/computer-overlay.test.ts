import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputerOverlayFrame } from "../src/shared/computer-overlay.js";
import type { ComputerOverlayState } from "../src/shared/computer-types.js";
import { ComputerDesktopOverlay } from "../src/main/computer-overlay.js";
import { ComputerController } from "../src/main/computer-controller.js";
import { normalizeComputerUseSettings } from "../src/main/computer-policy.js";

// Keep both Electron and desktop input out of this test process. The controller
// lazily loads Electron via createRequire rather than a static module import.
const runtime = vi.hoisted(() => ({ electron: {} }));
vi.mock("node:module", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:module")>();
  return {
    ...actual,
    createRequire: (url: string) => (id: string) => id === "electron"
      ? runtime.electron : actual.createRequire(url)(id),
  };
});

const initial: ComputerOverlayState = {
  active: true, phase: "operating", action: "click", animate: true,
  appName: "Notes", accentColor: "#5799ee", usingLabel: "Using", escLabel: "Esc to stop",
  escapeRegistered: true, pipHidden: true, placement: "top-end",
  cursor: { isActive: true, x: -1200, y: 300 },
};

function setup(autoAcknowledge = true) {
  const windows: MockWindow[] = [];
  class MockWindow extends EventEmitter {
    visible = false;
    destroyed = false;
    bounds: Electron.Rectangle;
    frames: ComputerOverlayFrame[] = [];
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {},
      ipc: new EventEmitter(),
      setWindowOpenHandler: vi.fn(),
      send: vi.fn((channel: string, revision: number, data: ComputerOverlayFrame) => {
        if (channel !== "computer-hud:frame") throw new Error("Unexpected IPC");
        this.frames.push(data);
        if (autoAcknowledge) this.ack(revision);
      }),
    });
    constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
      super();
      const { x, y, width, height } = options;
      this.bounds = { x: x!, y: y!, width: width!, height: height! };
      windows.push(this);
    }
    get event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame }; }
    ack(revision: number) {
      this.webContents.ipc.emit("computer-hud:rendered", this.event, revision);
    }
    loadURL = vi.fn(async (_url: string) => undefined);
    setBounds = vi.fn((bounds: Electron.Rectangle) => { this.bounds = bounds; });
    setIgnoreMouseEvents = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setHiddenInMissionControl = vi.fn();
    isVisible = () => this.visible;
    showInactive = vi.fn(() => { this.visible = true; this.emit("show"); });
    isDestroyed = () => this.destroyed;
    destroy = vi.fn(() => { this.destroyed = true; this.visible = false; this.emit("closed"); });
  }
  const screen = Object.assign(new EventEmitter(), {
    getCursorScreenPoint: vi.fn(() => ({ x: 50, y: 140 })),
    screenToDipPoint: vi.fn(({ x, y }: Electron.Point) => ({ x: x / 2, y: y / 2 })),
    getDisplayNearestPoint: vi.fn(({ x }: Electron.Point) => {
      const bounds = { x: x < 0 ? -1440 : 0, y: 0, width: 1440, height: 900 };
      return { id: x < 0 ? 2 : 1, bounds, workArea: { ...bounds, y: 20, height: 840 } };
    }),
  });
  const globalShortcut = {
    register: vi.fn((_key: string, _callback: () => void) => true),
    unregister: vi.fn(),
  };
  Object.assign(runtime.electron, {
    app: { isReady: () => true, getLocale: () => "en-US" },
    BrowserWindow: MockWindow, screen, globalShortcut,
  });
  const onStop = vi.fn();
  const hud = new ComputerDesktopOverlay(
    runtime.electron as ConstructorParameters<typeof ComputerDesktopOverlay>[0], "win32", onStop,
  );
  return { windows, screen, globalShortcut, onStop, hud };
}

afterEach(() => vi.unstubAllEnvs());

describe("Desktop control overlay", () => {
  it("matches capture by handle even with duplicate titles and never falls back to a screen (#208)", async () => {
    const source = (id: string) => ({
      id, name: "Editor", thumbnail: { isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toDataURL: () => id },
    });
    const getSources = vi.fn(async () => [source("screen:0:0"), source("window:420:0"), source("window:42:0")]);
    Object.assign(runtime.electron, { desktopCapturer: { getSources } });
    const controller = new ComputerController({ configPath: "unused-test-config.json", platform: "win32" });
    const capture = controller as unknown as {
      backendCaptureScreenshots(win: { app: string; id: number; title: string }): Promise<{ url: string }[]>;
    };
    try {
      const win = { app: "Editor", title: "Editor", id: 42 };
      expect(await capture.backendCaptureScreenshots(win)).toMatchObject([{ url: "window:42:0" }]);
      expect(getSources).toHaveBeenCalledWith(expect.objectContaining({ types: ["window"] }));
      expect(await capture.backendCaptureScreenshots({ ...win, id: 43 })).toEqual([]);
      expect(await capture.backendCaptureScreenshots({ app: "desktop", title: "", id: 0 })).toMatchObject([{ url: "screen:0:0" }]);
    } finally {
      controller.dispose();
      Reflect.deleteProperty(runtime.electron, "desktopCapturer");
    }
  });

  it("leaves a usable desktop control when global shortcuts are disabled", async () => {
    vi.stubEnv("ZENSHI_DISABLE_GLOBAL_SHORTCUTS", "1");
    const { globalShortcut, windows } = setup();
    const controller = new ComputerController({ configPath: "unused-test-config.json", platform: "linux" });
    const lifecycle = controller as unknown as {
      registerEscapeHotkey(): void;
      updateOverlay(data: Partial<ComputerOverlayState>): void;
      waitForOverlay(): Promise<boolean>;
    };
    lifecycle.registerEscapeHotkey();
    lifecycle.updateOverlay(initial);
    expect(await lifecycle.waitForOverlay()).toBe(true);
    expect(globalShortcut.register).not.toHaveBeenCalled();
    expect(windows[1]!.frames[0]).toMatchObject({ esc: "", stop: "Stop" });
    controller.dispose();
  });
  it("keeps a click-through rim and an independent stop button on the target display", async () => {
    const { windows, hud, screen, onStop } = setup();
    hud.update(initial, false);
    expect(await hud.waitUntilVisible()).toBe(true);
    expect(windows).toHaveLength(2);
    const [rim, control] = windows;
    for (const win of windows) {
      expect(win.options).toMatchObject({
        show: false, focusable: false, transparent: true, alwaysOnTop: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
      });
      expect(win.options.webPreferences?.preload).toMatch(/computer-overlay\.cjs$/);
      expect(win.showInactive).toHaveBeenCalledOnce();
      expect(win.bounds.x).toBeLessThan(0);
      expect(win.webContents.setWindowOpenHandler.mock.calls[0]?.[0]()).toEqual({ action: "deny" });
      const preventDefault = vi.fn();
      win.webContents.emit("will-navigate", { preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
    }
    expect(rim!.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(control!.setIgnoreMouseEvents).not.toHaveBeenCalled();
    expect(control!.bounds).toMatchObject({ width: 280, height: 40 });
    expect(control!.bounds.width).toBeLessThan(rim!.bounds.width);
    expect(rim!.frames[0]?.cursor).toEqual({ x: 840, y: 150 });
    expect(control!.frames[0]).toMatchObject({ stop: "Stop", detail: "Click · Notes" });
    const html = decodeURIComponent(rim!.loadURL.mock.calls[0]![0]);
    expect(html).toContain("prefers-reduced-motion: no-preference");
    expect(html).toContain('[data-phase="operating"][data-animate="true"]');
    expect(html.match(/class="edge/g)).toHaveLength(4);
    expect(html).not.toContain("Notes");
    expect(decodeURIComponent(control!.loadURL.mock.calls[0]![0])).toContain('<button type="button" id="stop">');

    // A point under the normal top-end control moves the button to the bottom.
    hud.update({ ...initial, cursor: { isActive: true, x: 2600, y: 80 } }, true);
    expect(await hud.waitUntilVisible()).toBe(true);
    expect(rim!.bounds.x).toBe(0);
    expect(control!.bounds.y).toBeGreaterThan(700);
    expect(control!.frames.at(-1)).toMatchObject({ detail: "点击 · Notes", stop: "停止" });
    for (const win of windows) expect(win.loadURL).toHaveBeenCalledOnce();
    rim!.webContents.ipc.emit("computer-hud:stop", rim!.event);
    control!.webContents.ipc.emit("computer-hud:stop", { ...control!.event, senderFrame: {} });
    expect(onStop).not.toHaveBeenCalled();
    control!.webContents.ipc.emit("computer-hud:stop", control!.event);
    expect(onStop).toHaveBeenCalledOnce();
    hud.destroy();
    expect(screen.listenerCount("display-metrics-changed")).toBe(0);
    expect(screen.listenerCount("display-removed")).toBe(0);
    for (const win of windows) expect(win.destroy).toHaveBeenCalledOnce();
    control!.webContents.ipc.emit("computer-hud:stop", control!.event);
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("waits for both layers, ignores stale frame receipts and cancels outstanding loads", async () => {
    const { hud, windows } = setup(false);
    hud.update({ ...initial, phase: "waiting" }, false);
    const ready = hud.waitUntilVisible();
    hud.update({ ...initial, phase: "observing", animate: false }, false);
    await Promise.resolve();
    windows[0]!.ack(1);
    windows[1]!.ack(2);
    expect(windows[0]!.isVisible()).toBe(false);
    windows[0]!.ack(2);
    expect(await ready).toBe(true);
    expect(windows[0]!.frames.at(-1)).toMatchObject({ phase: "observing", animate: false, cursor: null });
    hud.update({ ...initial, phase: "thinking" }, false);
    const pending = hud.waitUntilVisible();
    hud.destroy();
    expect(await pending).toBe(false);
    windows[0]!.ack(3);
    expect(windows[0]!.showInactive).toHaveBeenCalledOnce();
    hud.update(initial, false);
    const loading = hud.waitUntilVisible();
    hud.destroy();
    expect(await loading).toBe(false);
    expect(windows.at(-1)!.showInactive).not.toHaveBeenCalled();
  });

  it("sizes only from a current control measurement, retaining the anchored stop target", async () => {
    const { windows, hud } = setup(false);
    hud.update(initial, false, "dark");
    await Promise.resolve();
    const [rim, control] = windows;
    const end = control!.bounds.x + control!.bounds.width;
    const report = (revision: number, width: number) => control!.webContents.ipc.emit("computer-hud:rendered", control!.event, revision, width);
    report(0, 182);
    rim!.webContents.ipc.emit("computer-hud:rendered", rim!.event, 1, 999);
    expect(control!.bounds.width).toBe(280);
    report(1, 219.5);
    expect(await hud.waitUntilVisible()).toBe(true);
    expect(control!.bounds.width).toBe(220);
    expect(control!.bounds.x + control!.bounds.width).toBe(end);
    expect(control!.frames[0]?.theme).toBe("dark");
    hud.destroy();
  });

  it("suppresses the extra app badge only while the native control is on that display", async () => {
    setup();
    let display = 2;
    const controller = new ComputerController({ configPath: "unused-test-config.json", platform: "win32", getAppDisplayId: () => display });
    (controller as unknown as { updateOverlay(patch: ComputerOverlayState): void }).updateOverlay({ ...initial, pipHidden: false });
    expect(controller.getSnapshot().overlay.pipHidden).toBe(true);
    display = 1;
    controller.refreshAppDisplay();
    expect(controller.getSnapshot().overlay.pipHidden).toBe(false);
    controller.setOverlayVisibility(true);
    expect(controller.getSnapshot().overlay.pipHidden).toBe(true);
    controller.dispose();
  });

  it("fails closed if the control renderer disappears", async () => {
    const { hud, windows, onStop } = setup();
    hud.update(initial, false);
    expect(await hud.waitUntilVisible()).toBe(true);
    windows[1]!.webContents.emit("render-process-gone");
    expect(onStop).toHaveBeenCalledOnce();
    expect(await hud.waitUntilVisible()).toBe(false);
    for (const win of windows) expect(win.destroyed).toBe(true);
  });

  it.each([true, false])("routes the button and actual shortcut registration (%s) to controller.stop", async (registered) => {
    const { globalShortcut, windows } = setup();
    globalShortcut.register.mockReturnValue(registered);
    const controller = new ComputerController({
      configPath: "unused-test-config.json",
      platform: "darwin",
      getAppearance: () => ({ locale: "zh-CN", reducedMotion: true }),
    });
    const stop = vi.spyOn(controller, "stop");
    const lifecycle = controller as unknown as {
      registerEscapeHotkey(): void;
      updateOverlay(data: Partial<ComputerOverlayState>): void;
      waitForOverlay(): Promise<boolean>;
    };
    lifecycle.registerEscapeHotkey();
    lifecycle.updateOverlay({ ...initial, phase: "waiting" });
    expect(await lifecycle.waitForOverlay()).toBe(true);
    const control = windows[1]!;
    expect(control.setVisibleOnAllWorkspaces).toHaveBeenCalled();
    expect(control.frames[0]).toMatchObject({
      animate: false, label: "等待你的确认", esc: registered ? "按 Esc 停止" : "",
    });
    expect(controller.getSnapshot().overlay.escapeRegistered).toBe(registered);
    if (registered) globalShortcut.register.mock.calls[0]![1]();
    else control.webContents.ipc.emit("computer-hud:stop", control.event);
    expect(stop).toHaveBeenCalledOnce();
    expect(controller.getSnapshot().overlay).toMatchObject({ active: false, escapeRegistered: false, escLabel: "" });
    expect(globalShortcut.unregister).toHaveBeenCalledTimes(registered ? 1 : 0);
    expect(windows.every((win) => win.destroyed)).toBe(true);
    controller.dispose();
  });

  it("blocks backend input until both windows are visible and honors stop during startup", async () => {
    const { windows } = setup(false);
    const controller = new ComputerController({ configPath: "unused-test-config.json", platform: "linux" });
    const internal = controller as unknown as {
      settings: ReturnType<typeof normalizeComputerUseSettings>;
      dispatchBackendAction: ReturnType<typeof vi.fn>;
    };
    internal.settings = normalizeComputerUseSettings({ enabled: true, alwaysAllowedAppIds: ["Notes"] });
    internal.dispatchBackendAction = vi.fn().mockResolvedValue({ ok: true, action: "click" });
    controller.beginTurn("s", "t");
    const request = { action: "click" as const, app: "Notes", x: 120, y: 200, sessionId: "s", turnId: "t" };
    const pending = controller.executeAction(request);
    await Promise.resolve();
    await Promise.resolve();
    expect(internal.dispatchBackendAction).not.toHaveBeenCalled();
    const [rim, control] = windows;
    expect(control!.frames.at(-1)).toMatchObject({ phase: "operating" });
    rim!.ack(rim!.webContents.send.mock.calls.at(-1)![1]);
    expect(internal.dispatchBackendAction).not.toHaveBeenCalled();
    control!.webContents.ipc.emit("computer-hud:stop", control!.event);
    expect((await pending).ok).toBe(false);
    control!.ack(control!.webContents.send.mock.calls.at(-1)![1]);
    expect((await controller.executeAction(request)).ok).toBe(false);
    expect(internal.dispatchBackendAction).not.toHaveBeenCalled();
    expect(controller.getSnapshot().overlay.phase).toBe("stopped");
    expect(windows.every((win) => win.destroyed)).toBe(true);
    controller.dispose();
  });

  it("reuses the HUD between actions and immediately removes it at the end of a turn", async () => {
    const { windows, globalShortcut } = setup();
    const controller = new ComputerController({ configPath: "unused-test-config.json", platform: "win32" });
    const internal = controller as unknown as {
      settings: ReturnType<typeof normalizeComputerUseSettings>;
      dispatchBackendAction: ReturnType<typeof vi.fn>;
    };
    internal.settings = normalizeComputerUseSettings({ enabled: true });
    internal.dispatchBackendAction = vi.fn(async () => {
      expect(windows.every((win) => win.visible)).toBe(true);
      expect(windows[1]!.frames.at(-1)).toMatchObject({ phase: "observing" });
      return { ok: true, action: "list_windows" };
    });
    controller.beginTurn("s", "t");
    for (let i = 0; i < 2; i++) {
      expect((await controller.executeAction({ action: "list_windows", sessionId: "s", turnId: "t" })).ok).toBe(true);
      expect(windows[1]!.frames.at(-1)).toMatchObject({ phase: "thinking", animate: true });
    }
    expect(windows).toHaveLength(2);
    for (const win of windows) {
      expect(win.loadURL).toHaveBeenCalledOnce();
      expect(win.setBounds).not.toHaveBeenCalled();
    }
    expect(globalShortcut.register).toHaveBeenCalledOnce();
    controller.endTurn("s");
    expect(controller.getSnapshot().overlay).toMatchObject({ active: false, phase: "ended", escapeRegistered: false });
    for (const win of windows) expect(win.destroy).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("preserves static mode through unrelated settings changes and rejects invalid toggles", () => {
    const base = normalizeComputerUseSettings({ animateOverlay: false });
    expect(normalizeComputerUseSettings({ animateOverlay: "on" }, base).animateOverlay).toBe(false);
    expect(normalizeComputerUseSettings({ alwaysHidePip: true }, base).animateOverlay).toBe(false);
    expect(normalizeComputerUseSettings({}).animateOverlay).toBe(true);
  });
});
