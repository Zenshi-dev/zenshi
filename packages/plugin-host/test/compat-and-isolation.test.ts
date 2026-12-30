import { describe, expect, it } from "vitest";
import { definePlugin, type ZenshiPluginManifest } from "@zenshi/plugin-sdk";
import {
  MicroSeamKernel,
  PluginQuarantinedError,
  checkApiVersionCompat,
  evaluatePluginCompatibility,
  satisfiesSemVerRange,
  type DeprecationNotice,
} from "@zenshi/plugin-host";

describe("Compatibility layer, capability negotiation, fault isolation, quarantine & rollback", () => {
  it("evaluates SemVer ranges, apiVersion matrix, version exemptions, and compat/v1 adapter", async () => {
    expect(satisfiesSemVerRange("0.2.5", ">=0.2.0 <2.0.0")).toBe(true);
    expect(satisfiesSemVerRange("2.0.0", ">=0.2.0 <2.0.0")).toBe(false);
    expect(satisfiesSemVerRange("1.4.2", "^1.2.0")).toBe(true);
    expect(satisfiesSemVerRange("2.0.0", "^1.2.0")).toBe(false);
    expect(satisfiesSemVerRange("0.2.9", "~0.2.1")).toBe(true);
    expect(satisfiesSemVerRange("0.3.0", "~0.2.1")).toBe(false);
    expect(satisfiesSemVerRange("1.5.0", "1.0.0 - 2.0.0")).toBe(true);
    expect(satisfiesSemVerRange("3.0.0", "^1.0.0 || ^3.0.0")).toBe(true);

    // Plugin requiring newer minor than host 1.0 is rejected cleanly.
    const tooNew = checkApiVersionCompat("1.5", { hostApiVersion: "1.0" });
    expect(tooNew.compatible).toBe(false);
    expect(tooNew.diagnostic).toContain("newer than host apiVersion 1.0");

    // Future host 2.0 supporting ["1.0", "2.0"] mounts v1.0 plugin via compat/v1 adapter + deprecation notice!
    const notices: DeprecationNotice[] = [];
    const futureKernel = new MicroSeamKernel({
      hostVersion: "2.0.0",
      hostApiVersion: "2.0",
      supportedApiVersions: ["1.0", "2.0"],
      onDeprecation: (n) => notices.push(n),
    });

    const legacyManifest: ZenshiPluginManifest = {
      schemaVersion: 1,
      id: "koko.legacy-v1",
      name: "Legacy V1 Plugin",
      version: "1.0.0",
      apiVersion: "1.0",
      engines: { zenshi: ">=0.1.0 <3.0.0" },
      kind: "code",
      entry: "./index.js",
    };

    let hookFired = false;
    const mounted = await futureKernel.mountPlugin(
      definePlugin((ctx) => {
        // Legacy v1 event alias translated to canonical "tool:before" by compat/v1 adapter.
        ctx.registerHook("beforeToolCall", () => {
          hookFired = true;
          return { patch: { legacyTranslated: true } };
        });
      }),
      { manifest: legacyManifest },
    );

    expect(mounted.adapter).toBe("compat/v1");
    const hookReport = await futureKernel.emitHook("tool:before", { tool: "read" });
    expect(hookFired).toBe(true);
    expect(hookReport.results[0]?.patch?.["legacyTranslated"]).toBe(true);
    expect(notices.some((n) => n.code === "PLUGIN_API_V1_COMPAT_SHIM")).toBe(true);
    expect(notices.some((n) => n.code === "DEPRECATED_HOOK_EVENT_ALIAS")).toBe(true);

    // Exact-pair version exemption allows specific plugin@version on specific hostVersion only.
    const outdatedManifest: ZenshiPluginManifest = {
      ...legacyManifest,
      id: "koko.pinned-old",
      version: "0.9.0",
      engines: { zenshi: ">=0.1.0 <1.0.0" },
    };

    const withoutExemption = evaluatePluginCompatibility(outdatedManifest, {
      hostVersion: "2.0.0",
      hostApiVersion: "2.0",
      supportedApiVersions: ["1.0", "2.0"],
      capabilities: ["tools.register"],
    });
    expect(withoutExemption.ok).toBe(false);

    const withExemption = evaluatePluginCompatibility(outdatedManifest, {
      hostVersion: "2.0.0",
      hostApiVersion: "2.0",
      supportedApiVersions: ["1.0", "2.0"],
      capabilities: ["tools.register"],
      versionExemptions: {
        "koko.pinned-old@0.9.0": {
          allowedZenshiVersions: ["2.0.0"],
          acceptedRiskAt: "2026-12-24T00:00:00Z",
        },
      },
    });
    expect(withExemption.ok).toBe(true);
    expect(withExemption.exempted).toBe(true);

    // Regression: manifest-less definePlugin({ apiVersion }) ALSO runs compatibility check & forwards deprecations!
    const v1Host = new MicroSeamKernel({ hostVersion: "0.2.0", hostApiVersion: "1.0" });
    await expect(
      v1Host.mountPlugin(
        definePlugin({
          id: "koko.too-new-no-manifest",
          apiVersion: "1.5",
          activate() {},
        }),
      ),
    ).rejects.toThrow(/newer than host apiVersion 1\.0/);
    await v1Host.dispose();

    const noManifestNotices: DeprecationNotice[] = [];
    const futureKernel2 = new MicroSeamKernel({
      hostVersion: "2.0.0",
      hostApiVersion: "2.0",
      supportedApiVersions: ["1.0", "2.0"],
      onDeprecation: (n) => noManifestNotices.push(n),
    });
    const noManifestMounted = await futureKernel2.mountPlugin(
      definePlugin({
        id: "koko.v1-no-manifest",
        apiVersion: "1.0",
        activate(ctx) {
          ctx.registerHook("beforeToolCall", () => ({}));
        },
      }),
    );
    expect(noManifestMounted.adapter).toBe("compat/v1");
    expect(noManifestNotices.some((n) => n.code === "PLUGIN_API_V1_COMPAT_SHIM")).toBe(true);
    expect(noManifestNotices.some((n) => n.code === "DEPRECATED_HOOK_EVENT_ALIAS")).toBe(true);
    await futureKernel2.dispose();

    await futureKernel.dispose();
  });

  it("rejects missing required capability cleanly and gracefully degrades missing optional capability", async () => {
    const cliKernel = new MicroSeamKernel({
      hostVersion: "0.2.0",
      capabilities: ["tools.register", "commands.register"], // Notice: NO "ui.auxPane" and NO "sandbox.worktree"
    });

    // Missing required capability rejects cleanly.
    const needsWorktree: ZenshiPluginManifest = {
      schemaVersion: 1,
      id: "koko.requires-worktree",
      name: "Worktree Only",
      version: "1.0.0",
      apiVersion: "1.0",
      engines: { zenshi: ">=0.2.0 <2.0.0" },
      kind: "code",
      entry: "./index.js",
      capabilities: { required: ["sandbox.worktree"] },
    };

    await expect(
      cliKernel.mountPlugin(definePlugin(() => {}), { manifest: needsWorktree }),
    ).rejects.toThrow(/Missing required capability "sandbox\.worktree"/);
    expect(cliKernel.hasPlugin("koko.requires-worktree")).toBe(false);

    // Missing optional capability activates cleanly and degrades gracefully.
    const optionalUiManifest: ZenshiPluginManifest = {
      schemaVersion: 1,
      id: "koko.hybrid-surface",
      name: "Hybrid Surface Plugin",
      version: "1.0.0",
      apiVersion: "1.0",
      engines: { zenshi: ">=0.2.0 <2.0.0" },
      kind: "code",
      entry: "./index.js",
      capabilities: {
        required: ["tools.register"],
        optional: ["ui.auxPane"],
      },
    };

    let detectedAuxPane = true;
    const info = await cliKernel.mountPlugin(
      definePlugin((ctx) => {
        detectedAuxPane = ctx.capabilities.has("ui.auxPane");
        ctx.registerTool({
          name: "surface_info",
          description: "Report surface mode",
          inputSchema: { type: "object" },
          execute: () => ({ content: detectedAuxPane ? "desktop" : "cli-fallback" }),
        });
      }),
      { manifest: optionalUiManifest },
    );

    expect(detectedAuxPane).toBe(false);
    expect(info.compatibility?.capabilities.missingOptional).toEqual(["ui.auxPane"]);
    const toolRes = await cliKernel.invokeTool("surface_info");
    expect(toolRes.content).toBe("cli-fallback");

    await cliKernel.dispose();
  });

  it("isolates plugin crashes & timeouts, auto-quarantines repeat offenders, and rolls back to last-known-good version", async () => {
    const kernel = new MicroSeamKernel({
      defaultTimeoutMs: 80,
      maxConsecutiveFailures: 3,
    });

    const cleanupLog: string[] = [];

    // 1. Mount healthy sibling plugin B.
    await kernel.mountPlugin(
      definePlugin({
        id: "koko.healthy-sibling",
        activate(ctx) {
          ctx.registerHook("turn:before", () => ({ patch: { siblingOk: true } }));
          ctx.registerTool({
            name: "sibling_tool",
            description: "Always healthy",
            inputSchema: { type: "object" },
            execute: () => ({ content: "sibling-alive" }),
          });
        },
      }),
    );

    // 2. Mount known-good v1.0.0 of plugin A.
    const pluginAv1 = definePlugin({
      id: "koko.flaky-plugin",
      activate(ctx) {
        ctx.registerTool({
          name: "flaky_op",
          description: "Healthy v1 implementation",
          inputSchema: { type: "object" },
          execute: () => ({ content: "good-v1.0.0" }),
        });
      },
    });

    await kernel.mountPlugin(pluginAv1, { version: "1.0.0" });
    expect((await kernel.invokeTool("flaky_op")).content).toBe("good-v1.0.0");

    // 3. Upgrade plugin A to broken v2.0.0 (do not overwrite last-known-good yet).
    const pluginAv2Broken = definePlugin({
      id: "koko.flaky-plugin",
      activate(ctx) {
        ctx.onDispose(() => {
          cleanupLog.push("v2-quarantine-disposed");
        });
        ctx.registerTool({
          name: "flaky_op",
          description: "Broken v2 implementation",
          inputSchema: { type: "object" },
          execute: async () => {
            throw new Error("unhandled null pointer in v2");
          },
        });
        ctx.registerTool({
          name: "hang_op",
          description: "Hangs past timeout",
          inputSchema: { type: "object" },
          execute: async () => {
            await new Promise((resolve) => setTimeout(resolve, 500));
            return { content: "too-late" };
          },
        });
        ctx.registerHook("turn:before", () => {
          throw new Error("broken hook crash");
        });
      },
    });

    await kernel.hotSwapPlugin("koko.flaky-plugin", pluginAv2Broken, {
      version: "2.0.0",
      recordKnownGood: false,
    });

    // Fault #1: broken hook does NOT crash host or sibling plugin B!
    const hookReport = await kernel.emitHook("turn:before");
    expect(hookReport.faults).toHaveLength(1);
    expect(hookReport.faults[0]?.pluginId).toBe("koko.flaky-plugin");
    expect(hookReport.results[0]?.patch?.["siblingOk"]).toBe(true);

    // Fault #2: hanging tool hits deterministic timeout without hanging host!
    const timeoutRes = await kernel.invokeTool("hang_op");
    expect(timeoutRes.isError).toBe(true);
    expect(timeoutRes.metadata?.["timedOut"]).toBe(true);

    // Sibling still works normally.
    expect((await kernel.invokeTool("sibling_tool")).content).toBe("sibling-alive");
    expect(kernel.getPluginHealth("koko.flaky-plugin").state).toBe("degraded");

    // Fault #3: reaches maxConsecutiveFailures (3) -> auto-quarantine + automatic LIFO unmount!
    const crashRes = await kernel.invokeTool("flaky_op");
    expect(crashRes.isError).toBe(true);
    expect(kernel.getPluginHealth("koko.flaky-plugin").state).toBe("quarantined");
    expect(kernel.hasPlugin("koko.flaky-plugin")).toBe(false);
    expect(cleanupLog).toEqual(["v2-quarantine-disposed"]);

    // Attempting to remount broken plugin while quarantined is blocked!
    await expect(
      kernel.mountPlugin(pluginAv2Broken, { pluginId: "koko.flaky-plugin" }),
    ).rejects.toThrow(PluginQuarantinedError);

    // 4. Roll back to last-known-good v1.0.0!
    const rollback = await kernel.rollbackPlugin("koko.flaky-plugin");
    expect(rollback.ok).toBe(true);
    expect(rollback.restoredVersion).toBe("1.0.0");
    expect(kernel.getPluginHealth("koko.flaky-plugin").state).toBe("healthy");
    expect(kernel.hasPlugin("koko.flaky-plugin")).toBe(true);
    expect((await kernel.invokeTool("flaky_op")).content).toBe("good-v1.0.0");

    // 5. Verify fail-closed security hook cancels operation on crash.
    await kernel.mountPlugin(
      definePlugin({
        id: "koko.security-gate",
        activate(ctx) {
          ctx.registerHook("tool:before", () => {
            throw new Error("policy engine unavailable");
          });
        },
      }),
      { failurePolicy: "fail-closed" },
    );

    const securityReport = await kernel.emitHook("tool:before", { tool: "bash" });
    expect(securityReport.cancelled).toBe(true);
    expect(securityReport.cancelReason).toContain("Fail-closed");

    await kernel.dispose();
  });
});
