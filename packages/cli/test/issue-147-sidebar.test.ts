import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { startRpcServer } from "../src/rpc-server.js";

vi.mock("../../plugin-host/dist/index.js", () => import("../../plugin-host/src/index.js"));

it("#147 discovers only global sidebar slots without a chat, gates actions and revokes the host on reload", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-sidebar-"));
  const cwd = path.join(home, "workspace");
  const events = path.join(home, "events");
  for (const [root, id] of [[home, "test.global"], [cwd, "test.workspace"], [home, "test.disabled"]] as const) {
    const dir = path.join(root, ".zenshi", "plugins", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "zenshi-plugin.json"), JSON.stringify({
      schemaVersion: 1, id, name: id, version: "1.0.0", apiVersion: "1.0",
      engines: { zenshi: "*" }, kind: "code", entry: "./index.mjs",
    }));
    fs.writeFileSync(path.join(dir, "index.mjs"), `
      import fs from 'node:fs';
      export default { id: '${id}', activate(ctx) {
        const log = text => fs.appendFileSync(${JSON.stringify(events)}, text);
        log('${id}');
        for (const slot of ['sidebar.navigation','sidebar.project.actions','sidebar.session.actions','sidebar.footer','composer.above'])
          ctx.ui.registerSlot({id:slot,slot,kind:'button',label:'Test',actionId:'show'});
        ctx.ui.registerComposerAction({ id:'show', label:'Test', placement:'sidebar',
          onTrigger: draft => ({action:'noop',notice:JSON.stringify(draft)}) });
        ctx.rpc.handle('check', () => 'ready');
        return () => log('disposed');
      } };
    `);
  }
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = createInterface({ input: output });
  const sessionFactory = vi.fn(async () => { throw new Error("unexpected chat"); });
  const server = startRpcServer({ input, output, sessionFactory, defaultSessionOptions: { homeDir: home, cwd } });
  let seq = 0;
  const call = (method: string, params: object) => new Promise<Record<string, unknown>>((resolve, reject) => {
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
  try {
    const list = () => call("plugins.listComposerActions", { globalSidebar: true, cwd, disabledCapabilities: ["local.plugin.test.disabled"] });
    const catalog = await list();
    expect(catalog.slots).toHaveLength(4);
    expect(catalog.actions).toEqual([]);
    expect(await list()).toEqual(catalog);
    expect(fs.readFileSync(events, "utf8")).toBe("test.global");
    const sidebar = { slot: "sidebar.session.actions", slotId: "test.global:sidebar.session.actions", sessionId: "other", projectId: "p", cwd };
    const invoke = { actionId: "test.global:show", sidebar, draft: { text: "private" } };
    const result = await call("plugins.invokeSidebarAction", invoke);
    expect(JSON.parse(String(result.notice))).toMatchObject({ synced: false, text: "", sidebar, sessionId: "other" });
    expect(await call("plugins.invokeSidebarAction", { ...invoke, sessionId: "active" })).toEqual({ action: "noop" });
    expect(await call("plugins.invokeSidebarAction", { ...invoke, sidebar: { ...sidebar, slotId: "test.global:sidebar.footer" } })).toEqual({ action: "noop" });
    const rpc = { globalSidebar: true, pluginId: "test.global", method: "check" };
    expect(await call("plugin.rpcCall", rpc)).toMatchObject({ ok: true, result: "ready" });
    await call("plugins.reload", { disabledCapabilities: ["test.global", "test.disabled"] });
    expect(await call("plugins.invokeSidebarAction", invoke)).toEqual({ action: "noop" });
    expect(await call("plugin.rpcCall", rpc)).toEqual({ ok: false });
    expect((await list()).slots).toEqual([]);
    expect(fs.readFileSync(events, "utf8")).toBe("test.globaldisposed");
    expect(sessionFactory).not.toHaveBeenCalled();
  } finally {
    await server.stop();
    lines.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
