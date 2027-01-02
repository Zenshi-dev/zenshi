import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserWindow } from "electron";
import { computerOverlayLabels, type ComputerOverlayFrame } from "../shared/computer-overlay.js";
import type { ComputerOverlayState, ComputerPlatform } from "../shared/computer-types.js";
import { COMPUTER_CONTROL_HTML, COMPUTER_RIM_HTML } from "./computer-overlay-html.js";

interface Layer {
  readonly win: BrowserWindow;
  readonly control: boolean;
  bounds: Electron.Rectangle;
  loaded: boolean;
  rendered: number;
}

interface OverlayRuntime {
  readonly BrowserWindow: new (options: Electron.BrowserWindowConstructorOptions) => BrowserWindow;
  readonly screen: Electron.Screen;
}

export function controlBounds(area: Electron.Rectangle, point: Electron.Point, measured = 280): Electron.Rectangle {
  // Work areas and BrowserWindow geometry use device-independent pixels, even on mixed-DPI desktops.
  const margin = Math.max(0, Math.min(20, Math.round(Math.min(area.width, area.height) / 70), Math.floor((area.height - 40) / 2)));
  const preferred = Number.isFinite(measured) ? Math.max(152, Math.min(420, Math.ceil(measured))) : 280;
  const width = Math.max(1, Math.min(preferred, area.width - margin * 2));
  const height = Math.max(1, Math.min(40, area.height));
  const x = area.x + area.width - width - margin;
  const y = area.y + margin;
  // Move away from the action before injecting input, including on negative-origin displays.
  const overlaps = point.x >= x - 16 && point.y <= y + height + 16;
  return { x, y: overlaps ? area.y + area.height - height - margin : y, width, height };
}

/** Owns both windows for one active desktop session. No DesktopCapturer or WebGL. */
export class ComputerDesktopOverlay {
  private layers: Layer[] = [];
  private state?: ComputerOverlayState;
  private isZh = false;
  private point?: Electron.Point;
  private frame?: ComputerOverlayFrame;
  private revision = 0;
  private theme: ComputerOverlayFrame["theme"] = "system";
  private measuredWidth?: number;
  private area?: Electron.Rectangle;
  private displayId?: number;

  isOnDisplay(id: number): boolean {
    return id === this.displayId && this.layers.length === 2;
  }
  private ready = Promise.resolve(false);
  private resolve?: (visible: boolean) => void;
  private timeout?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly runtime: OverlayRuntime,
    private readonly platform: ComputerPlatform,
    private readonly onStop: () => void,
  ) {}

  waitUntilVisible(): Promise<boolean> {
    return this.ready;
  }

  update(state: ComputerOverlayState, isZh: boolean, theme: ComputerOverlayFrame["theme"] = "system"): void {
    this.theme = theme;
    if (!state.active) return this.destroy();
    this.state = state;
    this.isZh = isZh;
    this.refresh();
  }

  private readonly refresh = () => {
    if (!this.state) return;
    const { screen } = this.runtime;
    const { cursor, phase, animate, accentColor } = this.state;
    this.revision++;
    if (!this.resolve) {
      this.ready = new Promise<boolean>((resolve) => { this.resolve = resolve; });
      this.timeout = setTimeout(this.fail, 5000);
      this.timeout.unref?.();
    }
    try {
      if (cursor.isActive && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) {
        const point = { x: Math.round(cursor.x), y: Math.round(cursor.y) };
        this.point = this.platform === "darwin" ? point : screen.screenToDipPoint(point);
      }
      if (!this.point) {
        try {
          this.point = screen.getCursorScreenPoint();
        } catch {
          // Compositors can withhold global pointer coordinates.
          const primary = screen.getPrimaryDisplay().bounds;
          this.point = { x: primary.x, y: primary.y };
        }
      }
      const { bounds, workArea, id } = screen.getDisplayNearestPoint(this.point);
      this.area = workArea;
      this.displayId = id;
      const control = controlBounds(workArea, this.point, this.measuredWidth);
      this.frame = {
        ...computerOverlayLabels(this.state, this.isZh),
        lang: this.isZh ? "zh" : "en",
        theme: this.theme,
        phase: phase ?? "operating",
        animate: animate !== false,
        accent: /^#[\da-f]{6}$/i.test(accentColor) ? accentColor : "#3a83f7",
        cursor: cursor.isActive && phase === "operating"
          ? { x: this.point.x - bounds.x, y: this.point.y - bounds.y }
          : null,
      };
      if (!this.layers.length) {
        screen.on("display-metrics-changed", this.refresh);
        screen.on("display-removed", this.refresh);
        this.createLayer(false, bounds);
        this.createLayer(true, control);
      } else {
        for (const layer of this.layers) {
          const next = layer.control ? control : bounds;
          const prev = layer.bounds;
          if (next.x !== prev.x || next.y !== prev.y || next.width !== prev.width || next.height !== prev.height) {
            layer.win.setBounds(next);
            layer.bounds = next;
          }
          if (layer.loaded) this.sendFrame(layer);
        }
      }
    } catch {
      // Defer controller re-entry until its state transition has completed.
      queueMicrotask(this.fail);
    }
  };

  private createLayer(control: boolean, bounds: Electron.Rectangle): void {
    const win = new this.runtime.BrowserWindow({
      ...bounds,
      show: false, transparent: true, frame: false, backgroundColor: "#00000000",
      alwaysOnTop: true, skipTaskbar: true, focusable: false, hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, roundedCorners: false, enableLargerThanScreen: true,
      ...(this.platform === "darwin" ? { type: "panel", acceptFirstMouse: true } : {}),
      webPreferences: {
        preload: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../preload/computer-overlay.cjs"),
        sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      },
    });
    const layer = { win, control, bounds, loaded: false, rendered: 0 };
    this.layers.push(layer);
    if (!control) win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, "screen-saver");
    if (this.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.setHiddenInMissionControl(true);
    }
    const contents = win.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    const ownsFrame = (event: Electron.IpcMainEvent) => this.layers.includes(layer)
      && event.sender === contents && event.senderFrame === contents.mainFrame;
    if (control) contents.ipc.on("computer-hud:stop", (event) => {
      if (ownsFrame(event)) this.onStop();
    });
    contents.ipc.on("computer-hud:rendered", (event, revision: number, measured?: number) => {
      if (!ownsFrame(event) || revision !== this.revision) return;
      if (control && typeof measured === "number" && Number.isFinite(measured) && measured > 0 && this.area && this.point) {
        this.measuredWidth = measured;
        const next = controlBounds(this.area, this.point, measured);
        if (layer.bounds.width !== next.width || layer.bounds.y !== next.y || layer.bounds.x !== next.x) {
          try {
            win.setBounds(next);
            layer.bounds = next;
          } catch {
            this.fail();
            return;
          }
        }
      }
      layer.rendered = revision;
      if (this.layers.length !== 2 || !this.layers.every((item) => item.rendered === revision)) return;
      try {
        for (const item of this.layers) {
          if (!item.win.isVisible()) item.win.showInactive();
        }
        this.checkVisible();
      } catch {
        this.fail();
      }
    });
    const lost = () => { if (this.layers.includes(layer)) this.fail(); };
    win.on("show", this.checkVisible);
    win.once("closed", lost);
    win.once("hide", lost);
    contents.once("render-process-gone", lost);
    contents.once("preload-error", lost);
    win.once("unresponsive", lost);
    const html = control ? COMPUTER_CONTROL_HTML : COMPUTER_RIM_HTML;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(() => {
      if (!this.layers.includes(layer)) return;
      layer.loaded = true;
      this.sendFrame(layer);
    }).catch(lost);
  }

  private sendFrame(layer: Layer): void {
    layer.win.webContents.send("computer-hud:frame", this.revision, this.frame);
  }

  private readonly checkVisible = () => {
    if (this.layers.length === 2 && this.layers.every(
      (item) => item.rendered === this.revision && item.win.isVisible(),
    )) this.finish(true);
  };

  private finish(visible: boolean): void {
    clearTimeout(this.timeout);
    this.resolve?.(visible);
    this.resolve = undefined;
  }

  private readonly fail = () => {
    if (!this.state) return;
    this.destroy();
    this.onStop();
  };

  destroy(): void {
    this.state = this.frame = this.point = this.area = undefined;
    this.measuredWidth = this.displayId = undefined;
    this.finish(false);
    this.ready = Promise.resolve(false);
    this.runtime.screen.off("display-metrics-changed", this.refresh);
    this.runtime.screen.off("display-removed", this.refresh);
    for (const { win } of this.layers.splice(0)) {
      if (!win.isDestroyed()) win.destroy();
    }
  }
}
