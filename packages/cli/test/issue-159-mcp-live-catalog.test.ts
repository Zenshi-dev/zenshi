import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentSession } from "../src/sdk.js";

vi.mock("../../../bundles/mcp-client/dist/index.js", () => import("../../../bundles/mcp-client/src/index.js"));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("#159 replaces only live MCP tools on list changes and manual refresh, honoring disabled servers", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-live-159-"));
  for (const key of ["HOME", "USERPROFILE", "ZENSHI_HOME", "ZENSHI_RESOURCES_PATH"]) vi.stubEnv(key, cwd);
  const config = path.join(cwd, ".zenshi");
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "mcp.json"), JSON.stringify({ mcpServers: {
    active: { url: "https://active.invalid/mcp", headers: { "X-Scope": "test" } },
    inactive: { url: "https://inactive.invalid/mcp" },
  } }));
  const calls: string[] = [];
  let tools = ["initial"];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (new URL(url).hostname !== "active.invalid" || new Headers(init.headers).get("X-Scope") !== "test") {
      throw new Error("Unexpected request");
    }
    if (init.method === "GET") {
      return new Response(new ReadableStream({ start(controller) {
        stream = controller;
        init.signal?.addEventListener("abort", () => controller.close());
      } }), { headers: { "Content-Type": "text/event-stream" } });
    }
    const { id, method } = JSON.parse(String(init.body));
    calls.push(method);
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    const result = method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: true } } }
      : { tools: tools.map((name) => ({ name })) };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const handle = await createAgentSession({
    cwd, homeDir: cwd, model: "mock", enableLocalPlugins: false, enableWebTools: false,
    enableMcpTools: true, disabledCapabilities: ["local.mcp.inactive"],
    streamFn: async function* () { throw new Error("Local discovery must not invoke a model"); },
  });
  const names = () => [...handle.agent.getActiveToolSchemas(), ...handle.agent.getDeferredToolSchemas()]
    .map(s => s.name).filter(n => n.startsWith("mcp_"));
  try {
    expect(handle.getMcpStatus()).toMatchObject({ connectedServers: ["active"], errors: {}, toolCount: 1 });
    expect(names()).toEqual(["mcp_active_initial"]);
    expect(stream).toBeDefined();
    vi.useFakeTimers();
    tools = ["updated", "extra"];
    stream!.enqueue(new TextEncoder().encode('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n'));
    await vi.advanceTimersByTimeAsync(300);
    expect(names()).toEqual(["mcp_active_updated", "mcp_active_extra"]);
    expect(handle.getMcpStatus().toolCount).toBe(2);
    vi.useRealTimers();
    tools = [];
    await handle.prompt("/mcp refresh");
    expect(names()).toEqual([]);
    expect(calls).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list", "tools/list"]);
    await handle.reloadSkills({ disabledCapabilities: ["zenshi.mcp.filesystem"] });
    expect(handle.getMcpStatus().connectedServers).toEqual([]);
  } finally {
    vi.useRealTimers();
    await handle.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
