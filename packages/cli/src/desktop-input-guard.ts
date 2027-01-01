import type { ToolGuard } from "@zenshi/core";
import type { ToolApprovalCallback } from "./sdk.js";

/** Recognize direct input calls only. Never assume coverage of arbitrary scripts or child processes. */
export function isExternalDesktopInput(command: string): boolean {
  // Match executable invocations, not package names or source-code search terms.
  if (/(?:^|[\r\n;&|])\s*(?:sudo\s+)?(?:[\w./-]+\/)?(?:[xy]dotool\s+(?:key(?:down|up)?|type|mouse(?:move(?:_relative)?|down|up)|click)\b|cliclick\s+(?:c|dc|tc|rc|dd|du|dm|m|kp|t):)/i.test(command)) return true;
  if (/(?:^|[\r\n;&|])\s*(?:\/usr\/bin\/)?osascript\b/i.test(command) && /\bSystem Events\b[\s\S]*?\b(?:keystroke|key code|click)\b/i.test(command)) return true;
  if (/(?:^|[\r\n;&|])\s*(?:python(?:[23](?:\.\d+)?)?|py|node|powershell|pwsh)(?:\.exe)?\b/i.test(command)) {
    if (/\bpyautogui\.(?:\w*click|move\w*|drag\w*|press|keyDown|keyUp|hotkey|write|typewrite|scroll|mouseDown|mouseUp)\s*\(/i.test(command)) return true;
    if (/\b(?:robotjs|nut-tree\/nut-js|pynput)\b/i.test(command) && /\.(?:click|typeString|keyTap|keyToggle|moveMouse|press|release|type|pressKey|move)\s*\(/i.test(command)) return true;
    if (/\buser32\.(?:keybd_event|mouse_event|SendInput|SetCursorPos)\s*\(/i.test(command)) return true;
  }
  return /(?:^|[\r\n;&|])\s*(?:(?:powershell|pwsh)(?:\.exe)?\b[^\r\n]*?|(?:\$[\w.]+\s*=\s*)?)(?:\[(?:System\.Windows\.Forms\.)?SendKeys\]\s*::\s*Send(?:Wait)?|\[[\w.]+\]\s*::\s*(?:keybd_event|mouse_event|SendInput|SetCursorPos)|\$[\w.]+\.SendKeys)\s*\(/i.test(command);
}

/** Run after argument-editing hooks, even when ordinary commands have session-wide approval. */
export function desktopInputGuard(
  sessionId: string,
  onApprovalRequest: ToolApprovalCallback | undefined,
  readOnly: () => boolean,
): ToolGuard {
  return {
    name: "external-desktop-input",
    async beforeToolCall(ctx) {
      if (ctx.toolName !== "bash" && ctx.toolName !== "manage_background_task") return;
      const command = ctx.toolName === "manage_background_task" && ctx.args["action"] === "send_input"
        ? ctx.args["input"] : ctx.args["command"];
      if (typeof command !== "string" || !isExternalDesktopInput(command)) return;
      const reason = "This command may control your mouse or keyboard outside managed Computer Use. Stop and Esc cannot reliably stop it. Allow this command once?";
      if (!readOnly() && !ctx.signal?.aborted && onApprovalRequest) {
        const decision = await onApprovalRequest({
          requestId: `desktop_input_${sessionId}_${ctx.toolCallId}`,
          sessionId,
          toolName: ctx.toolName,
          toolCallId: ctx.toolCallId,
          args: ctx.args,
          cwd: ctx.cwd,
          externalDesktopInput: true,
          reason,
        }, ctx.signal);
        if (decision === "accept" && !readOnly() && !ctx.signal?.aborted) return { action: "allow" };
      }
      return { action: "deny", reason: "External desktop input was not approved. Do not retry by another route." };
    },
  };
}
