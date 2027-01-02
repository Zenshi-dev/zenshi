import path from "node:path";
import {
  McpClient,
  McpTimeoutError,
  mcpFailureDetail,
  parseMcpConfigJson,
} from "@zenshi/bundle-mcp-client";
import type { McpConnectionTestResult } from "../shared/contracts.js";

/** Catalog entries can be persisted and displayed outside the settings editor. */
export function mcpDescription(spec: Readonly<Record<string, unknown>>): string {
  const url = spec["url"] || spec["serverUrl"];
  if (typeof url === "string") {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return `Streamable HTTP MCP (${parsed.origin})`;
      }
    } catch { /* A variable may only be resolvable in the runtime environment. */ }
    return "Streamable HTTP MCP";
  }
  return "Stdio MCP";
}

/** Use the same parser, handshake and paginated discovery as the runtime. Never call a tool. */
export async function probeMcpServer(
  name: string,
  spec: Readonly<Record<string, unknown>>,
  cwd: string,
  signal: AbortSignal,
): Promise<McpConnectionTestResult> {
  const start = Date.now();
  let phase: "config" | "initialize" | "tools/list" = "config";
  let client: McpClient | undefined;
  let initializedAt: number | undefined;
  let serverName = name;
  let serverVersion: string | undefined;
  try {
    signal.throwIfAborted();
    const parsed = parseMcpConfigJson(JSON.stringify({ mcpServers: { [name]: spec } }));
    const config = parsed.mcpServers[name];
    if (!config) throw new Error("Invalid configuration");
    phase = "initialize";
    client = McpClient.fromConfig(name, config.transport === "stdio"
      ? { ...config, cwd: path.resolve(cwd, config.cwd ?? ".") } : config);
    const init = await client.initialize(signal);
    serverName = init.serverInfo.name;
    serverVersion = init.serverInfo.version;
    initializedAt = Date.now();
    phase = "tools/list";
    const tools = await client.listTools(signal);
    const finishedAt = Date.now();
    return {
      ok: true, phase: "complete", serverName, serverVersion,
      latencyMs: finishedAt - start, initializeMs: initializedAt - start, listMs: finishedAt - initializedAt,
      tools: tools.map(({ name, description }) => ({ name, description })),
    };
  } catch (err) {
    const finishedAt = Date.now();
    return {
      ok: false, serverName, serverVersion, tools: [], latencyMs: finishedAt - start,
      phase: signal.aborted ? "cancelled" : phase,
      ...(initializedAt !== undefined ? { initializeMs: initializedAt - start, listMs: finishedAt - initializedAt } : {}),
      ...(err instanceof McpTimeoutError ? { timeoutMs: err.timeoutMs } : {}),
      error: signal.aborted ? "Cancelled" : phase === "config" ? "Invalid MCP configuration" : `${phase}: ${mcpFailureDetail(err)}`,
    };
  } finally {
    await client?.dispose().catch(() => undefined);
  }
}
