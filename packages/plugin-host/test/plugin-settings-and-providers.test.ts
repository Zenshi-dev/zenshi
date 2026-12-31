import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { definePlugin, type PluginProviderInfo } from "@zenshi/plugin-sdk";
import { MicroSeamKernel } from "../src/index.js";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp file lock
    }
  }
});

describe("Plugin Platform APIs (providers, persistent storage, live config, settings page)", () => {
  const sampleProviders: readonly PluginProviderInfo[] = [
    {
      id: "ep-king",
      name: "King Relay",
      model: "deepseek-reasoner",
      protocol: "openai-chat",
      baseUrl: "https://king.example.test/v1",
      enabled: true,
    },
    {
      id: "ep-direct",
      name: "Direct Anthropic",
      model: "claude-sonnet-4-5",
      protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      enabled: true,
    },
  ];

  it("persists ctx.storage and ctx.config to disk across kernel restarts", async () => {
    const storageDir = makeTempDir("zenshi-plugin-persist-");

    const plugin = definePlugin({
      id: "provider-identity",
      async activate(ctx) {
        await ctx.storage.set("versionCache", { fetchedAt: 1700000000, tag: "2.1.0" });
        await ctx.config.set("perProvider", {
          "ep-king": { enabled: true, profile: "custom-client", version: "2.1.0" },
        });
      },
    });

    const kernel1 = new MicroSeamKernel({
      storageDir,
      initialProviders: sampleProviders,
    });
    await kernel1.mountPlugin(plugin);
    await kernel1.dispose();

    // Boot a brand-new kernel pointing at the same storageDir and verify persistence
    let restoredStorage: unknown;
    let restoredConfig: unknown;
    const readerPlugin = definePlugin({
      id: "provider-identity",
      async activate(ctx) {
        restoredStorage = await ctx.storage.get("versionCache");
        restoredConfig = ctx.config.get("perProvider");
      },
    });

    const kernel2 = new MicroSeamKernel({
      storageDir,
      initialProviders: sampleProviders,
    });
    await kernel2.mountPlugin(readerPlugin);
    expect(restoredStorage).toEqual({ fetchedAt: 1700000000, tag: "2.1.0" });
    expect(restoredConfig).toEqual({
      "ep-king": { enabled: true, profile: "custom-client", version: "2.1.0" },
    });
    await kernel2.dispose();
  });

  it("exposes providers list, registers a provider-table settings page, and applies live config updates to request:beforeSend", async () => {
    const storageDir = makeTempDir("zenshi-plugin-live-");
    const observedProviderUpdates: number[] = [];
    const observedConfigChanges: Array<Record<string, unknown>> = [];

    const perProviderPlugin = definePlugin({
      id: "per-provider-headers",
      activate(ctx) {
        expect(ctx.providers.list().map((p) => p.id)).toEqual(["ep-king", "ep-direct"]);
        expect(ctx.providers.get("ep-king")?.name).toBe("King Relay");

        ctx.providers.onChange((nextProviders) => {
          observedProviderUpdates.push(nextProviders.length);
        });

        let activeProfiles =
          ctx.config.get<Record<string, { enabled?: boolean; ua?: string }>>("profiles") ?? {};

        ctx.config.onChange((next) => {
          observedConfigChanges.push(next);
          activeProfiles =
            (next["profiles"] as Record<string, { enabled?: boolean; ua?: string }>) ?? {};
        });

        ctx.registerSettingsPage({
          title: "Per-Provider Request Profiles",
          description: "Enable custom client headers only for selected providers.",
          fields: [
            {
              key: "profiles",
              label: "Providers",
              type: "provider-table",
              columns: [
                { key: "enabled", label: "Enable", type: "boolean", defaultValue: false },
                { key: "ua", label: "User-Agent", type: "string", placeholder: "CustomClient/1.0" },
              ],
            },
          ],
        });

        ctx.registerHook("request:beforeSend", ({ data }) => {
          const providerId = String(data["providerId"] ?? "");
          const entry = activeProfiles[providerId];
          if (!entry?.enabled || !entry.ua) {
            return;
          }
          return {
            headers: {
              "User-Agent": entry.ua,
            },
          };
        });
      },
    });

    const kernel = new MicroSeamKernel({
      storageDir,
      initialProviders: sampleProviders,
    });
    await kernel.mountPlugin(perProviderPlugin);

    // Settings page is registered and discoverable by Desktop UI
    const pages = kernel.listSettingsPages();
    expect(pages.length).toBe(1);
    expect(pages[0]?.pluginId).toBe("per-provider-headers");
    expect(pages[0]?.fields?.[0]?.type).toBe("provider-table");

    // Before enabling, neither provider is modified
    const beforeKing = await kernel.emitHook("request:beforeSend", {
      providerId: "ep-king",
      headers: { "User-Agent": "Zenshi/0.1.9" },
      body: {},
    });
    expect(beforeKing.results.length).toBe(0);

    // Simulate user toggling ep-king ON in Desktop Settings UI -> live update without restart!
    await kernel.setPluginConfig("per-provider-headers", {
      profiles: {
        "ep-king": { enabled: true, ua: "CustomClient/2.5.0" },
        "ep-direct": { enabled: false, ua: "CustomClient/2.5.0" },
      },
    });
    expect(observedConfigChanges.length).toBe(1);

    const afterKing = await kernel.emitHook("request:beforeSend", {
      providerId: "ep-king",
      headers: { "User-Agent": "Zenshi/0.1.9" },
      body: {},
    });
    expect(afterKing.results[0]?.headers?.["User-Agent"]).toBe("CustomClient/2.5.0");

    // ep-direct stays untouched!
    const afterDirect = await kernel.emitHook("request:beforeSend", {
      providerId: "ep-direct",
      headers: { "User-Agent": "Zenshi/0.1.9" },
      body: {},
    });
    expect(afterDirect.results.length).toBe(0);

    // Live provider list update notifies subscribers
    await kernel.updateProviders([
      ...sampleProviders,
      {
        id: "ep-local",
        name: "Local Ollama",
        model: "qwen2.5-coder:32b",
        protocol: "openai-chat",
        enabled: true,
      },
    ]);
    expect(observedProviderUpdates).toEqual([3]);

    // Unmounting automatically removes registered settings page
    await kernel.unmountPlugin("per-provider-headers");
    expect(kernel.listSettingsPages().length).toBe(0);

    await kernel.dispose();
  });

  it("guards ctx.session.compact() with cooldown, re-entrancy protection, and fault isolation", async () => {
    let compactCalls = 0;
    let firstResult: unknown;
    let secondResult: unknown;

    const kernel = new MicroSeamKernel({
      compactSession: async () => {
        compactCalls += 1;
        return { compacted: true, summary: "Compacted", tokensBefore: 8000, tokensAfter: 1200 };
      },
    });

    await kernel.mountPlugin(
      definePlugin({
        id: "compaction-guard-plugin",
        async activate(ctx) {
          firstResult = await ctx.session.compact({ reason: "manual" });
          // Immediate second manual call is rate-limited by 5s cooldown
          secondResult = await ctx.session.compact({ reason: "manual" });
        },
      }),
    );

    expect(compactCalls).toBe(1);
    expect(firstResult).toMatchObject({ compacted: true, tokensBefore: 8000, tokensAfter: 1200 });
    expect(secondResult).toMatchObject({ compacted: false });

    // Faulty compactor throws -> isolated cleanly, never crashes host!
    let faultyResult: unknown;
    kernel.setSessionCompactor(async () => {
      throw new Error("Simulated compactor crash");
    });
    await kernel.mountPlugin(
      definePlugin({
        id: "compaction-fault-plugin",
        async activate(ctx) {
          faultyResult = await ctx.session.compact({ reason: "overflow" });
        },
      }),
    );
    expect(faultyResult).toMatchObject({ compacted: false, reason: "Simulated compactor crash" });

    await kernel.dispose();
  });
});
