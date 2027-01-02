import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { mcpTestSummary } from "../src/renderer/lib/mcp-test.js";

const endpoint = "https://relay.invalid/this-client?key=private-query";
const initResult = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "relay", version: "1.2" } };
const rpc = (id: number, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const pending = (init: RequestInit) => new Promise<Response>((_, reject) => {
  init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
});

let cwd: string;
let service: WorkspaceService;
beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-probe-159-"));
  for (const key of ["HOME", "USERPROFILE", "ZENSHI_HOME"]) vi.stubEnv(key, cwd);
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected request"); }));
  service = new WorkspaceService({ dataDir: path.join(cwd, "data"), defaultWorkspacePath: cwd });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(cwd, { recursive: true, force: true });
});

describe("#159 desktop MCP connection test", () => {
  it("awaits a 41s list, follows pagination, sends scoped headers, and closes its HTTP session", async () => {
    const calls: { url: string; method: string; headers: Headers; body: Record<string, any> }[] = [];
    vi.stubEnv("MCP_TEST_HEADER", "private-header");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const msg = JSON.parse(String(init.body ?? "{}"));
      const method = msg.method ?? init.method;
      calls.push({ url, method, headers: new Headers(init.headers), body: msg });
      if (method === "initialize") return Response.json({ jsonrpc: "2.0", id: msg.id, result: initResult }, { headers: { "Mcp-Session-Id": "session" } });
      if (method === "tools/list") {
        if (msg.params.cursor === "next") return rpc(msg.id, { tools: [{ name: "second" }] });
        const stream = 'data: {"jsonrpc":"2.0","id":2,\r\ndata: "result":{"tools":[{"name":"first"}],"nextCursor":"next"}}\r\n\r\n';
        return Promise.race([pending(init), new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } })), 41_000))]);
      }
      return new Response(null, { status: 202 });
    });
    const saved = service.saveMcpServer({ name: "relay", transport: "http", rawJson: JSON.stringify({ serverUrl: endpoint, headers: { Authorization: "Bearer ${MCP_TEST_HEADER}" } }), cwd });
    expect(JSON.stringify(saved)).not.toMatch(/private-header|private-query/);
    const disk = fs.readFileSync(saved.path!, "utf8");
    expect(disk).toContain("${MCP_TEST_HEADER}");
    expect(disk).not.toContain("private-header");
    const result = service.testMcpServer({ pluginId: saved.id, cwd });
    await vi.advanceTimersByTimeAsync(41_000);
    const res = await result;
    expect(res).toMatchObject({ ok: true, phase: "complete", serverName: "relay", serverVersion: "1.2", initializeMs: 0, listMs: 41_000, latencyMs: 41_000, tools: [{ name: "first" }, { name: "second" }] });
    expect(calls.map(c => c.method)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list", "DELETE"]);
    expect(calls[0]?.body.params.clientInfo.name).toBe("zenshi");
    for (const call of calls) {
      expect(call.url).toBe(endpoint);
      expect(call.headers.get("authorization")).toBe("Bearer private-header");
      if (call.method !== "initialize") {
        expect(call.headers.get("Mcp-Session-Id")).toBe("session");
        expect(call.headers.get("MCP-Protocol-Version")).toBe("2025-03-26");
      }
    }
    expect(JSON.stringify(res)).not.toMatch(/private-query|private-header/);
    expect(mcpTestSummary(res, false)).toContain("List tools 41000ms");
  });

  it.each(["initialize", "notifications/initialized", "tools/list"])("cancels %s and releases its request", async (stage) => {
    let activeSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      const { method, id } = JSON.parse(String(init.body));
      if (method === stage) {
        activeSignal = init.signal!;
        return pending(init);
      }
      return method === "initialize" ? rpc(id, initResult) : new Response(null, { status: 202 });
    });
    const result = service.testMcpServer({ name: "entry", transport: "http", url: endpoint, requestId: "request-1", cwd });
    await vi.advanceTimersByTimeAsync(0);
    expect(service.cancelMcpTest("other")).toBe(false);
    expect(service.cancelMcpTest("request-1")).toBe(true);
    expect(activeSignal?.aborted).toBe(true);
    expect(await result).toMatchObject({ ok: false, phase: "cancelled", tools: [] });
    expect(service.cancelMcpTest("request-1")).toBe(false);
  });

  it("reports a list timeout separately from a successful handshake and retains the configured budgets", async () => {
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      const { method, id } = JSON.parse(String(init.body));
      if (method === "tools/list") return pending(init);
      return method === "initialize" ? rpc(id, initResult) : new Response(null, { status: 202 });
    });
    const item = service.saveMcpServer({ name: "entry", transport: "http", url: endpoint, startupTimeoutMs: 52_000, timeoutMs: 60, toolTimeoutMs: 7, cwd });
    expect(service.readExtensionSource(item.id, cwd).mcpServerSpec).toMatchObject({ startupTimeoutMs: 52_000, timeoutMs: 60, toolTimeoutMs: 7 });
    const result = service.testMcpServer({ pluginId: item.id, cwd });
    await vi.advanceTimersByTimeAsync(52_000);
    const res = await result;
    expect(res).toMatchObject({ ok: false, phase: "tools/list", serverName: "relay", timeoutMs: 52_000, initializeMs: 0, listMs: 52_000 });
    expect(mcpTestSummary(res, true)).toContain("已连接，获取工具列表失败");
    expect(mcpTestSummary(res, false)).toContain("Connected, tool discovery failed");
  });

  it("reports init failure without reflecting HTTP body, URL, or credentials", async () => {
    vi.stubGlobal("fetch", async () => new Response("private-body", { status: 403 }));
    const res = await service.testMcpServer({ transport: "http", url: endpoint, name: "relay", headers: { Authorization: "private-header" }, cwd });
    expect(res).toMatchObject({ ok: false, phase: "initialize", error: "initialize: HTTP 403" });
    expect(JSON.stringify(res)).not.toContain("private-");
    expect(mcpTestSummary(res, true)).toBe("初始化失败 · HTTP 403");
  });

  it("does not treat JSON-RPC errors as an empty successful list", async () => {
    let fail = true;
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      const { method, id } = JSON.parse(String(init.body));
      if (method === "initialize") return rpc(id, initResult);
      if (method === "tools/list") return fail ? Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "private-message" } }) : rpc(id, { tools: [] });
      return new Response(null, { status: 202 });
    });
    const probe = () => service.testMcpServer({ rawJson: JSON.stringify({ mcpServers: { relay: { serverUrl: endpoint, timeoutMs: 45000 } } }), cwd });
    expect(await probe()).toMatchObject({ ok: false, phase: "tools/list", error: "tools/list: JSON-RPC -32000" });
    fail = false;
    expect(await probe()).toMatchObject({ ok: true, phase: "complete", tools: [] });
  });

  it("tests and edits the same scoped entry as the runtime without changing the global endpoint", async () => {
    const global = service.saveMcpServer({ name: "relay", transport: "http", url: "https://global.invalid/route", cwd });
    const project = path.join(cwd, "mcp_config.json");
    fs.writeFileSync(project, JSON.stringify({ metadata: "keep", mcpServers: { relay: { url: endpoint } } }));
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url !== endpoint) throw new Error("Wrong scope");
      const { id, method } = JSON.parse(String(init.body));
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      return rpc(id, method === "initialize" ? initResult : { tools: [] });
    });
    expect(await service.testMcpServer({ pluginId: global.id, cwd })).toMatchObject({ ok: true });
    service.saveMcpServer({ name: "relay", transport: "http", url: endpoint, startupTimeoutMs: 79_000, scope: "workspace", cwd, editProjectConfig: true });
    expect(JSON.parse(fs.readFileSync(project, "utf8"))).toMatchObject({ metadata: "keep", mcpServers: { relay: { startupTimeoutMs: 79_000 } } });
    service.uninstallPlugin(global.id, cwd);
    expect(service.readExtensionSource(global.id, cwd).mcpServerSpec?.url).toBe("https://global.invalid/route");
  });

  it("rejects invalid timeouts and conflicting transports before any request", async () => {
    for (const raw of [{ url: endpoint, toolTimeoutMs: -1 }, { url: endpoint, command: "virtual" }, { serverUrl: endpoint, startupTimeoutMs: "20" }]) {
      expect(await service.testMcpServer({ rawJson: JSON.stringify(raw), cwd })).toMatchObject({ ok: false, phase: "config" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
