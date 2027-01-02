import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { forkSwarmSnapshot } from "../../../bundles/swarm/src/index.js";
import { createOrchestrationToolset, type OrchestrationToolsetHandle } from "../src/orchestration-tools.js";
import { startRpcServer } from "../src/rpc-server.js";
import { createAgentSession } from "../src/sdk.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

const hash = (id: string) => createHash("sha256").update(id).digest("hex");
const scopeDir = (cwd: string, id: string) => path.join(cwd, ".zenshi", "swarm", "sessions", hash(id));
const usage = createTokenUsage({ input: 1, output: 1 });
const defaults = {
  model: "mock", autoMemory: false, enableLocalPlugins: false, enableLifecycleHooks: false,
  enableMcpTools: false, enableSkills: false, enableOrchestrationTools: true,
};
function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

async function swarm(handle: OrchestrationToolsetHandle, cwd: string, args: Record<string, unknown>) {
  const result = await handle.tools.find((t) => t.schema.name === "swarm")!.execute(args, { cwd });
  expect(result.isError, result.content).toBe(false);
}

async function drain(handle: OrchestrationToolsetHandle, cwd: string) {
  const tool = handle.tools.find((t) => t.schema.name === "swarm_wait")!;
  for (let i = 0; i < 10; i++) {
    const result = await tool.execute({ timeout_ms: 2000 }, { cwd });
    expect(result.isError, result.content).toBe(false);
    if (!JSON.parse(result.content).work.active.length) return;
  }
  throw new Error("Workers did not settle.");
}

it("restores only completed worker turns in a fork and keeps later parent and child changes separate", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-fork-"));
  const sourceDir = scopeDir(cwd, "sess-source"), targetDir = scopeDir(cwd, "sess-child");
  const history = path.join("workers", `${hash("writer")}.json`);
  const responses: string[] = [];
  const open = (parentSessionId: string, swarmOwnerId: string) => createOrchestrationToolset({
    cwd, parentSessionId, swarmOwnerId, getModel: () => "mock", searchTools: [],
    streamFn: async function* (request) {
      responses.push(JSON.stringify(request.messages));
      yield { type: "text_delta", text: `response-${responses.length}` };
      yield { type: "done", stopReason: "end_turn", usage };
    },
  });
  const original = open("remote-1", "sess-source");
  const reopened = open("remote-2", "sess-source"), child = open("remote-3", "sess-child");
  try {
    await swarm(original, cwd, { action: "add", name: "writer", brief: "shared-first" });
    await drain(original, cwd);
    await original.dispose();
    const first = await fs.readFile(path.join(sourceDir, history), "utf8");
    expect(first).toContain("response-1");
    expect(await forkSwarmSnapshot({ sourceDir, targetDir, sourceSessionId: "sess-source", targetSessionId: "sess-child" })).toBe(true);
    await swarm(reopened, cwd, { action: "continue", name: "writer", brief: "parent-exclusive" });
    await drain(reopened, cwd);
    expect(responses[1]).toContain("response-1");
    expect(await fs.readFile(path.join(targetDir, history), "utf8")).toBe(first);
    await swarm(child, cwd, { action: "continue", name: "writer", brief: "child-exclusive" });
    await drain(child, cwd);
    expect(responses[2]).toContain("response-1");
    expect(responses[2]).not.toContain("parent-exclusive");
    expect(await fs.readFile(path.join(sourceDir, history), "utf8")).not.toContain("child-exclusive");
    await swarm(child, cwd, { action: "kill", name: "writer" });
    await expect(fs.stat(path.join(targetDir, history))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await Promise.all([original.dispose(), reopened.dispose(), child.dispose()]);
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
});

it.each(["unowned", "other", "journal", "prior-scope"])("migrates only positively owned legacy state (%s)", async (kind) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-legacy-"));
  const swarmOwnerId = "sess-stable";
  const handle = await createAgentSession({ ...defaults, cwd, homeDir: cwd, swarmOwnerId,
    streamFn: async function* () { yield { type: "done", stopReason: "end_turn", usage }; },
  });
  try {
    const source = kind === "prior-scope" ? scopeDir(cwd, handle.sessionId) : path.join(cwd, ".zenshi", "swarm");
    const oldRoster = JSON.stringify({ members: {}, title: "legacy only",
      sessionId: kind === "unowned" ? undefined : kind === "other" ? "someone-else" : handle.sessionId,
    });
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "members.json"), oldRoster);
    await expect(handle.captureSwarmSnapshot("sess-other")).rejects.toThrow(/owner/i);
    await handle.prompt("/swarm status");
    expect(await handle.captureSwarmSnapshot(swarmOwnerId)).toEqual({ ok: true, scope: hash(swarmOwnerId) });
    const roster = JSON.parse(await fs.readFile(path.join(scopeDir(cwd, swarmOwnerId), "members.json"), "utf8"));
    expect(roster.sessionId).toBe(swarmOwnerId);
    expect(roster.title === "legacy only").toBe(kind === "journal" || kind === "prior-scope");
    expect(await fs.readFile(path.join(source, "members.json"), "utf8")).toBe(oldRoster);
  } finally {
    await handle.close();
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
});

it("flushes a live owner through RPC, then resumes frozen work and its queue without a new prompt", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-rpc-fork-"));
  const input = new PassThrough(), output = new PassThrough();
  const started = latch(), release = latch(), finished = latch();
  const requests: string[] = [], updates: unknown[] = [];
  const responses = new Map<number, (result: Record<string, unknown>) => void>();
  let seq = 0, step = 0;
  output.on("data", (data: Buffer) => {
    const frame = JSON.parse(data.toString());
    if (frame.id) responses.get(frame.id)?.(frame.result ?? { error: frame.error });
    if (frame.method === "swarm.updated") updates.push(frame.params);
    if (frame.method === "subagent.updated" && frame.params.status === "done" && requests.length === 3) finished.open();
  });
  const call = (method: string, params: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
    responses.set(++seq, resolve);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: seq, method, params })}\n`);
  });
  const server = startRpcServer({ input, output, defaultSessionOptions: {
    ...defaults, cwd, homeDir: cwd,
    streamFn: async function* (request, options) {
      if (request.routingRole === "worker") {
        requests.push(JSON.stringify(request.messages));
        if (requests.length === 1) {
          started.open();
          options?.signal?.addEventListener("abort", release.open, { once: true });
          await release.wait;
        }
      } else if (step < 2) {
        const args = step++ === 0 ? { action: "add", name: "writer", brief: "active-brief" } :
          { action: "queue", name: "writer", tasks: ["queued-brief"] };
        yield { type: "tool_call_end", name: "swarm", id: `call-${step}`, arguments: args, argumentsJson: JSON.stringify(args) };
        yield { type: "done", stopReason: "tool_use", usage };
        return;
      }
      yield { type: "text_delta", text: "finished" };
      yield { type: "done", stopReason: "end_turn", usage };
    },
  } });
  try {
    expect(await call("session.create", { swarmOwnerId: "../escape" })).toHaveProperty("error");
    const sourceOwnerId = "sess-live", targetOwnerId = "sess-copy";
    const { sessionId } = await call("session.create", { swarmOwnerId: sourceOwnerId });
    expect(await call("swarm.captureSnapshot", { sourceOwnerId })).toHaveProperty("error");
    expect(await call("swarm.captureSnapshot", { sessionId, sourceOwnerId: targetOwnerId })).toHaveProperty("error");
    await call("session.prompt", { sessionId, prompt: "/swarm hold one worker" });
    await started.wait;
    expect(await call("swarm.captureSnapshot", { sessionId, sourceOwnerId })).toEqual({ ok: true, scope: hash(sourceOwnerId) });
    expect(updates.at(-1)).toMatchObject({ sessionId, scope: hash(sourceOwnerId), pendingCount: 1 });
    expect(JSON.stringify(updates)).not.toContain("active-brief");
    const sourceDir = scopeDir(cwd, sourceOwnerId), targetDir = scopeDir(cwd, targetOwnerId);
    expect(await forkSwarmSnapshot({ sourceDir, targetDir, sourceSessionId: sourceOwnerId, targetSessionId: targetOwnerId })).toBe(true);
    expect(await fs.readdir(targetDir)).not.toContain("workers");
    const child = await call("session.create", { swarmOwnerId: targetOwnerId });
    expect(await call("swarm.updateMemberModels", {
      sessionId: child.sessionId, updates: [{ name: "writer", model: "new-model" }],
    })).toMatchObject({ ok: true });
    const roster = JSON.parse(await fs.readFile(path.join(targetDir, "members.json"), "utf8"));
    expect(roster.members.writer).toMatchObject({ model: "new-model", state: "frozen" });
    expect(requests).toHaveLength(1);
    expect(await call("session.dispose", { sessionId: child.sessionId })).toMatchObject({ disposed: true });
    const restored = await call("session.create", { swarmOwnerId: targetOwnerId });
    expect(await call("swarm.resume", { sessionId: restored.sessionId })).toMatchObject({ ok: true });
    await finished.wait;
    expect(requests[1]).toContain("active-brief");
    expect(requests[2]).toContain("queued-brief");
    expect(JSON.stringify(updates)).not.toContain("queued-brief");
    expect(await call("session.dispose", { sessionId })).toMatchObject({ disposed: true });
    const state = JSON.parse(await fs.readFile(path.join(sourceDir, "runtime.json"), "utf8"));
    expect(state.frozen).toMatchObject([{ name: "writer", brief: "active-brief" }]);
    expect(state.pendingCount).toBe(1);
    const cold = await call("session.create", { swarmOwnerId: sourceOwnerId });
    expect(await call("swarm.discard", {})).toHaveProperty("error");
    expect(await call("swarm.discard", { sessionId: cold.sessionId })).toEqual({ ok: true, sessionId: cold.sessionId });
    expect(JSON.parse(await fs.readFile(path.join(sourceDir, "runtime.json"), "utf8"))).toMatchObject({
      frozen: [], pending: [], pendingCount: 0, paused: false,
    });
    expect(JSON.parse(await fs.readFile(path.join(sourceDir, "members.json"), "utf8")).members.writer.state).toBe("waiting");
    expect(await call("swarm.resume", { sessionId: cold.sessionId })).toHaveProperty("error");
    expect(requests).toHaveLength(3);
  } finally {
    release.open();
    await server.stop();
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
});
