import type { ToolResult } from "./tools/index.js";

const WARN_AFTER = 2;
const STOP_AFTER = 5;

/** Only the last run of equivalent MCP errors matters. Arguments can change on every retry. */
export class McpFailureStreak {
  private name = "";
  private reason = "";
  private count = 0;

  reset(): void {
    this.count = 0;
    this.reason = "";
  }

  observe(name: string, result: ToolResult): void {
    if (!result.isError || !name.startsWith("mcp_")) {
      this.reset();
      return;
    }
    // Ignore volatile diagnostics but preserve field names, error codes and server messages.
    const reason = result.content.trim().replace(/\s+/g, " ")
      .replace(/\b(?:request|trace|correlation)[_ -]?id["']?\s*[:=]\s*["']?[\w.-]+/gi, "<id>")
      .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g, "<time>");
    this.count = name === this.name && reason === this.reason ? this.count + 1 : 1;
    this.name = name;
    this.reason = reason;
  }

  get hint(): string | undefined {
    if (!this.count || this.count >= STOP_AFTER) return undefined;
    if (/\binvalid[_ -](?:input|params|arguments)\b|mutually exclusive|never both/i.test(this.reason)) {
      return "[Correct the input before retrying. For exclusive alternatives, use only the intended one and omit conflicting keys entirely, even null placeholders. If the intent is unclear, ask the user.]";
    }
    if (this.count < WARN_AFTER) return undefined;
    return `[${this.count} consecutive failures. Check the tool schema and error. Retry only with a concrete fix, otherwise report the blocker and ask for input. Do not bypass approvals.]`;
  }

  get stopReason(): string | undefined {
    if (this.count < STOP_AFTER) return undefined;
    return `Stopped after ${this.name} returned the same error ${this.count} times in a row. Check the last tool result and correct the problem before continuing.`;
  }
}
