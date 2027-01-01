import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { StreamEvent } from "@zenshi/ai";
import type { CoreTool, StreamGeneratorFn } from "@zenshi/core";
import { startRpcServer } from "../src/rpc-server.js";
import {
  createAgentSession,
  resolveBundleEntryCandidates,
  resolveSidecarPackageCandidates,
} from "../src/sdk.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Issue #54 session.promoteQueued RPC & attachment-only steer/followUp", () => {
  it("cancels queued follow-up, interrupts in-flight turn on promoteQueued, and prompts immediately when idle", async () => {
    const cwd = makeTempDir("zenshi-promote-");
    let streamCount = 0;
    let firstAborted = false;
    let firstStartedResolve!: () => void;
    const firstStarted = new Promise<void>((r) => {
      firstStartedResolve = r;
    });

    const streamFn: StreamGeneratorFn = async function* (req, opts): AsyncIterable<StreamEvent> {
      streamCount += 1;
      const lastUser = req.messages.filter((m) => m.role === "user").at(-1);
      const textPart = lastUser?.content.find((p) => p.type === "text");
      const userText = textPart && textPart.type === "text" ? textPart.text : "";

      if (streamCount === 1) {
        yield { type: "text_delta", text: "Starting slow work..." };
        firstStartedResolve();
        await new Promise<void>((resolve) => {
          if (opts?.signal?.aborted) {
            firstAborted = true;
            resolve();
            return;
          }
          opts?.signal?.addEventListener(
            "abort",
            () => {
              firstAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return;
      }

      yield { type: "text_delta", text: `Answered: ${userText}` };
      yield { type: "done", stopReason: "end_turn" };
    };

    const input = new PassThrough();
    const output = new PassThrough();
    const frames: Array<Record<string, unknown>> = [];
    let buf = "";
    output.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) frames.push(JSON.parse(line) as Record<string, unknown>);
        nl = buf.indexOf("\n");
      }
    });

    const server = startRpcServer({
      input,
      output,
      defaultSessionOptions: {
        cwd,
        streamFn,
        enableSearchTools: false,
        enableWebTools: false,
        enableMcpTools: false,
        enableKnowledgeTools: false,
        enableLocalPlugins: false,
        enableOrchestrationTools: false,
      },
    });

    const callRpc = async (id: number, method: string, params: Record<string, unknown> = {}) => {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const hit = frames.find((f) => f["id"] === id);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`RPC timeout for ${method} (id=${id})`);
    };

    const created = await callRpc(1, "session.create", { cwd });
    const sessionId = (created["result"] as { sessionId: string }).sessionId;

    // Start slow prompt (do not await its RPC response yet)
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session.prompt", params: { sessionId, prompt: "slow initial task" } })}\n`,
    );
    await firstStarted;

    // Queue a follow-up item and attachment-only followUp
    const followRes = await callRpc(3, "session.followUp", {
      sessionId,
      text: "Urgent promoted task",
    });
    expect((followRes["result"] as { ok: boolean }).ok).toBe(true);

    const attachSteerRes = await callRpc(4, "session.followUp", {
      sessionId,
      instruction: "",
      attachments: [{ name: "notes.txt", text: "Attachment body" }],
    });
    expect((attachSteerRes["result"] as { ok: boolean }).ok).toBe(true);

    // Promote the queued item via session.promoteQueued -> cancels follow-up & interrupts active stream!
    const promoted = await callRpc(5, "session.promoteQueued", {
      sessionId,
      text: "Urgent promoted task",
      interrupt: true,
    });
    expect(promoted["result"]).toEqual({
      ok: true,
      sessionId,
      mode: "steered",
    });

    // Wait for initial prompt RPC (id=2) to finish cleanly with steered + remaining follow-up
    const deadline = Date.now() + 5000;
    while (!frames.some((f) => f["id"] === 2) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(firstAborted).toBe(true);
    const promptFrame = frames.find((f) => f["id"] === 2);
    expect(promptFrame?.["error"]).toBeUndefined();

    // Now session is idle: promoteQueued should immediately start a prompt with mode="prompted"
    const idlePromote = await callRpc(6, "session.promoteQueued", {
      sessionId,
      text: "Run right away while idle",
    });
    expect(idlePromote["result"]).toEqual({
      ok: true,
      sessionId,
      mode: "prompted",
    });

    // Wait for the idle-prompted turn to emit agent_end
    const idleDeadline = Date.now() + 5000;
    while (
      !frames.some(
        (f) =>
          f["method"] === "session.event" &&
          ((f["params"] as { event?: { type?: string; summary?: { finalText?: string } } })?.event
            ?.type === "agent_end") &&
          ((f["params"] as { event?: { summary?: { finalText?: string } } })?.event?.summary?.finalText?.includes(
            "Run right away while idle",
          )),
      ) &&
      Date.now() < idleDeadline
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }

    input.end();
    await server.closed;
  });
});

describe("Full Plugin SDK end-to-end integration in @zenshi/cli", () => {
  it("preserves registered action metadata, draft revisions and session identity over JSON-RPC", async () => {
    const cwd = makeTempDir("zenshi-composer-rpc-");
    const homeDir = makeTempDir("zenshi-composer-home-");
    const pluginDir = path.join(cwd, ".zenshi", "plugins", "composer-probe");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "zenshi-plugin.json"), JSON.stringify({
      schemaVersion: 1, id: "test.composer", name: "Composer probe", version: "1.0.0",
      apiVersion: "1.0", engines: { zenshi: "*" }, kind: "code", entry: "./index.mjs",
    }));
    fs.writeFileSync(path.join(pluginDir, "index.mjs"), `
      export default {
        id: "test.composer",
        activate(ctx) {
          const changes = [], calls = [];
          ctx.ui.draft.watch(snapshot => changes.push(snapshot));
          ctx.ui.registerComposerAction({
            id: "run", label: "Run", defaultPinned: true,
            settingsActionId: "prefs", hideMenuWhenPinned: true,
            onTrigger(draft) {
              const current = ctx.ui.draft.get();
              calls.push({ draft, sameSnapshot: current === draft, watched: changes.length });
              return { action: "noop" };
            },
          });
          ctx.ui.registerComposerAction({
            id: "prefs", label: "Options", hideMenuWhenPinned: false,
            onTrigger: draft => ({ action: "openPanel", title: "Options", html: "<p>Preferences</p>" }),
          });
          ctx.ui.registerSlot({ id: "status", label: "Run", kind: "button", slot: "statusbar.right", actionId: "run" });
          ctx.rpc.handle("inspect", async (otherId) => {
            const info = await ctx.session.getInfo();
            return {
              current: ctx.ui.draft.get(), changes, calls, id: info.id,
              matched: (await ctx.session.getInfo(info.id))?.id,
              missing: (await ctx.session.getInfo("no-such-session")) === undefined,
              other: (await ctx.session.getInfo(otherId)) === undefined,
              messages: (await ctx.session.getMessages({ sessionId: info.id, limit: 1 })).map(m => m.text),
              otherMessages: await ctx.session.getMessages({ sessionId: otherId }),
            };
          });
        },
      };
    `);
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const server = startRpcServer({
      input,
      output,
      defaultSessionOptions: {
        cwd, homeDir, model: "mock-primary", enableLocalPlugins: true,
        enableSearchTools: false, enableWebTools: false, enableMcpTools: false,
        enableKnowledgeTools: false, enableOrchestrationTools: false,
        streamFn: async function* () {
          yield { type: "text_delta", text: "Known message" };
          yield { type: "done", stopReason: "end_turn" };
        },
      },
    });
    let nextId = 0;
    const call = <T = unknown>(method: string, params: Record<string, unknown> = {}) => {
      const id = ++nextId;
      return new Promise<T>((resolve, reject) => {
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
    };
    try {
      const { sessionId } = await call<{ sessionId: string }>("session.create");
      const { sessionId: otherId } = await call<{ sessionId: string }>("session.create");
      expect(sessionId).not.toBe(otherId);
      const inspect = (id: string) => call("plugin.rpcCall", {
        sessionId: id, pluginId: "test.composer", method: "inspect",
        payload: id === sessionId ? otherId : sessionId,
      });
      const actionId = "test.composer:run";
      const invoke = (id: string, draft: Record<string, unknown>) =>
        call("plugins.invokeComposerAction", { sessionId: id, actionId, draft });
      expect(await call("plugins.listComposerActions", { sessionId })).toMatchObject({
        actions: [
          { id: actionId, defaultPinned: true, settingsActionId: "prefs", hideMenuWhenPinned: true },
          { id: "test.composer:prefs", label: "Options", hideMenuWhenPinned: false },
        ],
        slots: [{ pluginId: "test.composer", actionId: "run", slot: "statusbar.right" }],
      });
      expect(await inspect(sessionId)).toMatchObject({
        ok: true, result: { current: { synced: false, text: "", version: 0 }, changes: [], calls: [] },
      });
      const first = { text: "ABC", selectionStart: 1, selectionEnd: 2, version: 7 };
      const second = { ...first, text: "ABCD", version: 8 };
      expect(await invoke(sessionId, { ...first, selectedText: "wrong" })).toEqual({ action: "noop" });
      expect(await invoke(sessionId, second)).toEqual({ action: "noop" });
      await call("session.prompt", { sessionId, prompt: "Hello" });
      const a = { ...first, sessionId, selectedText: "B", synced: true };
      const b = { ...second, sessionId, selectedText: "B", synced: true };
      expect(await inspect(sessionId)).toMatchObject({
        ok: true,
        result: {
          id: sessionId, matched: sessionId, missing: true, other: true,
          messages: ["Known message"], otherMessages: [], current: b, changes: [a, b],
          calls: [
            { draft: a, sameSnapshot: true, watched: 1 },
            { draft: b, sameSnapshot: true, watched: 2 },
          ],
        },
      });
      expect(await invoke(sessionId, first)).toMatchObject({ action: "noop", notice: expect.any(String) });
      expect(await invoke(sessionId, { ...second, sessionId: otherId })).toMatchObject({ action: "noop", notice: expect.any(String) });
      expect(await invoke("no-such-session", second)).toMatchObject({ action: "noop", notice: expect.any(String) });
      expect(await inspect("no-such-session")).toMatchObject({ ok: false });
      expect(await call("plugins.listComposerActions", { sessionId: "no-such-session" })).toMatchObject({ actions: [] });
      expect(await inspect(otherId)).toMatchObject({ result: { current: { synced: false }, changes: [], calls: [] } });
      expect(await call("plugins.invokeComposerAction", {
        sessionId: otherId, actionId: "test.composer:prefs", draft: { text: "", version: 0 },
      })).toMatchObject({ action: "openPanel", title: "Options" });
      expect(await inspect(otherId)).toMatchObject({
        result: { current: { synced: true, text: "", version: 0, sessionId: otherId }, changes: [{ synced: true }] },
      });
      expect(await inspect(sessionId)).toMatchObject({ result: { current: b, changes: [a, b], calls: [{ draft: a }, { draft: b }] } });
    } finally {
      await server.stop();
      lines.close();
    }
  });
  it("wires step:before, tool:before guard, subagent hooks, session facade, plugin RPC, and openPanel composer actions", async () => {
    const cwd = makeTempDir("zenshi-plugin-e2e-");
    const homeDir = makeTempDir("zenshi-plugin-home-");
    const pluginDir = path.join(cwd, ".zenshi", "plugins", "e2e-handoff");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, "zenshi-plugin.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          id: "e2e.handoff",
          name: "E2E Handoff Test Plugin",
          version: "1.0.0",
          apiVersion: "1.0",
          engines: { zenshi: "*" },
          kind: "code",
          entry: "./index.mjs",
        },
        null,
        2,
      ),
      "utf8",
    );

    const pluginFile = path.join(pluginDir, "index.mjs");
    fs.writeFileSync(
      pluginFile,
      `
export default {
  id: "e2e.handoff",
  activate(ctx) {
    const log = [];
    ctx.registerHook("step:before", (payload) => {
      log.push({ type: "step:before", callCount: payload.data.callCount, providerId: payload.data.providerId });
      if (payload.data.step === 0) {
        return { injectPrompt: "E2E_STEP_INJECTION" };
      }
      return undefined;
    });
    ctx.registerHook("tool:before", (payload) => {
      if (payload.data.toolName === "blocked_tool") {
        return { cancel: true, reason: "Blocked by e2e.handoff tool:before guard" };
      }
      return undefined;
    });
    ctx.registerHook("subagent:start", (payload) => {
      log.push({ type: "subagent:start", name: payload.data.name });
    });
    ctx.registerHook("subagent:end", (payload) => {
      log.push({ type: "subagent:end", name: payload.data.name, stopReason: payload.data.stopReason });
    });
    ctx.ui?.registerComposerAction({
      id: "status-panel",
      label: "Status Panel",
      panelHtml: "<p>Static Panel</p>",
      onTrigger() {
        return { action: "openPanel", title: "Handoff", html: "<p>Dynamic Panel</p>" };
      },
    });
    ctx.rpc?.handle("inspect", async () => {
      const info = await ctx.session.getInfo?.();
      const messages = await ctx.session.getMessages?.({ limit: 10 });
      const subagents = await ctx.session.listSubagents?.();
      return { info, messages, subagents, log };
    });
    ctx.rpc?.handle("handoff", async (payload) => {
      return await ctx.session.create?.({
        initialPrompt: payload?.prompt || "Continue handoff",
        start: false,
      });
    });
  },
};
`,
      "utf8",
    );

    let blockedToolExecuted = false;
    const blockedTool: CoreTool = {
      schema: {
        name: "blocked_tool",
        description: "Must be denied by plugin tool:before",
        parameters: { type: "object", properties: {} },
      },
      concurrency: "sequential",
      async execute() {
        blockedToolExecuted = true;
        return { content: "should never run", isError: false };
      },
    };

    const observedPrompts: string[] = [];
    let callNum = 0;
    const streamFn: StreamGeneratorFn = async function* (req): AsyncIterable<StreamEvent> {
      callNum += 1;
      const isSubagent = req.metadata?.["isSubagent"] === "true";
      if (isSubagent) {
        yield { type: "text_delta", text: "Subagent report ready" };
        yield { type: "done", stopReason: "end_turn" };
        return;
      }

      const userTexts = req.messages
        .filter((m) => m.role === "user")
        .flatMap((m) => m.content.filter((p) => p.type === "text").map((p) => p.text));
      observedPrompts.push(userTexts.join(" | "));

      if (callNum === 1) {
        yield { type: "tool_call_start", id: "tc_block", name: "blocked_tool", index: 0 };
        yield {
          type: "tool_call_end",
          id: "tc_block",
          name: "blocked_tool",
          argumentsJson: "{}",
          arguments: {},
          index: 0,
        };
        yield { type: "tool_call_start", id: "tc_sub", name: "invoke_subagent", index: 1 };
        yield {
          type: "tool_call_end",
          id: "tc_sub",
          name: "invoke_subagent",
          argumentsJson: JSON.stringify({
            typeName: "explore",
            role: "Scout",
            prompt: "Inspect repo",
          }),
          arguments: { typeName: "explore", role: "Scout", prompt: "Inspect repo" },
          index: 1,
        };
        yield { type: "done", stopReason: "tool_use" };
        return;
      }

      const toolResults = req.messages
        .filter((m) => m.role === "tool")
        .flatMap((m) =>
          m.content
            .filter((p) => p.type === "tool_result")
            .map((p) => (typeof p.content === "string" ? p.content : "")),
        )
        .join("\n");
      yield { type: "text_delta", text: `Done! Saw: ${toolResults}` };
      yield { type: "done", stopReason: "end_turn" };
    };

    const createdViaCallback: Array<Record<string, unknown>> = [];
    const handle = await createAgentSession({
      cwd,
      homeDir,
      model: "mock-primary",
      streamFn,
      extraTools: [blockedTool],
      enableSearchTools: false,
      enableWebTools: false,
      enableMcpTools: false,
      enableKnowledgeTools: false,
      enableLocalPlugins: true,
      enableOrchestrationTools: true,
      onPluginSessionCreate: async (opts) => {
        createdViaCallback.push({ ...opts });
        return { ok: true, sessionId: "child-handoff-01" };
      },
    });
    handle.agent.activateTools(["invoke_subagent"]);

    const summary = await handle.prompt("Start check");
    expect(blockedToolExecuted).toBe(false);
    expect(summary.finalText).toContain("Blocked by e2e.handoff tool:before guard");
    expect(summary.finalText).toContain("Subagent report ready");
    expect(observedPrompts[0]).toContain("E2E_STEP_INJECTION");

    // Inspect via plugin RPC
    const inspectRes = await handle.callPluginRpc("e2e.handoff", "inspect");
    expect(inspectRes.ok).toBe(true);
    const data = inspectRes.result as {
      info: { callCount: number; callsByProvider: Record<string, number>; status: string };
      messages: Array<{ role: string; text: string }>;
      subagents: Array<{ name: string; status: string }>;
      log: Array<{ type: string; name?: string }>;
    };
    expect(data.info.callCount).toBeGreaterThanOrEqual(2);
    expect(data.info.callsByProvider["mock-primary"]).toBeGreaterThanOrEqual(2);
    expect(data.info.status).toBe("idle");
    expect(data.messages.length).toBeGreaterThanOrEqual(2);
    expect(data.subagents.some((s) => s.status === "completed")).toBe(true);
    expect(data.log.some((e) => e.type === "step:before")).toBe(true);
    expect(data.log.some((e) => e.type === "subagent:start")).toBe(true);
    expect(data.log.some((e) => e.type === "subagent:end")).toBe(true);

    // Trigger session.create via plugin RPC
    const handoffRes = await handle.callPluginRpc("e2e.handoff", "handoff", {
      prompt: "Continue next phase",
    });
    expect(handoffRes).toEqual({ ok: true, result: { ok: true, sessionId: "child-handoff-01" } });
    expect(createdViaCallback).toHaveLength(1);

    // Verify composer openPanel action
    const actions = handle.listPluginComposerActions();
    expect(actions.some((a) => a.id === "e2e.handoff:status-panel" && a.panelHtml === "<p>Static Panel</p>")).toBe(
      true,
    );
    const panelRes = await handle.invokePluginComposerAction("e2e.handoff:status-panel", {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
      selectedText: "",
    });
    expect(panelRes).toEqual({
      action: "openPanel",
      title: "Handoff",
      html: "<p>Dynamic Panel</p>",
    });

    await handle.close();
  });

  it("Issue #55: resolves packaged sidecar plugin-host, skills, and bundle paths from esbuild chunks/ dir", () => {
    const resourcesDir = path.resolve(os.tmpdir(), "zenshi-app", "resources");
    const chunksDir = path.join(resourcesDir, "sidecar", "cli", "dist", "chunks");

    const pluginHostFromChunks = resolveSidecarPackageCandidates("plugin-host", chunksDir, undefined);
    expect(pluginHostFromChunks).toContain(
      path.join(resourcesDir, "sidecar", "plugin-host", "dist", "index.js"),
    );

    const pluginHostFromResources = resolveSidecarPackageCandidates("plugin-host", os.tmpdir(), resourcesDir);
    expect(pluginHostFromResources).toContain(
      path.join(resourcesDir, "sidecar", "plugin-host", "dist", "index.js"),
    );

    const skillsFromChunks = resolveSidecarPackageCandidates("skills", chunksDir, undefined);
    expect(skillsFromChunks).toContain(
      path.join(resourcesDir, "sidecar", "skills", "dist", "index.js"),
    );

    const swarmFromChunks = resolveBundleEntryCandidates("swarm", chunksDir, undefined);
    expect(swarmFromChunks).toContain(
      path.join(resourcesDir, "bundles", "swarm", "dist", "index.js"),
    );
  });
});
