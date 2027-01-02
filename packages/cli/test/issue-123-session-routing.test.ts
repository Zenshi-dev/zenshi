import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { startRpcServer } from "../src/rpc-server.js";

const endpoints = [
  { id: "a", model: "model-alpha", dialect: "openai-chat", baseUrl: "https://a.invalid", priority: 1 },
  { id: "b", model: "model-beta", dialect: "openai-chat", baseUrl: "https://b.invalid", priority: 2 },
];
const groups = [
  { id: "group/primary", strategy: "sequential", endpointIds: ["b"] },
  { id: "group/pair", strategy: "sequential", endpointIds: ["a", "b"] },
];

function openRpc(cwd: string) {
  const input = new PassThrough();
  const output = new PassThrough();
  const requests: string[] = [];
  const notices: { method: string; params: Record<string, unknown> }[] = [];
  const pending = new Map<number, (frame: Record<string, unknown>) => void>();
  let seq = 0;
  let failAlpha = false;
  output.on("data", (chunk: Buffer) => {
    const frame = JSON.parse(chunk.toString()) as {
      id?: number; method: string; params: Record<string, unknown>;
    };
    if (frame.id !== undefined) {
      pending.get(frame.id)?.(frame);
      pending.delete(frame.id);
    } else notices.push(frame);
  });
  const server = startRpcServer({
    input, output,
    defaultSessionOptions: {
      cwd, homeDir: cwd, autoMemory: false, autoCompact: false,
      fetch: async (_url, init) => {
        const { model } = JSON.parse(String(init?.body)) as { model: string };
        requests.push(model);
        if (model === "model-alpha" && failAlpha) return new Response("unavailable", { status: 503 });
        const data = JSON.stringify({ choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }] });
        return new Response(`data: ${data}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      },
    },
  });
  const invoke = (method: string, params: Record<string, unknown> = {}) => {
    const id = ++seq;
    return new Promise<Record<string, unknown>>((resolve) => {
      pending.set(id, resolve);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const frame = await invoke(method, params);
    expect(frame.error).toBeUndefined();
    return frame.result as Record<string, unknown>;
  };
  const configure = (activeGroupId: string, overrides: Record<string, unknown> = {}) =>
    call("router.configure", { endpoints, groups, activeGroupId, retryPolicy: { mode: "off" }, ...overrides });
  return { call, invoke, configure, requests, notices, server, failFirst: () => { failAlpha = true; } };
}

describe("session-owned main model routing", () => {
  it("#204 keeps live and newly created sessions on the current pause policy and forwards the local error code", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-pause-"));
    const { call, configure, requests, notices, server } = openRpc(cwd);
    try {
      await configure("group/pair");
      const { sessionId } = await call("session.create", { model: "model/a" });
      await call("session.prompt", { sessionId, prompt: "before pause" });
      const paused = [
        { ...endpoints[0]!, pausedUntil: -1 },
        { ...endpoints[1]!, apiKey: "stale", apiKeyEntries: [{ id: "test-id", key: "private-key", pausedUntil: -1 }] },
      ];
      await configure("group/pair", { endpoints: paused });
      const other = await call("session.create", { model: "model/b" });
      for (const id of [sessionId, other.sessionId]) {
        const reply = await call("session.prompt", { sessionId: id, prompt: "during pause" });
        expect(reply.stopReason).toBe("error");
        expect(notices.some(({ method, params }) => method === "route:error" && params.sessionId === id &&
          params.code === "ROUTING_PAUSED")).toBe(true);
      }
      expect(requests).toEqual(["model-alpha"]);
      expect((await call("router.listGroups", { sessionId })).endpoints).toContainEqual(
        expect.objectContaining({ id: "a", enabled: true, pausedUntil: -1 }));
      expect((await call("router.health")).endpoints).toContainEqual(
        expect.objectContaining({ endpointId: "b", status: "paused", totalFailures: 0, totalRequests: 0 }));
      await configure("group/pair", { endpoints: [{ ...paused[0]!, pausedUntil: 0 }, paused[1]!] });
      await call("session.prompt", { sessionId, prompt: "after resume" });
      expect(requests).toEqual(["model-alpha", "model-alpha"]);
    } finally {
      await server.stop();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
  it("#142 forwards per-key lease and cooldown snapshots through RPC after a live router update", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-key-events-"));
    const { call, configure, failFirst, notices, server } = openRpc(cwd);
    try {
      await configure("group/pair");
      const { sessionId } = await call("session.create");
      await configure("group/pair", {
        endpoints: endpoints.map((ep) => ({
          ...ep,
          apiKeyEntries: [{ id: `key-${ep.id}`, key: `private-${ep.id}`, headers: { "X-Custom": "private-header" } }],
          apiKeys: [`private-${ep.id}`],
        })),
      });
      failFirst();
      await call("session.prompt", { sessionId, prompt: "test failover" });
      const events = notices.filter((frame) => frame.method === "route:key-activity").map((frame) => frame.params);
      expect(events).toContainEqual(expect.objectContaining({ endpointId: "a", keyId: "key-a", inflight: 1, status: "active" }));
      const failure = events.find((e) => e.keyId === "key-a" && e.status === "cooldown");
      expect(failure).toMatchObject({ inflight: 0, lastErrorCode: 503 });
      expect(failure!.cooldownUntil).toBeGreaterThan(Number(failure!.timestamp));
      expect(events.at(-1)).toMatchObject({ endpointId: "b", keyId: "key-b", inflight: 0, status: "idle" });
      expect(JSON.stringify(events)).not.toContain("private-");
    } finally {
      await server.stop();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("keeps pins across refresh and reopen without leaking to inherited or new sessions", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-routes-"));
    const sessionFile = path.join(cwd, "session.jsonl");
    const { call, configure, requests, server } = openRpc(cwd);
    try {
      await configure("group/primary");
      const first = await call("session.create", { sessionFile });
      const second = await call("session.create");
      await call("router.setGroup", { sessionId: first.sessionId, groupId: "model/a" });
      expect((await call("session.create")).model).toBe("group/primary");
      await configure("group/pair");
      expect((await call("session.getDetail", { sessionId: first.sessionId })).model).toBe("model/a");
      expect((await call("session.getDetail", { sessionId: second.sessionId })).model).toBe("group/pair");
      await configure("group/primary");
      await call("session.prompt", { sessionId: first.sessionId, prompt: "first" });
      await call("session.prompt", { sessionId: second.sessionId, prompt: "second" });
      expect(requests).toEqual(["model-alpha", "model-beta"]);
      await call("session.dispose", { sessionId: first.sessionId });
      const reopened = await call("session.create", { sessionFile });
      expect(reopened.model).toBe("model/a");
      await configure("group/primary");
      await call("session.prompt", { sessionId: reopened.sessionId, prompt: "resume" });
      expect(requests.at(-1)).toBe("model-alpha");
      expect(fs.readFileSync(sessionFile, "utf8")).not.toContain('"reason":"router.configure"');
    } finally {
      await server.stop();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("rejects a legacy duplicate ID without replacing the original session", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-legacy-duplicate-"));
    const { call, configure, invoke, requests, server } = openRpc(cwd);
    try {
      await configure("group/primary");
      const original = path.join(cwd, "original.jsonl");
      const duplicate = path.join(cwd, "duplicate.jsonl");
      const { sessionId } = await call("session.create", { sessionFile: original, group: "model/a" });
      fs.copyFileSync(original, duplicate);
      const conflict = await invoke("session.create", { sessionFile: duplicate, group: "model/b" });
      expect(conflict.error).toMatchObject({ message: expect.stringContaining("Session ID already in use") });
      expect(fs.readFileSync(duplicate)).toEqual(fs.readFileSync(original));
      expect((await call("session.list")).sessions).toHaveLength(1);
      expect((await call("router.listGroups", { sessionId })).activeModel).toBe("model/a");
      await call("session.prompt", { sessionId, prompt: "original remains connected" });
      expect(requests).toEqual(["model-alpha"]);
    } finally {
      await server.stop();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("applies a refresh that arrives before async session creation has finished", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-refresh-"));
    const { call, configure, requests, server } = openRpc(cwd);
    try {
      await configure("group/primary");
      const [inherited, explicit] = await Promise.all([
        call("session.create", { sessionFile: path.join(cwd, "inherited.jsonl") }),
        call("session.create", { sessionFile: path.join(cwd, "explicit.jsonl"), group: "model/a" }),
        configure("group/pair", { endpoints: endpoints.slice(1) }),
      ]);
      expect(inherited.model).toBe("group/pair");
      expect(explicit.model).toBe("model/a");
      const result = await call("session.prompt", { sessionId: explicit.sessionId, prompt: "disabled during open" });
      expect(result.stopReason).toBe("error");
      expect(requests).toEqual([]);
      await call("session.prompt", { sessionId: inherited.sessionId, prompt: "active catalog" });
      expect(requests).toEqual(["model-beta"]);
    } finally {
      await server.stop();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("rejects disabled and removed pins before sending, including stale synthetic groups", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-invalid-pin-"));
    const { call, configure, requests, notices, server } = openRpc(cwd);
    try {
      await configure("group/primary");
      const { sessionId, model } = await call("session.create", { model: "model/a" });
      expect(model).toBe("model/a");
      for (const remaining of [[{ ...endpoints[0]!, enabled: false }, endpoints[1]!], endpoints.slice(1), []]) {
        await configure("group/primary", {
          endpoints: remaining,
          groups: [...groups, { id: "model/a", strategy: "sequential", endpointIds: ["b"] }],
        });
        notices.length = 0;
        const reply = await call("session.prompt", { sessionId, prompt: "must not dispatch" });
        expect(reply.stopReason).toBe("error");
        expect(JSON.stringify(notices)).toContain("Unrecognized model or routing reference");
        expect(requests).toEqual([]);
        expect((await call("router.listGroups", { sessionId })).activeModel).toBe("model/a");
      }
      await configure("group/primary", {
        endpoints: [{ ...endpoints[0]!, dailyBudgetUsd: 0 }, endpoints[1]!],
      });
      const blocked = await call("session.prompt", { sessionId, prompt: "respect the selected node's budget" });
      expect(blocked.stopReason).toBe("error");
      expect(requests).toEqual([]);
      await configure("group/primary");
      await call("session.prompt", { sessionId, prompt: "available again" });
      expect(requests).toEqual(["model-alpha"]);
    } finally {
      await server.stop();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("preserves explicit groups and real failover while setModel remains session-local", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-group-"));
    const { call, configure, failFirst, requests, notices, server } = openRpc(cwd);
    try {
      await configure("group/pair");
      const { sessionId } = await call("session.create", { group: "group/pair" });
      const other = await call("session.create");
      await call("session.setModel", { sessionId: other.sessionId, model: "model/b" });
      await configure("group/primary");
      expect((await call("router.listGroups", { sessionId })).activeModel).toBe("group/pair");
      expect((await call("router.listGroups", { sessionId: other.sessionId })).activeModel).toBe("model/b");
      failFirst();
      await call("session.prompt", { sessionId, prompt: "use group" });
      expect(requests).toEqual(["model-alpha", "model-beta"]);
      expect(notices).toContainEqual(expect.objectContaining({
        method: "route:failover", params: expect.objectContaining({ sessionId, failedNode: "a", nextNode: "b" }),
      }));
      expect(notices).toContainEqual(expect.objectContaining({
        method: "route:complete", params: expect.objectContaining({ sessionId, targetNode: "b" }),
      }));
      await configure("group/primary", { groups: groups.slice(0, 1) });
      const missingGroup = await call("session.prompt", { sessionId, prompt: "group removed" });
      expect(missingGroup.stopReason).toBe("error");
      expect(requests).toEqual(["model-alpha", "model-beta"]);
    } finally {
      await server.stop();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
