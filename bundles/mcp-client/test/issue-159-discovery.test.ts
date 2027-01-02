import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpClient, McpClientManager, McpTimeoutError, mcpRequestTimeout, parseMcpConfigJson } from "../src/index.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (load) => ({ ...await load<typeof import("node:child_process")>(), spawn }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const info = { protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: true } } };
const config = (entry: object) => parseMcpConfigJson(JSON.stringify({ mcpServers: { relay: entry } })).mcpServers.relay!;

describe("#159 MCP discovery and execution budgets", () => {
  it.each([{ command: "virtual" }, { serverUrl: "https://example.invalid/mcp" }])("validates both transport configurations %j", (endpoint) => {
    const defaults = config(endpoint);
    expect(mcpRequestTimeout("initialize", defaults)).toBe(60_000);
    expect(mcpRequestTimeout("tools/list", defaults)).toBe(60_000);
    expect(mcpRequestTimeout("tools/call", defaults)).toBe(30_000);
    const legacy = config({ ...endpoint, timeoutMs: 76543 });
    expect(mcpRequestTimeout("tools/list", legacy)).toBe(76543);
    expect(mcpRequestTimeout("tools/call", legacy)).toBe(76543);
    const override = config({ ...endpoint, timeoutMs: 500, startupTimeoutMs: 80000, toolTimeoutMs: 123 });
    expect(mcpRequestTimeout("notifications/initialized", override)).toBe(80000);
    expect(mcpRequestTimeout("resources/list", override)).toBe(80000);
    expect(mcpRequestTimeout("resources/read", override)).toBe(123);
    for (const field of ["startupTimeoutMs", "toolTimeoutMs", "timeoutMs"]) {
      for (const value of ["1000", 0, 0.2, -5, 2_147_483_648]) {
        expect(() => config({ ...endpoint, [field]: value })).toThrow(field);
      }
    }
  });

  it("uses a managed stdio process with a long list timeout and an independent short call timeout", async () => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      exitCode: null, signalCode: null,
      kill: vi.fn(() => { queueMicrotask(() => child.emit("exit", 0, null)); }),
    });
    spawn.mockReturnValueOnce(child);
    const methods: string[] = [];
    child.stdin.on("data", (chunk) => {
      const { id, method } = JSON.parse(String(chunk));
      methods.push(method);
      const send = (result: unknown) => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
      if (method === "initialize") send(info);
      if (method === "tools/list") setTimeout(() => send({ tools: [{ name: "read" }] }), 40_500);
    });
    const client = McpClient.fromConfig("local", config({ command: "virtual.exe", args: ["file path"], startupTimeoutMs: 45_000, toolTimeoutMs: 23 }));
    try {
      await client.initialize();
      const pending = client.listTools();
      await vi.advanceTimersByTimeAsync(40_500);
      expect(await pending).toMatchObject([{ name: "read" }]);
      const timeout = expect(client.callTool("read")).rejects.toBeInstanceOf(McpTimeoutError);
      await vi.advanceTimersByTimeAsync(23);
      await timeout;
      expect(methods).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
      expect(spawn).toHaveBeenCalledWith(expect.any(String), ["file path"], expect.objectContaining({ windowsHide: true }));
    } finally {
      await client.dispose();
    }
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("isolates list failures, coalesces list_changed and re-lists only the changed live server", async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const lists: string[] = [];
    let next: string[] = ["initial"];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const name = new URL(url).hostname.split(".")[0]!;
      if (init.method === "GET") {
        if (name !== "active") return new Response(null, { status: 405 });
        return new Response(new ReadableStream({ start(controller) {
          stream = controller;
          init.signal?.addEventListener("abort", () => controller.close());
        } }), { headers: { "Content-Type": "text/event-stream" } });
      }
      const { id, method } = JSON.parse(String(init.body));
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: info });
      if (method !== "tools/list") throw new Error("Unexpected method");
      lists.push(name);
      if (name === "unavailable") return new Response("private content", { status: 503 });
      return Response.json({ jsonrpc: "2.0", id, result: { tools: next.map(name => ({ name })) } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const manager = new McpClientManager();
    await manager.connectAllSettled({ mcpServers: {
      active: config({ url: "https://active.invalid/scope" }),
      unavailable: config({ url: "https://unavailable.invalid/scope" }),
      off: config({ url: "https://off.invalid/scope", disabled: true }),
    } });
    expect((await manager.discoverTools()).map(t => t.originalName)).toEqual(["initial"]);
    expect(manager.getServerErrors()).toEqual({ unavailable: "tools/list: HTTP 503" });
    const updates = vi.fn((names: readonly string[]) => manager.discoverTools(names));
    manager.watchToolChanges(updates);
    next = ["replacement", "new"];
    const message = new TextEncoder().encode('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n');
    stream.enqueue(message);
    stream.enqueue(message);
    await vi.advanceTimersByTimeAsync(300);
    expect(updates).toHaveBeenCalledTimes(1);
    expect(updates).toHaveBeenCalledWith(["active"]);
    expect((await updates.mock.results[0]!.value).map((t: { originalName: string }) => t.originalName)).toEqual(next);
    expect(lists).toEqual(["active", "unavailable", "active"]);
    await manager.dispose();
    expect(fetchMock.mock.calls.find(([, init]) => init.method === "GET")?.[1].signal?.aborted).toBe(true);
  });
});
