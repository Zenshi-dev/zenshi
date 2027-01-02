import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopRpcMap, McpConnectionTestResult } from "../../shared/contracts.js";
import type { ZenshiDesktopClient } from "./client.js";

type Probe = DesktopRpcMap["mcp.testServer"]["params"];

/** Cancel on close, workspace change or replacement. Ignore stale IPC replies. */
export function useMcpTest(client: ZenshiDesktopClient | undefined, scope?: string) {
  const current = useRef<string | null>(null);
  const [testing, setTesting] = useState(false);
  const cancel = useCallback(() => {
    const requestId = current.current;
    if (!requestId) return;
    current.current = null;
    setTesting(false);
    void client?.invoke("mcp.cancelTest", { requestId }).catch(() => undefined);
  }, [client]);
  useEffect(() => cancel, [cancel, scope]);
  const run = async (input: Probe): Promise<McpConnectionTestResult | undefined> => {
    if (!client || !input.trusted) return;
    cancel();
    const requestId = crypto.randomUUID();
    current.current = requestId;
    setTesting(true);
    try {
      const result = await client.invoke("mcp.testServer", { ...input, requestId });
      if (current.current === requestId && result.phase !== "cancelled") return result;
    } catch {
      if (current.current === requestId) {
        return { ok: false, tools: [], serverName: input.name ?? "MCP", latencyMs: 0 };
      }
    } finally {
      if (current.current === requestId) {
        current.current = null;
        setTesting(false);
      }
    }
    return undefined;
  };
  return { testing, cancel, run };
}

export function mcpTestSummary(result: McpConnectionTestResult, zh: boolean): string {
  if (result.phase === "cancelled") return zh ? "已取消" : "Cancelled";
  if (result.phase === "config") return zh ? "MCP 配置无效" : "Invalid MCP configuration";
  const init = zh ? "初始化" : "Initialize";
  const list = zh ? "工具列表" : "List tools";
  if (result.ok) {
    const count = zh ? `${result.tools.length} 个工具` : `${result.tools.length} tools`;
    return result.initializeMs === undefined || result.listMs === undefined
      ? `${count} · ${result.latencyMs}ms`
      : `${count} · ${init} ${result.initializeMs}ms · ${list} ${result.listMs}ms`;
  }
  const failure = result.phase === "tools/list"
    ? (zh ? "已连接，获取工具列表失败" : "Connected, tool discovery failed")
    : (zh ? "初始化失败" : "Initialization failed");
  const detail = result.timeoutMs !== undefined
    ? (zh ? `超时 ${result.timeoutMs}ms` : `Timed out after ${result.timeoutMs}ms`)
    : result.error?.replace(/^(?:initialize|tools\/list): /, "");
  if (!detail || detail === "MCP request failed") return failure;
  if (zh && detail === "Invalid MCP response") return `${failure} · MCP 响应无效`;
  if (zh && detail === "Command or working directory not found") return `${failure} · 找不到命令或工作目录`;
  return `${failure} · ${detail}`;
}
