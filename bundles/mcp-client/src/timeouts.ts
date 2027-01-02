import type { McpTimeouts } from "./types.js";

/** The legacy timeout applies to both phases unless overridden for that phase. */
export function parseMcpTimeouts(input: Readonly<Record<string, unknown>>): McpTimeouts {
  const result: Partial<Record<keyof McpTimeouts, number>> = {};
  for (const key of ["timeoutMs", "startupTimeoutMs", "toolTimeoutMs"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    // Larger delays silently become 1ms in Node.
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
      throw new Error(`${key} must be a positive integer in milliseconds (max 2147483647).`);
    }
    result[key] = value;
  }
  return result;
}

export function mcpRequestTimeout(method: string, options: McpTimeouts & { requestTimeoutMs?: number }): number {
  const fallback = options.timeoutMs ?? options.requestTimeoutMs;
  return method === "initialize" || method === "notifications/initialized" || method.endsWith("/list")
    ? options.startupTimeoutMs ?? fallback ?? 60_000
    : options.toolTimeoutMs ?? fallback ?? 30_000;
}

export class McpTimeoutError extends Error {
  constructor(method: string, readonly timeoutMs: number) {
    super(`MCP request "${method}" timed out after ${timeoutMs}ms.`);
  }
}

/** Diagnostics can reach logs, the renderer and the model. Never relay arbitrary response bodies or stderr. */
export function mcpFailureDetail(error: unknown): string {
  if (error instanceof McpTimeoutError) return `Timed out after ${error.timeoutMs}ms`;
  const message = error instanceof Error ? error.message : "";
  const status = /^MCP HTTP (?:request|notification) "[^"]+" failed with status (\d{3})/.exec(message);
  if (status) return `HTTP ${status[1]}`;
  const code = /^MCP JSON-RPC error \((-?\d+)\)/.exec(message);
  if (code) return `JSON-RPC ${code[1]}`;
  if (message.includes("ENOENT")) return "Command or working directory not found";
  if (message.includes("aborted")) return "Cancelled";
  if (error instanceof SyntaxError || message.includes("invalid") || message.includes("Invalid")) return "Invalid MCP response";
  return "MCP request failed";
}
