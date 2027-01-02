import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { register } from "tsx/esm/api";
import type { ZenshiPluginHost } from "@zenshi/plugin-host";

// Bootstrap the host from source outside Vite's module runner. Unregister the
// TypeScript loader before importing fixtures so Node owns both module caches.
const source = register({ namespace: "plugin-reload" });
const { ZenshiPluginHost: Host } = await source.import("../src/index.ts", import.meta.url)
  .finally(() => source.unregister()) as typeof import("@zenshi/plugin-host");

const roots: string[] = [];
const hosts: ZenshiPluginHost[] = [];

function fixture() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-reload-"));
  roots.push(homeDir);
  const root = path.join(homeDir, "plugins");
  const open = (maxConsecutiveFailures?: number) => {
    const host = new Host({ discovery: { homeDir, cliPluginDirs: [root] }, maxConsecutiveFailures });
    hosts.push(host);
    return host;
  };
  const write = (name: string, content: string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  const plugin = (id: string, source: string, entry = "dist/index.mjs") => {
    write(`${id}/plugin.json`, JSON.stringify({ id, version: "1.0.0", entry }));
    write(`${id}/${entry}`, source);
  };
  return { root, open, plugin, write };
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const refresh = { disabled: new Set<string>(), preserveMounted: false };

describe("#210 same-path plugin upgrades", () => {
  it("refreshes nested imports outside the entry folder, including callbacks loaded after activation", async () => {
    const { root, open, plugin, write } = fixture();
    const install = (version: number) => {
      plugin("demo", `
        import { page, sdk } from '../ui/page.mjs?lang=en#settings';
        import { definePlugin } from '@zenshi/plugin-sdk';
        export default definePlugin(ctx => {
          ctx.registerSettingsPage({ title: page });
          ctx.rpc.handle('sdk', () => sdk === definePlugin && sdk);
          ctx.rpc.handle('click', async () => (await import('../ui/lazy.mjs')).click());
          ctx.registerHook('turn:start', () => ctx.logger.info(page));
          ctx.onDispose(() => ctx.logger.info('disposed ' + page));
        });`);
      write("demo/ui/page.mjs", `
        import { label } from './deep/label.mjs';
        export { definePlugin as sdk } from '@zenshi/plugin-sdk';
        const url = new URL(import.meta.url);
        export const page = label + '-' + url.searchParams.get('lang') + url.hash;`);
      write("demo/ui/lazy.mjs", `export { click } from './deep/action.mjs';`);
      write("demo/ui/deep/label.mjs", `export const label = 'page-${version}';`);
      write("demo/ui/deep/action.mjs", `export const click = () => 'click-${version}';`);
    };
    install(1);
    const host = open();
    expect((await host.loadLocalPlugins()).errors).toEqual([]);
    const sdk = (await host.callPluginRpc("demo", "sdk")).result;
    expect(sdk).toBeTypeOf("function");
    expect(host.listSettingsPages()).toMatchObject([{ title: "page-1-en#settings" }]);
    expect(await host.callPluginRpc("demo", "click")).toEqual({ ok: true, result: "click-1" });

    // Only edit a lazy grandchild, with the same length and timestamp.
    const action = path.join(root, "demo/ui/deep/action.mjs");
    const before = fs.statSync(action);
    write("demo/ui/deep/action.mjs", `export const click = () => 'click-2';`);
    fs.utimesSync(action, before.atime, before.mtime);
    await host.reloadPlugin("demo");
    expect(await host.callPluginRpc("demo", "click")).toEqual({ ok: true, result: "click-2" });

    fs.rmSync(path.join(root, "demo"), { recursive: true });
    install(3);
    expect((await host.loadLocalPlugins({}, refresh)).errors).toEqual([]);
    const fresh = open();
    expect((await fresh.loadLocalPlugins()).errors).toEqual([]);
    for (const session of [host, fresh]) {
      expect(session.listSettingsPages()).toMatchObject([{ title: "page-3-en#settings" }]);
      expect(await session.callPluginRpc("demo", "click")).toEqual({ ok: true, result: "click-3" });
      expect((await session.callPluginRpc("demo", "sdk")).result).toBe(sdk);
      expect(session.kernel.getMetrics().hooks).toBe(1);
    }
    await host.kernel.emitHook("turn:start");
    expect(host.kernel.getLogs("demo").map((log) => log.message)).toEqual([
      "disposed page-1-en#settings", "disposed page-1-en#settings", "page-3-en#settings",
    ]);
    await host.loadLocalPlugins({}, { disabled: new Set(["demo"]), preserveMounted: true });
    expect(host.listSettingsPages()).toEqual([]);
    expect(host.kernel.getMetrics().hooks).toBe(0);
    expect((await host.callPluginRpc("demo", "click")).ok).toBe(false);
  });

  it("updates CJS entry, nested require and dynamic ESM imports without evicting other plugins", async () => {
    const { open, plugin, write } = fixture();
    for (const id of ["demo", "demo-extra"]) {
      plugin(id, `
        const helper = require('../lib/helper.cjs');
        module.exports = ctx => {
          ctx.rpc.handle('value', async () => [helper.value, (await import('../lib/lazy.mjs')).value]);
          ctx.rpc.handle('identity', () => require('../lib/helper.cjs'));
        };`, "dist/index.cjs");
      write(`${id}/lib/helper.cjs`, `module.exports = require('./nested/data.json');`);
      write(`${id}/lib/nested/data.json`, `{"value":1}`);
      write(`${id}/lib/lazy.mjs`, `export const value = 1;`);
    }
    const host = open();
    expect((await host.loadLocalPlugins()).errors).toEqual([]);
    const other = (await host.callPluginRpc("demo-extra", "identity")).result;
    expect(await host.callPluginRpc("demo", "value")).toEqual({ ok: true, result: [1, 1] });
    write("demo/lib/nested/data.json", `{"value":2}`);
    await host.reloadPlugin("demo");
    expect(await host.callPluginRpc("demo", "value")).toEqual({ ok: true, result: [2, 1] });
    write("demo/lib/lazy.mjs", `export const value = 2;`);
    await host.reloadPlugin("demo");
    expect(await host.callPluginRpc("demo", "value")).toEqual({ ok: true, result: [2, 2] });
    expect((await host.callPluginRpc("demo-extra", "identity")).result).toBe(other);
    expect(await host.callPluginRpc("demo-extra", "value")).toEqual({ ok: true, result: [1, 1] });
  });

  it("reloads CommonJS re-exports from ESM and reuses unchanged and external modules", async () => {
    const { open, plugin, write } = fixture();
    plugin("demo", `
      import state from '../bridge.cjs';
      import { token } from '../local.mjs';
      import { shared } from '../../outside.mjs';
      import dependency from '../node_modules/shared/index.cjs';
      export default ctx => {
        ctx.rpc.handle('inspect', () => ({ state, token, shared, dependency }));
      };`);
    write("demo/bridge.cjs", `module.exports = require('./deep/state.cjs');`);
    write("demo/deep/state.cjs", `module.exports = 'first';`);
    write("demo/local.mjs", `export const token = {};`);
    write("outside.mjs", `export const shared = {};`);
    write("demo/node_modules/shared/index.cjs", `module.exports = {};`);
    const host = open();
    const inspect = async () => (await host.callPluginRpc("demo", "inspect")).result as Record<string, unknown>;
    expect((await host.loadLocalPlugins()).errors).toEqual([]);
    const before = await inspect();
    expect(before.state).toBe("first");
    write("demo/config.json", `{"enabled":true}`);
    await host.reloadPlugin("demo");
    expect((await inspect()).token).toBe(before.token);
    write("demo/deep/state.cjs", `module.exports = 'second';`);
    await host.reloadPlugin("demo");
    const after = await inspect();
    expect(after.state).toBe("second");
    expect(after.token).not.toBe(before.token);
    expect(after.shared).toBe(before.shared);
    expect(after.dependency).toBe(before.dependency);
  });

  it("refreshes synchronous require of ESM after uninstalling and reinstalling at the same path", async () => {
    const { root, open, plugin, write } = fixture();
    const host = open();
    for (const version of [1, 2, 3]) {
      if (version > 1) {
        fs.rmSync(path.join(root, "demo"), { recursive: true });
        await host.loadLocalPlugins({}, refresh);
        expect(host.kernel.hasPlugin("demo")).toBe(false);
      }
      plugin("demo", `module.exports = ctx => {
        ctx.rpc.handle('read', () => require('../ui/page.mjs').label);
      };`, "dist/index.cjs");
      write("demo/ui/page.mjs", `export { label } from './deep/label.mjs';`);
      write("demo/ui/deep/label.mjs", `export const label = ${version};`);
      expect((await host.loadLocalPlugins({}, refresh)).errors).toEqual([]);
      expect(await host.callPluginRpc("demo", "read")).toEqual({ ok: true, result: version });
    }
  });

  it("binds cycles back to the entry for each mount", async () => {
    const { open, plugin, write } = fixture();
    plugin("demo", `
      import { fromEntry } from '../cycle.mjs';
      export const identity = {};
      export default ctx => ctx.rpc.handle('same', () => fromEntry() === identity);`);
    write("demo/cycle.mjs", `import { identity } from './dist/index.mjs'; export const fromEntry = () => identity;`);
    const host = open();
    expect((await host.loadLocalPlugins()).errors).toEqual([]);
    expect(await host.callPluginRpc("demo", "same")).toEqual({ ok: true, result: true });
    await host.reloadPlugin("demo");
    expect(await host.callPluginRpc("demo", "same")).toEqual({ ok: true, result: true });
  });

  it("retains good settings and callbacks on import or activation failure and recovers on retry", async () => {
    const { open, plugin, write } = fixture();
    plugin("demo", `
      import { createRequire } from 'node:module';
      import { title } from '../ui.mjs';
      const require = createRequire(import.meta.url);
      export default ctx => {
        ctx.registerSettingsPage({ title });
        ctx.registerHook('turn:start', () => {});
        ctx.rpc.handle('read', () => require('../state.cjs'));
        ctx.onDispose(() => ctx.logger.info('disposed ' + title));
        if (require('../state.cjs') === 'fail') throw new Error('activation failed');
      };`);
    write("demo/ui.mjs", `export const title = 'good';`);
    write("demo/state.cjs", `module.exports = 'good';`);
    const host = open();
    expect((await host.loadLocalPlugins()).errors).toEqual([]);
    write("demo/ui.mjs", `import '@zenshi/core'; export const title = 'blocked';`);
    await expect(host.reloadPlugin("demo")).rejects.toThrow(/private internal package/);
    expect(host.kernel.getLogs("demo")).toHaveLength(0);
    write("demo/ui.mjs", `export const title = 'bad';`);
    write("demo/state.cjs", `module.exports = 'fail';`);
    await expect(host.reloadPlugin("demo")).rejects.toThrow("activation failed");
    expect(host.kernel.getLogs("demo").map((log) => log.message)).toEqual(["disposed good", "disposed bad"]);
    expect(host.listSettingsPages()).toMatchObject([{ title: "good" }]);
    expect(await host.callPluginRpc("demo", "read")).toEqual({ ok: true, result: "good" });
    expect(host.kernel.getMetrics().hooks).toBe(1);
    write("demo/ui.mjs", `export const title = 'fixed';`);
    write("demo/state.cjs", `module.exports = 'fixed';`);
    await host.reloadPlugin("demo");
    expect(host.listSettingsPages()).toMatchObject([{ title: "fixed" }]);
    expect(await host.callPluginRpc("demo", "read")).toEqual({ ok: true, result: "fixed" });
    expect(host.kernel.getMetrics().hooks).toBe(1);
  });

  it("honors quarantine when the replacement fails activation", async () => {
    const { open, plugin } = fixture();
    plugin("demo", `export default ctx => { ctx.registerSettingsPage({ title: 'good' }); };`);
    const host = open(1);
    expect((await host.loadLocalPlugins()).errors).toEqual([]);
    plugin("demo", `export default () => { throw new Error('broken'); };`);
    await expect(host.reloadPlugin("demo")).rejects.toThrow("broken");
    expect(host.kernel.getPluginHealth("demo").state).toBe("quarantined");
    expect(host.listSettingsPages()).toEqual([]);
    expect(host.kernel.hasPlugin("demo")).toBe(false);
  });
});
