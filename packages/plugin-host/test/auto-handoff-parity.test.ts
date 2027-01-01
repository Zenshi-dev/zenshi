import { describe, expect, it } from "vitest";
import { definePlugin } from "@zenshi/plugin-sdk";
import { MicroSeamKernel } from "../src/kernel.js";

describe("Full Plugin SDK parity (session facade, lifecycle hooks, RPC, composer panels)", () => {
  it("exposes session.getInfo, getMessages, create, listSubagents, and steer with host guards", async () => {
    const kernel = new MicroSeamKernel({ sessionCreateCooldownMs: 25 });
    const steeredCalls: Array<{ text: string; interrupt?: boolean }> = [];
    const createdSessions: Array<Record<string, unknown>> = [];

    kernel.setSessionInfoProvider(async () => ({
      id: "sess-1",
      cwd: "/workspace",
      groupId: "group/default",
      providerId: "ep-main",
      model: "model-alpha",
      reasoningEffort: "medium",
      status: "running",
      callCount: 4,
      callsByProvider: { "ep-main": 3, "ep-backup": 1 },
      turnCount: 2,
      queuedCount: 1,
      isSubagent: false,
    }));

    kernel.setSessionMessagesProvider(async (opts) => {
      const all = [
        { id: "m1", role: "user", text: "first", timestamp: 100 },
        { id: "m2", role: "assistant", text: "second", model: "model-alpha", timestamp: 200 },
        { id: "m3", role: "user", text: "third", timestamp: 300 },
      ];
      return opts?.limit ? all.slice(-opts.limit) : all;
    });

    kernel.setSubagentsProvider(async () => [
      {
        id: "sub-1",
        runId: "sub-1",
        name: "@worker-1",
        status: "running",
        parentSessionId: "sess-1",
        model: "model-alpha",
      },
    ]);

    kernel.setSessionSteerer(async (text, opts) => {
      steeredCalls.push({ text, ...(opts?.interrupt !== undefined ? { interrupt: opts.interrupt } : {}) });
      return { queued: true };
    });

    kernel.setSessionCreator(async (opts) => {
      createdSessions.push({ ...opts });
      return { ok: true, sessionId: `sess-handoff-${createdSessions.length}` };
    });

    let capturedInfo: unknown;
    let capturedMsgs: unknown;
    let capturedSubs: unknown;
    let firstCreate: unknown;
    let rateLimitedCreate: unknown;
    let secondCreateAfterCooldown: unknown;
    let steerResult: unknown;

    const plugin = definePlugin({
      id: "community.auto-handoff",
      async activate(ctx) {
        capturedInfo = await ctx.session.getInfo?.();
        capturedMsgs = await ctx.session.getMessages?.({ limit: 2 });
        expect(await ctx.session.getInfo?.("unknown")).toBeUndefined();
        expect(await ctx.session.getMessages?.({ sessionId: "unknown" })).toEqual([]);
        expect(await ctx.session.getMessages?.({ sessionId: "sess-1", limit: 1 })).toHaveLength(1);
        capturedSubs = await ctx.session.listSubagents?.();
        steerResult = await ctx.session.steer?.("Wrap up and prepare handoff", { interrupt: true });
        firstCreate = await ctx.session.create?.({
          cwd: "/workspace",
          initialPrompt: "Continue from handoff summary",
          start: true,
        });
        rateLimitedCreate = await ctx.session.create?.({
          cwd: "/workspace",
          initialPrompt: "Immediate duplicate",
        });
        await new Promise((r) => setTimeout(r, 35));
        secondCreateAfterCooldown = await ctx.session.create?.({
          cwd: "/workspace",
          initialPrompt: "After cooldown",
        });
      },
    });

    await kernel.mountPlugin(plugin, { pluginId: "community.auto-handoff" });

    expect(capturedInfo).toMatchObject({
      id: "sess-1",
      callCount: 4,
      callsByProvider: { "ep-main": 3, "ep-backup": 1 },
      status: "running",
      isSubagent: false,
    });
    expect(capturedMsgs).toEqual([
      { id: "m2", role: "assistant", text: "second", model: "model-alpha", timestamp: 200 },
      { id: "m3", role: "user", text: "third", timestamp: 300 },
    ]);
    expect(capturedSubs).toEqual([
      {
        id: "sub-1",
        runId: "sub-1",
        name: "@worker-1",
        status: "running",
        parentSessionId: "sess-1",
        model: "model-alpha",
      },
    ]);
    expect(steerResult).toEqual({ queued: true });
    expect(steeredCalls).toEqual([{ text: "Wrap up and prepare handoff", interrupt: true }]);
    expect(firstCreate).toEqual({ ok: true, sessionId: "sess-handoff-1" });
    expect(rateLimitedCreate).toMatchObject({ ok: false });
    expect(secondCreateAfterCooldown).toEqual({ ok: true, sessionId: "sess-handoff-2" });

    await kernel.dispose();
  });

  it("supports ctx.rpc.handle, openPanel composer actions, and step:before / tool:before / subagent hooks", async () => {
    const kernel = new MicroSeamKernel();
    const lifecycleEvents: string[] = [];

    const plugin = definePlugin({
      id: "community.handoff-panel",
      activate(ctx) {
        ctx.rpc?.handle("getStatus", (payload) => ({
          enabled: true,
          echo: payload,
        }));
        ctx.rpc?.handle("explode", () => {
          throw new Error("boom");
        });

        ctx.ui?.registerComposerAction({
          id: "handoff-status",
          label: "Handoff Status",
          tooltip: "Open handoff status panel",
          panelHtml: "<div>Handoff Panel</div>",
          onTrigger() {
            return {
              action: "openPanel",
              title: "Auto Handoff",
              html: "<div>Live Status</div>",
              notice: "Opened panel",
            };
          },
        });

        ctx.registerHook("step:before", (payload) => {
          lifecycleEvents.push(`step:${String(payload.data["callCount"])}`);
          if (Number(payload.data["callCount"]) >= 10) {
            return { cancel: true, reason: "Call cap reached" };
          }
          return { injectPrompt: "Prepare handoff summary." };
        });

        ctx.registerHook("tool:before", (payload) => {
          if (payload.data["toolName"] === "danger_tool") {
            return { cancel: true, reason: "Denied by handoff plugin" };
          }
          return undefined;
        });

        ctx.registerHook("subagent:start", (payload) => {
          lifecycleEvents.push(`sub-start:${String(payload.data["name"])}`);
        });

        ctx.registerHook("subagent:end", (payload) => {
          lifecycleEvents.push(
            `sub-end:${String(payload.data["name"])}:${String(payload.data["stopReason"])}`,
          );
        });
      },
    });

    await kernel.mountPlugin(plugin, { pluginId: "community.handoff-panel" });

    // RPC calls: success, isolated error, unknown method
    const rpcOk = await kernel.callPluginRpc("community.handoff-panel", "getStatus", { n: 7 });
    expect(rpcOk).toEqual({ ok: true, result: { enabled: true, echo: { n: 7 } } });

    const rpcErr = await kernel.callPluginRpc("community.handoff-panel", "explode");
    expect(rpcErr.ok).toBe(false);
    expect(rpcErr.error).toContain("boom");

    const rpcMissing = await kernel.callPluginRpc("community.handoff-panel", "missing");
    expect(rpcMissing.ok).toBe(false);

    // Composer action openPanel & panelHtml metadata
    const actions = kernel.listComposerActions();
    expect(actions[0]?.panelHtml).toBe("<div>Handoff Panel</div>");
    const directive = await kernel.invokeComposerAction(
      "community.handoff-panel:handoff-status",
      { text: "", selectionStart: 0, selectionEnd: 0, selectedText: "" },
    );
    expect(directive).toEqual({
      action: "openPanel",
      title: "Auto Handoff",
      html: "<div>Live Status</div>",
      notice: "Opened panel",
    });

    // step:before inject & cancel
    const stepInject = await kernel.emitHook("step:before", { callCount: 3 });
    expect(stepInject.cancelled).toBe(false);
    expect(stepInject.results[0]?.injectPrompt).toBe("Prepare handoff summary.");

    const stepCancel = await kernel.emitHook("step:before", { callCount: 10 });
    expect(stepCancel.cancelled).toBe(true);
    expect(stepCancel.cancelReason).toBe("Call cap reached");

    // tool:before alias guard
    const toolGuard = await kernel.emitHook("beforeToolCall", { toolName: "danger_tool" });
    expect(toolGuard.cancelled).toBe(true);
    expect(toolGuard.cancelReason).toBe("Denied by handoff plugin");

    // subagent lifecycle hooks
    await kernel.emitHook("subagent:start", { id: "s1", runId: "s1", name: "@w1", parentSessionId: "p1" });
    await kernel.emitHook("subagent:end", {
      id: "s1",
      runId: "s1",
      name: "@w1",
      parentSessionId: "p1",
      stopReason: "completed",
    });
    expect(lifecycleEvents).toEqual(["step:3", "step:10", "sub-start:@w1", "sub-end:@w1:completed"]);

    // RPC handlers clean up automatically on unmount
    await kernel.unmountPlugin("community.handoff-panel");
    const afterUnmount = await kernel.callPluginRpc("community.handoff-panel", "getStatus");
    expect(afterUnmount.ok).toBe(false);

    await kernel.dispose();
  });
});
