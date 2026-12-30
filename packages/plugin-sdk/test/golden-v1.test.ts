/**
 * Golden Compatibility Test for frozen `apiVersion: "1.0"` contract using `createMockPluginHost()`.
 */

import { describe, expect, it } from "vitest";
import {
  PLUGIN_SDK_API_VERSION,
  assertCleanDispose,
  createMockPluginHost,
  definePlugin,
  defineSeam,
  validatePluginManifest,
  type ZenshiPluginManifest,
} from "@zenshi/plugin-sdk";

interface FormatterSeam {
  format(text: string): string;
}

const FORMATTER_SEAM = defineSeam<FormatterSeam>(
  "golden.v1.formatter",
  "Golden v1.0 text formatter seam",
);

const GOLDEN_V1_MANIFEST: ZenshiPluginManifest = {
  schemaVersion: 1,
  id: "koko.golden-v1-fixture",
  name: "Golden v1.0 Fixture Plugin",
  version: "1.0.0",
  apiVersion: PLUGIN_SDK_API_VERSION,
  engines: { zenshi: ">=0.1.0 <2.0.0" },
  kind: "code",
  entry: "./index.js",
  capabilities: {
    required: ["tools.register", "commands.register"],
    optional: ["ui.auxPane"],
  },
};

function createGoldenV1Plugin(disposedEvents: string[] = []) {
  return definePlugin({
    id: GOLDEN_V1_MANIFEST.id,
    apiVersion: GOLDEN_V1_MANIFEST.apiVersion,
    capabilities: GOLDEN_V1_MANIFEST.capabilities,
    async activate(ctx) {
      const hasAuxPane = ctx.capabilities.has("ui.auxPane");
      await ctx.storage.set("uiMode", hasAuxPane ? "desktop" : "cli-degraded");
      ctx.logger.info("golden-v1 activated", { hasAuxPane });

      ctx.provide(FORMATTER_SEAM, {
        format: (text) => `[v1:${text.trim().toUpperCase()}]`,
      });

      let activeFormatter: FormatterSeam | undefined;
      ctx.consume(FORMATTER_SEAM, (impl, scope) => {
        activeFormatter = impl;
        scope.onDispose(() => {
          activeFormatter = undefined;
          disposedEvents.push("seam-consumer");
        });
      });

      ctx.registerTool({
        name: "golden_format",
        description: "Format text via golden v1.0 seam",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
        execute(args) {
          const text = String(args["text"] ?? "");
          return {
            content: activeFormatter ? activeFormatter.format(text) : text,
          };
        },
      });

      ctx.registerCommand({
        name: "golden-status",
        description: "Report golden plugin mode",
        async execute() {
          const mode = await ctx.storage.get<string>("uiMode");
          return { handled: true, output: `mode=${mode}` };
        },
      });

      ctx.registerHook("turn:before", (payload) => {
        return {
          patch: {
            taggedBy: ctx.pluginId,
            originalKeys: Object.keys(payload.data),
          },
        };
      });

      ctx.onDispose(() => {
        disposedEvents.push("plugin-teardown");
      });
    },
  });
}

describe("Golden Compatibility Test (apiVersion 1.0 fixture via createMockPluginHost)", () => {
  it("validates golden manifest and runs full lifecycle + graceful optional-capability degradation", async () => {
    const validation = validatePluginManifest(GOLDEN_V1_MANIFEST);
    expect(validation.ok).toBe(true);

    const events: string[] = [];
    const host = createMockPluginHost({
      apiVersion: "1.0",
      capabilities: ["tools.register", "commands.register", "seams.provide", "seams.consume"],
    });

    const mounted = await host.mount(createGoldenV1Plugin(events));
    expect(mounted.pluginId).toBe("koko.golden-v1-fixture");

    const toolRes = await host.invokeTool("golden_format", { text: "hello zenshi" });
    expect(toolRes.content).toBe("[v1:HELLO ZENSHI]");

    const cmdRes = await host.invokeCommand("golden-status");
    expect(cmdRes?.output).toBe("mode=cli-degraded");

    const hookResults = await host.emitHook("turn:before", { prompt: "test" });
    expect(hookResults).toHaveLength(1);
    expect(hookResults[0]?.patch?.["taggedBy"]).toBe("koko.golden-v1-fixture");

    expect(host.getLogs("koko.golden-v1-fixture")).toHaveLength(1);
    expect(host.getStorageSnapshot("koko.golden-v1-fixture")).toEqual({ uiMode: "cli-degraded" });

    // Reload and verify clean re-activation without collisions.
    await host.reload(mounted.pluginId, createGoldenV1Plugin(events));
    const afterReload = await host.invokeTool("golden_format", { text: "reloaded" });
    expect(afterReload.content).toBe("[v1:RELOADED]");

    await host.disposeAll();
    expect(host.getActiveCounts()).toEqual({
      plugins: 0,
      tools: 0,
      commands: 0,
      hooks: 0,
      seams: 0,
      seamConsumers: 0,
    });
    expect(events).toContain("plugin-teardown");
    expect(events).toContain("seam-consumer");
  });

  it("passes assertCleanDispose with zero resource leaks", async () => {
    await assertCleanDispose(createGoldenV1Plugin(), {
      capabilities: ["tools.register", "commands.register", "ui.auxPane"],
      async exercise(host) {
        const cmdRes = await host.invokeCommand("golden-status");
        expect(cmdRes?.output).toBe("mode=desktop");
      },
    });
  });
});
