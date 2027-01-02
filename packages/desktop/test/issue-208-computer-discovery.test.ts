import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerController } from "../src/main/computer-controller.js";
import { dispatchComputerRequest } from "../src/main/sidecar.js";
import {
  COMPUTER_ERROR_CODES as codes,
  type ComputerActionRequest,
  type ComputerApprovalDecision,
  type ComputerWindow,
} from "../src/shared/computer-types.js";

const target = { id: 42, app: "Editor", title: "Untitled - Editor" };
const other = { id: 73, app: "Viewer", title: "Preview" };
const defaults = {
  app: "Editor", click_count: 1, element_index: 0, from_x: 0, from_y: 0, id: 0,
  include_screenshot: false, include_text: false, key: "", max_duration_ms: 0,
  mouse_button: "left", screenshotId: "", scrollX: 0, scrollY: 0, secondary_action: "",
  text: "", to_x: 0, to_y: 0, value: "", window: { app: "Editor", id: 0, title: "Editor" }, x: 0, y: 0,
} as const;
const owner = { summary: { id: "local" }, remoteSessionId: "rpc", activeRunToken: "turn" };
const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.restoreAllMocks();
});

// Keep the real turn binding, gates, approvals and action dispatcher. No native desktop calls.
function fixture(appshotsEnabled = false, decision: ComputerApprovalDecision = "allow_once") {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-discovery-"));
  const approvals: string[] = [];
  const controller = new ComputerController({
    configPath: path.join(folder, "computer.json"), platform: "win32",
    onApprovalRequest(event) {
      approvals.push(event.appId);
      controller.resolveApproval(event.requestId, decision);
    },
  });
  cleanup.push(() => { controller.dispose(); fs.rmSync(folder, { recursive: true, force: true }); });
  controller.updateSettings({ enabled: true, appshotsEnabled });
  controller.beginTurn(owner.summary.id, owner.activeRunToken);
  const list = vi.fn(async (): Promise<ComputerWindow[]> => [target, other]);
  const capture = vi.fn(async (_window: ComputerWindow) => [{ id: "shot", url: "data:image/png;base64,AA==", zIndex: 0 }]);
  const read = vi.fn(async (_window: ComputerWindow) => ({ tree: "[0] Document" }));
  const click = vi.fn(async () => {});
  const type = vi.fn(async () => ({ ok: true, action: "type_text" }));
  Object.assign(controller, {
    backendListWindows: list, backendCaptureScreenshots: capture, backendReadAccessibility: read,
    backendClick: click, backendTypeText: type,
  });
  const call = (req: ComputerActionRequest) => dispatchComputerRequest([owner], {
    ...req, sessionId: owner.remoteSessionId, turnId: owner.activeRunToken,
  }, controller);
  return { controller, call, approvals, list, capture, read, click, type };
}

describe("initial Computer Use observation (#208)", () => {
  it.each([false, true])("lists, filters and resolves a real handle with Appshots=%s", async (appshots) => {
    const { call, approvals, capture, read, controller } = fixture(appshots);
    expect(await call({ action: "list_apps" })).toMatchObject({ ok: true, data: [{ id: "Editor" }, { id: "Viewer" }] });
    expect(await call({ action: "list_windows" })).toMatchObject({ ok: true, data: [target, other] });
    expect(await call({ ...defaults, action: "list_windows" })).toMatchObject({ ok: true, data: [target] });
    expect(await call({ ...defaults, action: "list_apps" })).toMatchObject({ ok: true, data: [{ id: "Editor", windows: [target] }] });
    expect(await call({ ...defaults, action: "get_window" })).toMatchObject({ ok: true, data: target });
    expect(approvals).toEqual([]);
    expect(controller.getSnapshot().overlay.cursor.isActive).toBe(false);
    expect(await call({ ...defaults, action: "get_window_state", id: target.id })).toMatchObject({
      ok: true, data: { window: target, screenshots: [], accessibility: null },
    });
    expect(approvals).toEqual([target.app]);
    expect(capture).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("can start directly with a handle, or resolve a named app with a zero placeholder", async () => {
    const { call, capture, read } = fixture();
    expect(await call({ ...defaults, action: "get_window_state", window: target, include_screenshot: true, include_text: true }))
      .toMatchObject({ ok: true, data: { window: target, screenshots: [{ id: "shot" }], accessibility: { tree: "[0] Document" } } });
    expect(await call({ ...defaults, action: "get_window_state", screenshotId: "old" })).toMatchObject({ ok: true, data: { window: target } });
    expect(capture).toHaveBeenCalledExactlyOnceWith(target);
    expect(read).toHaveBeenCalledOnce();
  });

  it("reports missing or mismatched targets without capturing a different window", async () => {
    const { call, capture, read } = fixture();
    for (const action of ["list_apps", "list_windows"] as const) {
      expect(await call({ action, app: "Absent", element_index: 0, id: 0 })).toMatchObject({ ok: true, data: [] });
    }
    for (const query of [{ app: "Absent", id: 0 }, { app: "Editor", id: 91 }, { app: "Editor", id: other.id }]) {
      expect(await call({ action: "get_window_state", ...query })).toMatchObject({ ok: false, error: expect.stringMatching(/matching window/i) });
    }
    expect(capture).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("still requires approval and checks the actual window before observation", async () => {
    const denied = fixture(false, "deny");
    expect(await denied.call({ ...defaults, action: "get_window_state", window: target })).toMatchObject({ ok: false, errorCode: codes.DENIED });
    expect(denied.approvals).toEqual([target.app]);
    expect(denied.capture).not.toHaveBeenCalled();
    const { call, list, capture, read } = fixture();
    list.mockResolvedValueOnce([{ ...target, title: "Windows Default Lock Screen" }]);
    expect(await call({ action: "get_window_state", window: target })).toMatchObject({ ok: false, errorCode: codes.LOCKED });
    list.mockResolvedValueOnce([{ ...target, app: "PowerShell" }]);
    expect(await call({ action: "get_window_state", id: target.id })).toMatchObject({ ok: false, errorCode: codes.BLOCKED_APP });
    expect(capture).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps element zero, stale token checks and observe-act-refresh on clicks and typing", async () => {
    const { call, click, type, approvals } = fixture();
    const point = { window: target, x: 0, y: 0, element_index: 0 };
    const stale = { ok: false, errorCode: codes.STALE_STATE };
    expect(await call({ ...point, action: "click" })).toMatchObject(stale);
    expect(await call({ ...point, action: "type_text", text: "Hello" })).toMatchObject(stale);
    expect(approvals).toEqual([]);
    expect(await call({ action: "get_window_state", window: target })).toMatchObject({ ok: true });
    expect(await call({ ...point, action: "click", screenshotId: "" })).toMatchObject(stale);
    expect(await call({ ...point, action: "click", element_index: 1 })).toMatchObject(stale);
    expect(await call({ ...point, action: "click", screenshotId: "shot" })).toMatchObject({ ok: true });
    expect(await call({ ...point, action: "type_text", text: "Hello", screenshotId: "shot" })).toMatchObject(stale);
    expect(await call({ ...defaults, window: target, action: "get_window_state", include_screenshot: true, include_text: true })).toMatchObject({ ok: true });
    expect(await call({ ...point, action: "type_text", text: "Hello", screenshotId: "shot" })).toMatchObject({ ok: true });
    expect(click).toHaveBeenCalledOnce();
    expect(type).toHaveBeenCalledOnce();
  });

  it("refreshes text alone without reusing a former screenshot or inventing one", async () => {
    const { call, capture } = fixture();
    const observe = { action: "get_window_state", window: target } as const;
    expect((await call(observe)).ok).toBe(true);
    expect(await call({ ...observe, include_screenshot: false })).toMatchObject({ ok: true, data: { screenshots: [] } });
    const click = { action: "click", window: target, element_index: 0 } as const;
    expect(await call({ ...click, screenshotId: "shot" })).toMatchObject({ ok: false, errorCode: codes.STALE_STATE });
    expect(await call(click)).toMatchObject({ ok: true });
    expect(capture).toHaveBeenCalledOnce();
  });

  it("requires a handle for ambiguous windows and honours a nonzero nested handle", async () => {
    const { call, list, capture } = fixture();
    const duplicate = { ...target, id: 55 };
    list.mockResolvedValue([target, duplicate]);
    expect(await call({ ...defaults, action: "get_window_state", window: { ...target, id: 0 } }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/multiple matching windows/i) });
    expect(capture).not.toHaveBeenCalled();
    expect(await call({ action: "get_window_state", id: 0, window: duplicate })).toMatchObject({ ok: true, data: { window: duplicate } });
    expect(capture).toHaveBeenCalledExactlyOnceWith(duplicate);
  });

  it("does not list or observe after a disable, missing OS permission or Stop", async () => {
    const { call, controller, list, capture } = fixture();
    const req = { ...defaults, action: "list_apps" } as const;
    controller.updateSettings({ enabled: false });
    expect(await call(req)).toMatchObject({ ok: false, errorCode: codes.DENIED });
    controller.updateSettings({ enabled: true });
    vi.spyOn(controller, "getPermissionState").mockReturnValueOnce("pending");
    expect(await call(req)).toMatchObject({ ok: false, errorCode: codes.PENDING_PERMISSION });
    controller.stop(owner.summary.id);
    expect(await call(req)).toMatchObject({ ok: false, errorCode: codes.DENIED });
    expect(await call({ ...defaults, action: "get_window_state" })).toMatchObject({ ok: false, errorCode: codes.DENIED });
    expect(list).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });
});
