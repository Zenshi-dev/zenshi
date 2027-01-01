import { describe, expect, it, vi } from "vitest";
import { desktopInputGuard, isExternalDesktopInput } from "../src/desktop-input-guard.js";

// Text fixtures only. No shell process or OS input is involved.
describe("Desktop input outside the managed controller", () => {
  it.each([
    'python -c "import pyautogui; pyautogui.click(40, 50)"',
    'python3 -c "import ctypes; ctypes.windll.user32.keybd_event(1, 2, 3, 4)"',
    '[System.Windows.Forms.SendKeys]::SendWait("hello")',
    'Add-Type -TypeDefinition "..."; [Input]::mouse_event(1, 0, 0, 0, 0)',
    'powershell.exe -Command "$shell = New-Object -ComObject WScript.Shell; $shell.SendKeys(\'abc\')"',
    'osascript -e \'tell application "System Events" to keystroke "x"\'',
    'sleep 1 && xdotool mousemove 40 50 click 1',
    'ydotool type hello',
    'cliclick c:3,4',
  ])("recognizes %s", (command) => expect(isExternalDesktopInput(command)).toBe(true));

  it.each([
    'pnpm.cmd exec vitest run packages/desktop/test/computer-rpc.test.ts',
    'rg "pyautogui.click(1,2)" examples',
    'grep -F "[System.Windows.Forms.SendKeys]::SendWait(" source.ps1',
    'git diff -- packages/desktop/src/main/computer-controller.ts',
    'pip install pyautogui',
    'pnpm add robotjs',
    'xdotool getactivewindow',
    'node -e "console.log(\'ok\')"',
    'python -m pytest test_keyboard.py',
  ])("does not change ordinary tooling for %s", (command) => expect(isExternalDesktopInput(command)).toBe(false));

  it("discards a one-time approval arriving after cancellation", async () => {
    const abort = new AbortController();
    const before = desktopInputGuard("session", async (_request, signal) => {
      expect(signal).toBe(abort.signal);
      abort.abort();
      return "accept";
    }, () => false).beforeToolCall!;
    const result = await before({
      toolName: "bash", args: { command: "xdotool click 1" }, toolCallId: "cancel", cwd: ".", turnIndex: 1, signal: abort.signal,
    });
    expect(result).toMatchObject({ action: "deny" });
  });

  it("asks once per command, never caches a broad grant and does not override read-only", async () => {
    const approve = vi.fn().mockResolvedValueOnce("acceptForSession").mockResolvedValueOnce("accept");
    const before = desktopInputGuard("session", approve, () => false).beforeToolCall!;
    const ctx = { toolCallId: "one", toolName: "bash", args: { command: "xdotool click 1" }, cwd: ".", turnIndex: 1 };
    expect(await before(ctx)).toMatchObject({ action: "deny" });
    expect(approve.mock.calls[0]?.[0]).toMatchObject({ externalDesktopInput: true, reason: expect.stringMatching(/Stop and Esc cannot/) });
    expect(await before({ ...ctx, toolCallId: "two", toolName: "manage_background_task", args: { action: "start", ...ctx.args } })).toMatchObject({ action: "allow" });
    expect(await desktopInputGuard("session", approve, () => true).beforeToolCall!(ctx)).toMatchObject({ action: "deny" });
    expect(await desktopInputGuard("session", undefined, () => false).beforeToolCall!(ctx)).toMatchObject({ action: "deny" });
    expect(approve).toHaveBeenCalledTimes(2);
  });
});
