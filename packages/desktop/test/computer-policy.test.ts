import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPUTER_ERROR_CODES,
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerApprovalRequestEvent,
} from "../src/shared/computer-types.js";
import {
  classifyComputerActionRisk,
  ComputerObservationTracker,
  isBlockedAppOrWindow,
  isLockScreenWindow,
  loadComputerUseSettings,
  normalizeX11KeyCombo,
  resolveWin32VirtualKey,
  saveComputerUseSettings,
  validateKeyCombo,
} from "../src/main/computer-policy.js";
import { ComputerController } from "../src/main/computer-controller.js";

const tempDirs: string[] = [];

function makeTempConfigPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-cu-test-"));
  tempDirs.push(dir);
  return path.join(dir, "computer-use", "config.json");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("computer-policy: key normalization & validation", () => {
  it("denies forbidden system modifier keys", () => {
    for (const combo of [
      "Win+R",
      "Meta+Space",
      "Cmd+K",
      "Super+L",
      "OS+Tab",
      "Windows+E",
      "Command+Shift+P",
    ]) {
      const res = validateKeyCombo(combo);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errorCode).toBe(COMPUTER_ERROR_CODES.DISALLOWED_KEY);
      }
    }
  });

  it("normalizes and allows valid X11 keysyms and aliases", () => {
    expect(normalizeX11KeyCombo("Ctrl + Shift + period")).toBe("Control+Shift+period");
    expect(normalizeX11KeyCombo("KP_Enter")).toBe("KP_Enter");
    expect(normalizeX11KeyCombo("Numpad_Enter")).toBe("KP_Enter");
    expect(normalizeX11KeyCombo("Numpad_5")).toBe("KP_5");
    expect(normalizeX11KeyCombo("Space")).toBe("space");
    expect(normalizeX11KeyCombo("Enter")).toBe("Return");
    expect(normalizeX11KeyCombo("Esc")).toBe("Escape");
    expect(normalizeX11KeyCombo("Backspace")).toBe("BackSpace");
    expect(normalizeX11KeyCombo("Del")).toBe("Delete");
    expect(normalizeX11KeyCombo("PageUp")).toBe("Page_Up");
    expect(normalizeX11KeyCombo("PageDown")).toBe("Page_Down");
    expect(normalizeX11KeyCombo("f12")).toBe("F12");

    const okRes = validateKeyCombo("Control + Shift + period");
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.normalized).toBe("Control+Shift+period");
      expect(okRes.tokens).toEqual(["Control", "Shift", "period"]);
    }

    expect(validateKeyCombo("KP_Enter").ok).toBe(true);
    expect(validateKeyCombo("space").ok).toBe(true);
    expect(validateKeyCombo("greater").ok).toBe(true);
    expect(validateKeyCombo("less").ok).toBe(true);
    expect(validateKeyCombo("comma").ok).toBe(true);
    expect(validateKeyCombo("slash").ok).toBe(true);
    expect(validateKeyCombo("question").ok).toBe(true);
    expect(validateKeyCombo("Numpad_Add").ok).toBe(true);
    expect(validateKeyCombo("Numpad_Subtract").ok).toBe(true);
    expect(validateKeyCombo("Numpad_Multiply").ok).toBe(true);
    expect(validateKeyCombo("Numpad_Divide").ok).toBe(true);
    expect(validateKeyCombo("Numpad_Decimal").ok).toBe(true);
  });

  it("maps X11 keysyms to Win32 virtual keys", () => {
    expect(resolveWin32VirtualKey("Control")).toBe(0x11);
    expect(resolveWin32VirtualKey("Shift")).toBe(0x10);
    expect(resolveWin32VirtualKey("Alt")).toBe(0x12);
    expect(resolveWin32VirtualKey("Return")).toBe(0x0d);
    expect(resolveWin32VirtualKey("KP_Enter")).toBe(0x0d);
    expect(resolveWin32VirtualKey("space")).toBe(0x20);
    expect(resolveWin32VirtualKey("F1")).toBe(0x70);
    expect(resolveWin32VirtualKey("F24")).toBe(0x87);
    expect(resolveWin32VirtualKey("a")).toBe(0x41);
    expect(resolveWin32VirtualKey("5")).toBe(0x35);
    expect(resolveWin32VirtualKey("KP_0")).toBe(0x60);
    expect(resolveWin32VirtualKey("KP_9")).toBe(0x69);
    expect(resolveWin32VirtualKey("period")).toBe(0xbe);
  });
});

describe("computer-policy: blocked apps & lock screen", () => {
  it("blocks shells, password managers, OS security tools, and Zenshi itself", () => {
    const blockedCases = [
      "powershell.exe",
      "C:\\Windows\\System32\\cmd.exe",
      "pwsh",
      "WindowsTerminal.exe",
      "wt.exe",
      "Terminal.app",
      "iTerm2",
      "1Password",
      "Bitwarden",
      "KeePassXC",
      "LastPass",
      "WindowsDefender",
      "SecurityHealthSystray.exe",
      "consent.exe",
      "UAC",
      "Zenshi",
    ];
    for (const app of blockedCases) {
      expect(isBlockedAppOrWindow(app)).toBe(true);
    }
    expect(isBlockedAppOrWindow("notepad.exe", "Untitled - Notepad")).toBe(false);
    expect(isBlockedAppOrWindow("excel.exe", "Budget.xlsx")).toBe(false);
  });

  it("detects OS lock screen windows", () => {
    expect(isLockScreenWindow("LockApp.exe")).toBe(true);
    expect(isLockScreenWindow("LogonUI.exe")).toBe(true);
    expect(isLockScreenWindow("loginwindow")).toBe(true);
    expect(isLockScreenWindow("explorer.exe", "Documents")).toBe(false);
  });
});

describe("computer-policy: 4-tier risk taxonomy", () => {
  it("requires handoff for sensitive values even when both text fields are present", () => {
    for (const action of ["set_value", "type_text"] as const) {
      for (const payload of [
        { value: "password", text: "draft" },
        { value: "notes", text: "one-time code" },
        { text: "passcode" },
        { value: "otp" },
      ]) {
        expect(classifyComputerActionRisk({ action, ...payload }, "notes")).toBe("handoff");
      }
      expect(classifyComputerActionRisk({ action, value: "draft", text: "note" }, "notes"))
        .toBe("pre_approvable");
    }
  });

  it("classifies actions into handoff, always_confirm, pre_approvable, and always_allow", () => {
    expect(classifyComputerActionRisk({ action: "list_windows" }, "")).toBe("always_allow");
    expect(classifyComputerActionRisk({ action: "list_apps" }, "")).toBe("always_allow");
    expect(classifyComputerActionRisk({ action: "get_window", id: 1 }, "")).toBe("always_allow");
    expect(classifyComputerActionRisk({ action: "stop_audio_recording" }, "")).toBe("always_allow");

    expect(classifyComputerActionRisk({ action: "click", x: 10, y: 20 }, "notepad")).toBe(
      "pre_approvable",
    );
    expect(classifyComputerActionRisk({ action: "press_key", key: "Control+c" }, "notepad")).toBe(
      "pre_approvable",
    );
    expect(classifyComputerActionRisk({ action: "get_window_state", id: 1 }, "notepad")).toBe(
      "pre_approvable",
    );

    expect(classifyComputerActionRisk({ action: "launch_app", app: "notepad" }, "notepad")).toBe(
      "always_confirm",
    );
    expect(classifyComputerActionRisk({ action: "start_audio_recording" }, "notepad")).toBe(
      "always_confirm",
    );
    expect(classifyComputerActionRisk({ action: "press_key", key: "Alt+F4" }, "notepad")).toBe(
      "always_confirm",
    );
    expect(
      classifyComputerActionRisk(
        { action: "perform_secondary_action", secondary_action: "Delete File", element_index: 0 },
        "explorer",
      ),
    ).toBe("always_confirm");

    expect(classifyComputerActionRisk({ action: "click", x: 1, y: 1 }, "1Password")).toBe("handoff");
    expect(classifyComputerActionRisk({ action: "click", x: 1, y: 1 }, "LockApp.exe")).toBe(
      "handoff",
    );
    expect(
      classifyComputerActionRisk({ action: "type_text", text: "my password is 123" }, "chrome"),
    ).toBe("handoff");
  });
});

describe("ComputerObservationTracker", () => {
  it("enforces observe -> act -> refresh freshness and element bounds", () => {
    const tracker = new ComputerObservationTracker();
    expect(tracker.validateAction(42, "shot-1").ok).toBe(false);

    tracker.recordObservation(42, "shot-1", 5);
    expect(tracker.validateAction(42, "shot-1", 0).ok).toBe(true);
    expect(tracker.validateAction(42, "shot-1", 4).ok).toBe(true);

    const staleShot = tracker.validateAction(42, "shot-old");
    expect(staleShot.ok).toBe(false);
    if (!staleShot.ok) {
      expect(staleShot.errorCode).toBe(COMPUTER_ERROR_CODES.STALE_STATE);
    }

    const outOfBounds = tracker.validateAction(42, "shot-1", 5);
    expect(outOfBounds.ok).toBe(false);
    if (!outOfBounds.ok) {
      expect(outOfBounds.errorCode).toBe(COMPUTER_ERROR_CODES.STALE_STATE);
    }

    tracker.invalidate(42);
    expect(tracker.validateAction(42, "shot-1").ok).toBe(false);
  });
});

describe("computer-policy: atomic config persistence", () => {
  it("falls back to defaults on missing or corrupt JSON and writes atomically", () => {
    const configPath = makeTempConfigPath();
    expect(loadComputerUseSettings(configPath)).toEqual(DEFAULT_COMPUTER_USE_SETTINGS);

    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, "{not valid json", "utf8");
    expect(loadComputerUseSettings(configPath)).toEqual(DEFAULT_COMPUTER_USE_SETTINGS);

    saveComputerUseSettings(
      {
        ...DEFAULT_COMPUTER_USE_SETTINGS,
        enabled: true,
        accentColor: "#11aa99",
        alwaysAllowedAppIds: ["notepad", "Notepad", "calc"],
        audioEnabled: true,
      },
      configPath,
    );
    const loaded = loadComputerUseSettings(configPath);
    expect(loaded.enabled).toBe(true);
    expect(loaded.accentColor).toBe("#11aa99");
    expect(loaded.alwaysAllowedAppIds).toEqual(["notepad", "calc"]);
    expect(loaded.audioEnabled).toBe(true);

    const files = fs.readdirSync(path.dirname(configPath));
    expect(files).toEqual(["config.json"]);
  });
});

describe("ComputerController: mutex & approval bridge", () => {
  it("rejects overlapping active requests with BUSY (-32000)", async () => {
    const configPath = makeTempConfigPath();
    const controller = new ComputerController({
      configPath,
      platform: "win32",
    });
    controller.updateSettings({ enabled: true, audioEnabled: true });

    // Simulate active busy state while keeping action execution deterministic
    const internal = controller as unknown as { busy: boolean };
    internal.busy = true;

    const busyRes = await controller.executeAction({
      action: "start_audio_recording",
      max_duration_ms: 5000,
    });
    expect(busyRes.ok).toBe(false);
    expect(busyRes.errorCode).toBe(COMPUTER_ERROR_CODES.BUSY);

    controller.stop();
    expect(controller.getSnapshot().busy).toBe(false);
    controller.dispose();
  });

  it("handles allow_once, always_allow, deny, timeout, and cancel-on-stop", async () => {
    const configPath = makeTempConfigPath();
    const events: ComputerApprovalRequestEvent[] = [];
    const controller = new ComputerController({
      configPath,
      platform: "win32",
      approvalTimeoutMs: 120,
      onApprovalRequest: (ev) => events.push(ev),
    });
    controller.updateSettings({ enabled: true });

    // allow_once caches for session
    const p1 = controller.requestApproval({
      sessionId: "s1",
      appId: "notepad",
      action: "click",
      riskTier: "pre_approvable",
      reason: "test allow_once",
    });
    expect(events.length).toBe(1);
    controller.resolveApproval(events[0]!.requestId, "allow_once");
    expect(await p1).toBe("allow_once");

    const p1Cached = await controller.requestApproval({
      sessionId: "s1",
      appId: "notepad",
      action: "click",
      riskTier: "pre_approvable",
      reason: "should reuse session cache",
    });
    expect(p1Cached).toBe("allow_once");
    expect(events.length).toBe(1);

    // always_allow persists and can be removed
    const p2 = controller.requestApproval({
      sessionId: "s2",
      appId: "calculator",
      action: "click",
      riskTier: "pre_approvable",
      reason: "test always_allow",
    });
    controller.resolveApproval(events[1]!.requestId, "always_allow");
    expect(await p2).toBe("always_allow");
    expect(controller.getSettings().alwaysAllowedAppIds).toContain("calculator");
    controller.removeAppApproval("calculator");
    expect(controller.getSettings().alwaysAllowedAppIds).not.toContain("calculator");

    // stop() auto-rejects pending approvals
    const p3 = controller.requestApproval({
      sessionId: "s3",
      appId: "word",
      action: "click",
      riskTier: "pre_approvable",
      reason: "test stop cancel",
    });
    controller.stop("s3");
    expect(await p3).toBe("deny");

    // timeout auto-denies
    const p4 = controller.requestApproval({
      sessionId: "s4",
      appId: "excel",
      action: "click",
      riskTier: "pre_approvable",
      reason: "test timeout",
    });
    expect(await p4).toBe("deny");

    controller.dispose();
  });

  it("enforces disabled, disallowed key, blocked app, lockscreen, and audio gates", async () => {
    const configPath = makeTempConfigPath();
    const controller = new ComputerController({
      configPath,
      platform: "win32",
    });

    const disabledRes = await controller.executeAction({ action: "click", x: 1, y: 1 });
    expect(disabledRes.ok).toBe(false);
    expect(disabledRes.errorCode).toBe(COMPUTER_ERROR_CODES.DENIED);

    controller.updateSettings({ enabled: true });

    const keyRes = await controller.executeAction({ action: "press_key", key: "Win+R" });
    expect(keyRes.ok).toBe(false);
    expect(keyRes.errorCode).toBe(COMPUTER_ERROR_CODES.DISALLOWED_KEY);

    const blockedRes = await controller.executeAction({
      action: "click",
      app: "powershell.exe",
      x: 1,
      y: 1,
    });
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.errorCode).toBe(COMPUTER_ERROR_CODES.BLOCKED_APP);

    const lockedRes = await controller.executeAction({
      action: "click",
      app: "LockApp.exe",
      x: 1,
      y: 1,
    });
    expect(lockedRes.ok).toBe(false);
    expect(lockedRes.errorCode).toBe(COMPUTER_ERROR_CODES.LOCKED);

    const audioOffRes = await controller.executeAction({ action: "start_audio_recording" });
    expect(audioOffRes.ok).toBe(false);
    expect(audioOffRes.errorCode).toBe(COMPUTER_ERROR_CODES.UNSUPPORTED);

    controller.dispose();
  });
});
