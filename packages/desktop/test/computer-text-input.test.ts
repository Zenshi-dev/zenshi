import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerController } from "../src/main/computer-controller.js";
import type { ComputerObservationTracker } from "../src/main/computer-policy.js";
import {
  DARWIN_TYPE_TEXT,
  LINUX_TYPE_TEXT,
  parseX11Windows,
  WIN32_TYPE_TEXT_PS,
} from "../src/main/computer-text-input.js";
import { COMPUTER_ERROR_CODES, type ComputerPlatform } from "../src/shared/computer-types.js";

const native = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock("node:child_process", () => native);
vi.mock("../src/main/computer-policy.js", async (importOriginal) => {
  const policy = await importOriginal<typeof import("../src/main/computer-policy.js")>();
  return {
    ...policy,
    loadComputerUseSettings: () => policy.normalizeComputerUseSettings({
      enabled: true, alwaysAllowedAppIds: ["Editor"],
    }),
  };
});

const target = { app: "Editor", id: 42, title: "草稿" };
const text = "  你好，双拼！🙂𠮷e\u0301 $() +^%~{Enter}['\"]  ";
const request = { action: "type_text", window: target, text, sessionId: "typing" } as const;
const winList = JSON.stringify({ Id: 42, App: "Editor", Title: target.title });
const linuxList = "0x0000002a  0  987  editor.Editor   workstation   草稿\n";
const controllers: ComputerController[] = [];

function controller(platform: ComputerPlatform = "win32") {
  const ctl = new ComputerController({ platform, onApprovalRequest: e => ctl.resolveApproval(e.requestId, "deny") });
  controllers.push(ctl);
  return ctl;
}

function observe(ctl: ComputerController) {
  const { observationTracker } = ctl as unknown as { observationTracker: ComputerObservationTracker };
  observationTracker.recordObservation(target.id, "shot", 3);
  return observationTracker;
}

function reply(...responses: Array<string | Error | (() => string)>) {
  for (const response of responses) {
    native.execFile.mockImplementationOnce((_cmd, _args, _options, done) => {
      if (response instanceof Error) done(response, "");
      else done(null, typeof response === "string" ? response : response());
    });
  }
}

afterEach(() => {
  for (const ctl of controllers.splice(0)) ctl.dispose();
  native.execFile.mockReset();
  vi.restoreAllMocks();
});

describe("Computer Use literal text", () => {
  it.each([
    ["win32", winList, "powershell.exe", WIN32_TYPE_TEXT_PS],
    ["darwin", JSON.stringify([target]), "osascript", DARWIN_TYPE_TEXT],
    ["linux", linuxList, "python3", LINUX_TYPE_TEXT],
  ] as const)("sends the complete Unicode payload as data exactly once on %s", async (os, list, cmd, script) => {
    const ctl = controller(os);
    vi.spyOn(ctl, "getPermissionState").mockReturnValue("granted");
    reply(list, "ok\r\n");
    expect(await ctl.executeAction(request)).toMatchObject({ ok: true, data: { length: text.length } });
    expect(native.execFile).toHaveBeenCalledTimes(2);
    const [program, args, options] = native.execFile.mock.calls[1]!;
    expect(program).toBe(cmd);
    expect(args).toContain(script);
    expect(args.join(" ")).not.toContain(text);
    expect(options.env).toMatchObject({ ZENSHI_CU_HWND: "42", ZENSHI_CU_APP: "Editor", ZENSHI_CU_TEXT: text });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(script).not.toMatch(/clipboard|SendKeys|keystroke|\.SetValue\(|set_text_contents|delete_text/i);
  });

  it("binds Windows insertion to the focused field and keeps set_value a separate whole-field operation", async () => {
    const ctl = controller();
    observe(ctl);
    reply(winList, "ok", "ok");
    const multiline = "中文\r\nA\tB";
    expect((await ctl.executeAction({ ...request, text: multiline, element_index: 0 })).ok).toBe(true);
    const [, , insertion] = native.execFile.mock.calls[1]!;
    expect(insertion.env).toMatchObject({ ZENSHI_CU_TEXT: multiline, ZENSHI_CU_IDX: "0" });
    expect(WIN32_TYPE_TEXT_PS).toContain("GetForegroundWindow");
    expect(WIN32_TYPE_TEXT_PS).toContain("EM_REPLACESEL");
    expect(WIN32_TYPE_TEXT_PS).toContain("KEYEVENTF_UNICODE");
    observe(ctl);
    const clear = await ctl.executeAction({ ...request, action: "set_value", element_index: 0, value: "" });
    expect(clear.ok).toBe(true);
    const [, args, replacement] = native.execFile.mock.calls[2]!;
    expect(replacement.env).toMatchObject({ ZENSHI_CU_VALUE: "", ZENSHI_CU_IDX: "0" });
    expect(args.join(" ")).toContain("$vp.SetValue($val)");
    expect(args.join(" ")).not.toContain("SendInput");
  });

  it.each(["\u0000", "a\u001bb", "\ud800", "\udfff"])("rejects unsafe or unrepresentable text before dispatch", async bad => {
    expect(await controller().executeAction({ ...request, text: bad })).toMatchObject({
      ok: false, errorCode: COMPUTER_ERROR_CODES.UNSUPPORTED,
    });
    expect(native.execFile).not.toHaveBeenCalled();
  });

  it("requires a specific approved window and will not send to a changed app, title or focus", async () => {
    const ctl = controller();
    reply(JSON.stringify({ Id: 42, App: "Other" }), JSON.stringify({ Id: 42, App: "Editor", Title: "Other" }), winList, "focus");
    expect((await ctl.executeAction({ action: "type_text", app: target.app, text, sessionId: "typing" })).ok).toBe(false);
    for (let index = 0; index < 3; index++) {
      expect(await ctl.executeAction(request)).toMatchObject({ ok: false, errorCode: COMPUTER_ERROR_CODES.STALE_STATE });
    }
    expect(native.execFile).toHaveBeenCalledTimes(4);
    expect(native.execFile.mock.calls.filter(call => call[2]?.env?.ZENSHI_CU_TEXT)).toHaveLength(1);
  });

  it("refuses a blocked title even if the caller supplied only the approved app and id", async () => {
    reply(JSON.stringify({ Id: 42, App: "Editor", Title: "Bitwarden" }));
    const result = await controller().executeAction({ action: "type_text", app: "Editor", id: 42, text });
    expect(result).toMatchObject({ ok: false, errorCode: COMPUTER_ERROR_CODES.BLOCKED_APP });
    expect(native.execFile).toHaveBeenCalledTimes(1);
  });

  it("preserves user-denial, sensitive input and OS permission gates", async () => {
    expect((await controller().executeAction({ ...request, window: { ...target, app: "Unapproved" } })).ok).toBe(false);
    expect((await controller().executeAction({ ...request, text: "password" })).requiresHandoff).toBe(true);
    const mac = controller("darwin");
    vi.spyOn(mac, "getPermissionState").mockReturnValue("denied");
    expect(await mac.executeAction(request)).toMatchObject({ ok: false, errorCode: COMPUTER_ERROR_CODES.DENIED });
    expect(native.execFile).not.toHaveBeenCalled();
  });

  it("rechecks OS access after window discovery and before insertion", async () => {
    const mac = controller("darwin");
    const permission = vi.spyOn(mac, "getPermissionState").mockReturnValue("granted");
    reply(() => {
      permission.mockReturnValue("denied");
      return JSON.stringify([target]);
    });
    expect(await mac.executeAction(request)).toMatchObject({ ok: false, errorCode: COMPUTER_ERROR_CODES.DENIED });
    expect(native.execFile).toHaveBeenCalledTimes(1);
  });

  it("does not reuse an observation or expose the value after a failed replacement", async () => {
    const ctl = controller();
    const tracker = observe(ctl);
    reply(new Error(`timeout: ${text}`));
    const result = await ctl.executeAction({ ...request, action: "set_value", value: text, element_index: 1 });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/inspect/i);
    expect(result.error).not.toContain(text);
    expect(tracker.getObservation(target.id)).toBeUndefined();
    expect(native.execFile).toHaveBeenCalledTimes(1);
  });

  it.each(["unknown", "", new Error(`timeout: ${text}`)])("never retries or leaks text on an uncertain outcome", async failure => {
    const ctl = controller();
    const tracker = observe(ctl);
    reply(winList, failure);
    const result = await ctl.executeAction({ ...request, screenshotId: "shot" });
    expect(result).toMatchObject({ ok: false, requiresHandoff: true });
    expect(result.error).toMatch(/inspect/i);
    expect(result.error).not.toContain(text);
    expect(tracker.getObservation(target.id)).toBeUndefined();
    expect(native.execFile).toHaveBeenCalledTimes(2);
  });

  it("stops after discovery if cancelled and ignores a late success after dispatch", async () => {
    const early = controller();
    const late = controller();
    reply(() => { early.stop("typing"); return winList; }, winList, () => { late.stop("typing"); return "ok"; });
    expect((await early.executeAction(request)).ok).toBe(false);
    expect(native.execFile).toHaveBeenCalledTimes(1);
    expect((await late.executeAction(request)).ok).toBe(false);
    expect(native.execFile).toHaveBeenCalledTimes(3);
    expect(native.execFile.mock.calls[2]![2].signal.aborted).toBe(true);
  });

  it("keeps the application class separate from the X11 hostname and hands off unsupported fields", async () => {
    expect(parseX11Windows(linuxList)).toEqual([target]);
    reply(linuxList, "unsupported");
    expect(await controller("linux").executeAction(request)).toMatchObject({
      ok: false, requiresHandoff: true, errorCode: COMPUTER_ERROR_CODES.UNSUPPORTED,
    });
    expect(native.execFile).toHaveBeenCalledTimes(2);
  });
});

// Execute the actual automation program against a fake scripting bridge. No
// System Events process, real clipboard or window service is involved.
describe("macOS selection insertion", () => {
  it.each([true, false])("checks the front window again before assigning the selection (changed=%s)", changed => {
    const env = { ZENSHI_CU_APP: "Editor", ZENSHI_CU_HWND: "42", ZENSHI_CU_TEXT: text };
    const selected = { exists: () => true, settable: () => true, value: "old" };
    const field = {
      focused: () => true, enabled: () => true, subrole: () => "AXTextArea",
      attributes: { byName: (name: string) => name === "AXSelectedText" && selected },
    };
    const front = {
      frontmost: () => true, unixId: () => 17,
      attributes: { byName: () => ({ value: () => field }) },
    };
    let count = 0;
    const identity = (value: unknown) => value;
    const $ = Object.assign(identity, {
      NSProcessInfo: { processInfo: { environment: { objectForKey: (key: keyof typeof env) => env[key] } } },
      CGWindowListCopyWindowInfo: () => [{
        kCGWindowLayer: 0, kCGWindowOwnerName: "Editor", kCGWindowOwnerPID: 17,
        kCGWindowNumber: count++ && changed ? 13 : 42,
      }],
    });
    const status = runInNewContext(`${DARWIN_TYPE_TEXT}\nrun()`, {
      $, ObjC: { import: vi.fn(), unwrap: identity, deepUnwrap: identity },
      Application: () => ({ applicationProcesses: { whose: () => [front] } }),
    });
    expect(status).toBe(changed ? "focus" : "ok");
    expect(selected.value).toBe(changed ? "old" : text);
  });
});
