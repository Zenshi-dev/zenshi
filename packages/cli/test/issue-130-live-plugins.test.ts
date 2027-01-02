import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { startRpcServer } from "../src/rpc-server.js";
import { createAgentSession, type AgentSessionHandle } from "../src/sdk.js";

vi.mock("../../plugin-host/dist/index.js", () => import("../../plugin-host/src/index.js"));

it("#130 updates working and idle sessions, revokes old tools, and discovers newly enabled plugins", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-live-"));
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = createInterface({ input: output });
  const handles: AgentSessionHandle[] = [];
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const schemas: string[][] = [];
  const server = startRpcServer({ input, output, sessionFactory: async (opts) => {
    const handle = await createAgentSession({
      ...opts, cwd, homeDir: cwd, model: "mock", enableLocalPlugins: true,
      enableWebTools: false, enableSearchTools: false, enableSkills: false,
      enableOrchestrationTools: false, enableMcpTools: false, enableKnowledgeTools: false,
      streamFn: async function* (request) {
        schemas.push((request.tools ?? []).map((tool) => tool.name));
        if (schemas.length === 1) {
          entered();
          await gate;
          yield { type: "tool_call_end", name: "live_ping", id: "call", arguments: {}, argumentsJson: "{}" };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        yield { type: "text_delta", text: "done" };
        yield { type: "done", stopReason: "end_turn" };
      },
    });
    handles.push(handle);
    return handle;
  } });
  let seq = 0;
  const call = (method: string, params: object = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = ++seq;
    const receive = (line: string) => {
      const frame = JSON.parse(line);
      if (frame.id !== id) return;
      lines.off("line", receive);
      if (frame.error) reject(new Error(frame.error.message));
      else resolve(frame.result);
    };
    lines.on("line", receive);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const reload = (disabledCapabilities: string[]) => call("plugins.reload", { disabledCapabilities, preserveMounted: true });
  const tools = (handle: AgentSessionHandle) => handle.agent.getActiveToolSchemas().map((tool) => tool.name);
  try {
    await call("session.create");
    const dir = path.join(cwd, ".zenshi", "plugins", "different-folder");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "zenshi-plugin.json"), JSON.stringify({
      schemaVersion: 1, id: "test.live", name: "Live", version: "1.0.0", apiVersion: "1.0",
      engines: { zenshi: "*" }, kind: "code", entry: "./index.mjs",
    }));
    const log = path.join(cwd, "events");
    fs.writeFileSync(path.join(dir, "index.mjs"), `
      import fs from 'node:fs';
      export default { id: 'test.live', activate(ctx) {
        const log = text => fs.appendFileSync(${JSON.stringify(log)}, text);
        log('A');
        ctx.registerTool({ name: 'live_ping', description: 'Ping', inputSchema: {type:'object'},
          execute() { log('T'); return { content: 'pong' }; } });
        ctx.registerHook('turn:complete', () => { log('H'); });
        ctx.ui.registerComposerAction({ id: 'run', label: 'Run', onTrigger: () => ({action:'replaceAll', text:'changed'}) });
        ctx.rpc.handle('info', async () => (await ctx.session.getInfo()).id);
        return () => log('D');
      } };
    `);
    await call("session.create");
    await reload([]);
    for (const handle of handles) {
      expect(tools(handle)).toContain("live_ping");
      expect(await handle.callPluginRpc("test.live", "info")).toMatchObject({ result: handle.sessionId });
    }
    expect(fs.readFileSync(log, "utf8")).toBe("AA");
    const working = handles[0]!;
    const before = await call("plugins.listComposerActions", { sessionId: working.sessionId });
    const prompt = working.prompt("hello");
    await started;
    await reload(["local.plugin.test.live"]);
    expect(working.agent.isRunning).toBe(true);
    for (const handle of handles) {
      expect(tools(handle)).not.toContain("live_ping");
      expect(handle.listPluginComposerActions()).toEqual([]);
      expect(await handle.callPluginRpc("test.live", "info")).toMatchObject({ ok: false });
    }
    release();
    await prompt;
    expect(schemas[0]).toContain("live_ping");
    expect(schemas[1]).not.toContain("live_ping");
    expect(fs.readFileSync(log, "utf8")).toBe("AADD");
    await reload([]);
    for (const handle of handles) {
      expect(tools(handle).filter((name) => name === "live_ping")).toHaveLength(1);
      expect(handle.listPluginComposerActions()).toHaveLength(1);
    }
    const invoke = {
      sessionId: working.sessionId, actionId: "test.live:run", draft: { text: "", version: 0 },
    };
    expect(await call("plugins.invokeComposerAction", { ...invoke, revision: before.revision })).toEqual({ action: "noop" });
    const fresh = await call("plugins.listComposerActions", { sessionId: working.sessionId });
    expect(await call("plugins.invokeComposerAction", { ...invoke, revision: fresh.revision })).toMatchObject({ action: "replaceAll" });
    await reload(["test.live"]);
    await call("session.create");
    expect(handles).toHaveLength(3);
    expect(handles.every((handle) => !tools(handle).includes("live_ping"))).toBe(true);
    expect(fs.readFileSync(log, "utf8")).toBe("AADDAADD");
  } finally {
    release();
    await server.stop();
    lines.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

it("#130 restores deferred bundle tools and removes them again after activation", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-bundles-"));
  const disabledCapabilities = ["zenshi.bundle.swarm", "zenshi.mcp.filesystem"];
  const handle = await createAgentSession({
    cwd, homeDir: cwd, model: "mock", enableLocalPlugins: false, enableWebTools: false,
    enableMcpTools: true, enableOrchestrationTools: true, disabledCapabilities,
    streamFn: async function* () { yield { type: "done", stopReason: "end_turn" }; },
  });
  const names = () => [...handle.agent.getActiveToolSchemas(), ...handle.agent.getDeferredToolSchemas()]
    .map((schema) => schema.name);
  try {
    const original = names();
    expect(original).not.toContain("swarm");
    expect(original).not.toContain("list_mcp_resources");
    await handle.reloadSkills({ disabledCapabilities: [] });
    expect(names()).toEqual(expect.arrayContaining(["swarm", "list_mcp_resources"]));
    handle.agent.activateTools(["swarm", "list_mcp_resources"]);
    await handle.reloadSkills({ disabledCapabilities });
    expect(names()).toEqual(original);
  } finally {
    await handle.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
