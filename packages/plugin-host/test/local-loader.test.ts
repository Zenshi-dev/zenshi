import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ForbiddenImportError,
  ZenshiPluginHost,
  discoverLocalPlugins,
  scanForbiddenImports,
} from "@zenshi/plugin-host";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Local zero-upload discovery, private-import guard, Project Trust & Node 24 .ts/.mjs /reload", () => {
  it("blocks private internal @zenshi/* package imports while allowing @zenshi/plugin-sdk and ignoring comments", () => {
    const cleanSource = `
      // Never import "@zenshi/core" in plugins
      /* import { ZenshiAgent } from "@zenshi/core"; */
      import { definePlugin, defineSeam } from "@zenshi/plugin-sdk";
      export default definePlugin(() => {});
    `;
    expect(scanForbiddenImports(cleanSource, "clean.ts")).toEqual([]);

    const badSource = `
      import { ZenshiAgent } from "@zenshi/core";
      import { something } from "@zenshi/ai/router";
      const sess = require("@zenshi/session");
      const dyn = import("@zenshi/plugin-host");
    `;
    const hits = scanForbiddenImports(badSource, "bad.ts");
    const specifiers = hits.map((h) => h.specifier).sort();
    expect(specifiers).toEqual([
      "@zenshi/ai/router",
      "@zenshi/core",
      "@zenshi/plugin-host",
      "@zenshi/session",
    ]);
  });

  it("discovers workspace, link, and global plugins with deterministic precedence, collision diagnostics, and Project Trust", () => {
    const root = makeTempDir("zenshi-discover-");
    const workspaceDir = path.join(root, "workspace");
    const homeDir = path.join(root, "home");
    const linkedDir = path.join(root, "dev-linked");

    // 1. Workspace code plugin + workspace declarative plugin.
    const wsCodeDir = path.join(workspaceDir, ".zenshi", "plugins", "shared-id");
    fs.mkdirSync(wsCodeDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsCodeDir, "index.mjs"),
      `export default function (ctx) { ctx.logger.info("ws"); }\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(wsCodeDir, "zenshi-plugin.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "koko.shared",
        name: "Workspace Shared",
        version: "1.0.0",
        apiVersion: "1.0",
        engines: { zenshi: ">=0.1.0 <2.0.0" },
        kind: "code",
        entry: "./index.mjs",
      }),
      "utf8",
    );

    const wsDeclDir = path.join(workspaceDir, ".zenshi", "plugins", "decl-only");
    fs.mkdirSync(wsDeclDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsDeclDir, "zenshi-plugin.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "koko.decl-safe",
        name: "Safe Declarative",
        version: "1.0.0",
        apiVersion: "1.0",
        engines: { zenshi: ">=0.1.0 <2.0.0" },
        kind: "declarative",
        contributes: { skills: ["./SKILL.md"] },
      }),
      "utf8",
    );

    // 2. Global plugin with same ID "koko.shared" (lower precedence -> collision loser when workspace trusted).
    const globalPluginDir = path.join(homeDir, ".zenshi", "plugins", "shared-global");
    fs.mkdirSync(globalPluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(globalPluginDir, "index.mjs"),
      `export default function (ctx) { ctx.logger.info("global"); }\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(globalPluginDir, "zenshi-plugin.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "koko.shared",
        name: "Global Shared",
        version: "0.9.0",
        apiVersion: "1.0",
        engines: { zenshi: ">=0.1.0 <2.0.0" },
        kind: "code",
        entry: "./index.mjs",
      }),
      "utf8",
    );

    // 3. Linked dev plugin registered via `.links.json`.
    fs.mkdirSync(linkedDir, { recursive: true });
    fs.writeFileSync(
      path.join(linkedDir, "index.mjs"),
      `export default function (ctx) { ctx.logger.info("linked"); }\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(linkedDir, "zenshi-plugin.json"),
      JSON.stringify({
        schemaVersion: 1,
        id: "koko.linked-dev",
        name: "Linked Dev",
        version: "0.1.0",
        apiVersion: "1.0",
        engines: { zenshi: ">=0.1.0 <2.0.0" },
        kind: "code",
        entry: "./index.mjs",
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(homeDir, ".zenshi", "plugins", ".links.json"),
      JSON.stringify([linkedDir]),
      "utf8",
    );

    // Untrusted workspace: declarative plugin loads, workspace code plugin is blocked!
    const untrusted = discoverLocalPlugins({
      workspaceDir,
      homeDir,
      workspaceTrusted: false,
    });
    expect(untrusted.plugins.some((p) => p.id === "koko.decl-safe")).toBe(true);
    expect(untrusted.issues.some((i) => i.code === "UNTRUSTED_WORKSPACE_CODE")).toBe(true);
    const sharedUntrusted = untrusted.plugins.find((p) => p.id === "koko.shared");
    expect(sharedUntrusted?.source).toBe("global");

    // Trusted workspace: workspace wins over global and reports explicit collision diagnostic!
    const trusted = discoverLocalPlugins({
      workspaceDir,
      homeDir,
      workspaceTrusted: true,
    });
    const sharedTrusted = trusted.plugins.find((p) => p.id === "koko.shared");
    expect(sharedTrusted?.source).toBe("workspace");
    expect(trusted.plugins.some((p) => p.id === "koko.linked-dev" && p.source === "link")).toBe(true);
    expect(trusted.collisions).toHaveLength(1);
    expect(trusted.collisions[0]?.pluginId).toBe("koko.shared");
    expect(trusted.collisions[0]?.winner.source).toBe("workspace");
    expect(trusted.collisions[0]?.losers[0]?.source).toBe("global");
  });

  it("natively executes and hot-reloads .ts and .mjs extensions via /reload with zero leaked resources", async () => {
    const root = makeTempDir("zenshi-hotreload-");
    const workspaceDir = path.join(root, "workspace");
    const homeDir = path.join(root, "home");
    const extDir = path.join(workspaceDir, ".zenshi", "extensions");
    fs.mkdirSync(extDir, { recursive: true });

    const tsExtPath = path.join(extDir, "greeter.ts");
    const mjsExtPath = path.join(extDir, "counter.mjs");

    // Real TypeScript extension using TS interfaces & type annotations (executed natively by Node 24!).
    fs.writeFileSync(
      tsExtPath,
      [
        `import type { PluginContext } from "@zenshi/plugin-sdk";`,
        `interface GreetInput { name?: string }`,
        `const VERSION: string = "ts-v1";`,
        `export default function activate(ctx: PluginContext): void {`,
        `  ctx.registerTool({`,
        `    name: "ts_greet",`,
        `    description: "TS greeter tool",`,
        `    inputSchema: { type: "object" },`,
        `    execute(args: Readonly<Record<string, unknown>>) {`,
        `      const input = args as GreetInput;`,
        `      return { content: \`\${VERSION}:\${input.name ?? "world"}\` };`,
        `    },`,
        `  });`,
        `  ctx.onDispose(() => {`,
        `    ctx.logger.info("disposed-ts-v1");`,
        `  });`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    fs.writeFileSync(
      mjsExtPath,
      [
        `export default function activate(ctx) {`,
        `  ctx.registerCommand({`,
        `    name: "mjs-ver",`,
        `    description: "Report mjs extension version",`,
        `    execute() { return { handled: true, output: "mjs-v1" }; },`,
        `  });`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    const host = new ZenshiPluginHost({
      discovery: {
        workspaceDir,
        homeDir,
        workspaceTrusted: true,
      },
    });

    const summary = await host.loadLocalPlugins();
    expect(summary.errors).toEqual([]);
    expect(summary.mounted).toHaveLength(2);

    expect((await host.kernel.invokeTool("ts_greet", { name: "Zenshi" })).content).toBe(
      "ts-v1:Zenshi",
    );
    expect((await host.kernel.invokeCommand("mjs-ver"))?.output).toBe("mjs-v1");

    // Edit both .ts and .mjs files on disk and trigger /reload!
    // Also verify runtime value imports from "@zenshi/plugin-sdk" (definePlugin + defineSeam) inside external .ts files!
    fs.writeFileSync(
      tsExtPath,
      [
        `import { definePlugin, defineSeam, type PluginContext } from "@zenshi/plugin-sdk";`,
        `const VERSION: string = "ts-v2-reloaded";`,
        `const EXT_SEAM = defineSeam<string>("ext.greeter.version", "Greeter extension version");`,
        `export default definePlugin({`,
        `  activate(ctx: PluginContext): void {`,
        `    ctx.provide(EXT_SEAM, VERSION);`,
        `    ctx.registerTool({`,
        `      name: "ts_greet",`,
        `      description: "TS greeter tool v2",`,
        `      inputSchema: { type: "object" },`,
        `      execute(args: Readonly<Record<string, unknown>>) {`,
        `        return { content: \`\${VERSION}:\${String(args["name"] ?? "world")}\` };`,
        `      },`,
        `    });`,
        `  },`,
        `});`,
      ].join("\n"),
      "utf8",
    );

    fs.writeFileSync(
      mjsExtPath,
      [
        `export default function activate(ctx) {`,
        `  ctx.registerCommand({`,
        `    name: "mjs-ver",`,
        `    description: "Report mjs extension version v2",`,
        `    execute() { return { handled: true, output: "mjs-v2-reloaded" }; },`,
        `  });`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    const reloadResult = await host.reloadAll();
    expect(reloadResult.errors).toEqual([]);
    expect(reloadResult.reloaded).toHaveLength(2);

    // Verify old v1 disposer ran and new v2 code is live with zero duplicate tools/commands.
    expect(host.kernel.getLogs("ext.greeter").some((l) => l.message === "disposed-ts-v1")).toBe(
      true,
    );
    expect((await host.kernel.invokeTool("ts_greet", { name: "Zenshi" })).content).toBe(
      "ts-v2-reloaded:Zenshi",
    );
    expect(host.kernel.seams.listSeamIds()).toContain("ext.greeter.version");
    expect((await host.kernel.invokeCommand("mjs-ver"))?.output).toBe("mjs-v2-reloaded");
    expect(host.kernel.getMetrics().tools).toBe(1);
    expect(host.kernel.getMetrics().commands).toBe(1);

    // Attempting to load a file importing forbidden `@zenshi/core` throws ForbiddenImportError.
    const forbiddenPath = path.join(extDir, "illegal.ts");
    fs.writeFileSync(
      forbiddenPath,
      `import { ZenshiAgent } from "@zenshi/core";\nexport default () => { void ZenshiAgent; };\n`,
      "utf8",
    );
    await expect(host.loadFromFile(forbiddenPath, "ext.illegal")).rejects.toThrow(
      ForbiddenImportError,
    );

    await host.dispose();
    expect(host.kernel.getMetrics().activePlugins).toBe(0);
    expect(host.kernel.getMetrics().tools).toBe(0);
  });
});
