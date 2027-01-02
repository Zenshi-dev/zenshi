import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  startAcpServer,
  startRpcServer,
  type AgentSessionHandle,
} from "../src/index.js";

function createFakeSession(sessionId: string): AgentSessionHandle {
  return {
    agent: {
      model: "test-model",
      stablePrefix: { prefixHash: "test-prefix" },
    } as AgentSessionHandle["agent"],
    session: { getLeafId: () => null } as AgentSessionHandle["session"],
    sessionId,
    cwd: process.cwd(),
    listGroups: () => [],
    subscribe: () => () => undefined,
    abort: () => undefined,
    close: async () => undefined,
  } as unknown as AgentSessionHandle;
}

function collectFrames(stream: PassThrough): {
  readonly waitFor: (predicate: (frame: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>>;
} {
  const frames: Record<string, unknown>[] = [];
  const waiters: Array<{
    readonly predicate: (frame: Record<string, unknown>) => boolean;
    readonly resolve: (frame: Record<string, unknown>) => void;
  }> = [];
  let buffer = "";

  stream.on("data", (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim().length > 0) {
        const frame = JSON.parse(line) as Record<string, unknown>;
        frames.push(frame);
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          if (waiters[i]!.predicate(frame)) {
            waiters[i]!.resolve(frame);
            waiters.splice(i, 1);
          }
        }
      }
      newline = buffer.indexOf("\n");
    }
  });

  return {
    waitFor(predicate) {
      const existing = frames.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve) => {
        waiters.push({ predicate, resolve });
      });
    },
  };
}

it("waits for exactly one durable shutdown across stream end, close and concurrent stop requests", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const collector = collectFrames(output);
  let closeCalls = 0;
  let release!: () => void;
  let started!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const closing = new Promise<void>((resolve) => { started = resolve; });
  const server = startRpcServer({ input, output, sessionFactory: async () => ({
    ...createFakeSession("swarm-session"),
    async close() { closeCalls++; started(); await hold; },
  }) });
  input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session.create", params: {} }) + "\n");
  expect(await collector.waitFor((frame) => frame.id === 1)).toHaveProperty("result");
  input.end();
  await closing;
  const pending = [server.closed, server.stop(), server.stop()];
  let completed = 0;
  for (const item of pending) void item.then(() => { completed++; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    expect(closeCalls).toBe(1);
    expect(completed).toBe(0);
  } finally { release(); }
  await Promise.all(pending);
  expect(completed).toBe(3);
  expect(closeCalls).toBe(1);
});

it("#223 notifies the desktop when the original clarification deadline expires", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const collector = collectFrames(output);
  let ask!: NonNullable<import("../src/sdk.js").CreateAgentSessionOptions["onQuestionRequest"]>;
  const rpc = startRpcServer({ input, output, sessionFactory: async (opts) => {
    ask = opts.onQuestionRequest!;
    return createFakeSession("questions");
  } });
  try {
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session.create", params: {} }) + "\n");
    await collector.waitFor((frame) => frame.id === 1);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const expiresAt = Date.now() + 120_000;
    const result = ask({ requestId: "clarify", sessionId: "questions", questions: [{ id: "q", question: "Choose", options: ["a", "b"], multiSelect: false }] });
    const pending = await collector.waitFor((frame) => frame.method === "question.request");
    expect(pending.params).toMatchObject({ expiresAt, sessionId: "questions", requestId: "clarify" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await result).toBeNull();
    const expired = await collector.waitFor((frame) => frame.method === "question.expired");
    expect(expired.params).toEqual({ expiresAt, sessionId: "questions", requestId: "clarify" });
    input.write(JSON.stringify({ jsonrpc: "2.0", id: pending.id, result: { answers: { q: ["b"] } } }) + "\n");
  } finally { vi.useRealTimers(); await rpc.stop(); }
});

describe("RPC and ACP parameter validation", () => {
  it.each(["rpc", "acp"] as const)("%s distinguishes missing params from null and ignores malformed notifications", async (protocol) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const collector = collectFrames(output);
    const calls: Array<string | undefined> = [];
    const start = protocol === "rpc" ? startRpcServer : startAcpServer;
    const method = protocol === "rpc" ? "session.create" : "session/new";
    const server = start({ input, output, sessionFactory: async (options) => {
      calls.push(options?.cwd);
      return createFakeSession(`session-${calls.length}`);
    } });
    let frames = "";
    output.on("data", (chunk: Buffer) => { frames += chunk.toString("utf8"); });
    try {
      for (const params of [null, [], 42, false]) {
        input.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
      }
      for (const [id, params] of [[1, undefined], [2, { cwd: process.cwd() }]] as const) {
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        const response = await collector.waitFor((frame) => frame["id"] === id);
        expect(response["result"]).toMatchObject({ sessionId: `session-${id}` });
      }
      expect(calls).toHaveLength(2);
      expect(calls[1]).toBe(process.cwd());
    } finally {
      input.end();
      await server.closed;
    }
    expect(frames.trim().split("\n").map((line) => JSON.parse(line).id)).toEqual([1, 2]);
  });

  it("rejects non-object RPC params before creating a session", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const collector = collectFrames(output);
    let createCalls = 0;
    const server = startRpcServer({
      input,
      output,
      sessionFactory: async () => {
        createCalls += 1;
        return createFakeSession("rpc-session");
      },
    });

    for (const [id, params] of [
      [1, []],
      [2, null],
      [3, "unexpected"],
    ] as const) {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "session.create", params })}\n`);
      const response = await collector.waitFor((frame) => frame["id"] === id);
      expect(response["error"]).toMatchObject({ code: -32602 });
    }
    expect(createCalls).toBe(0);

    input.end();
    await server.closed;
  });

  it("rejects non-object ACP params before creating a session", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const collector = collectFrames(output);
    let createCalls = 0;
    const server = startAcpServer({
      input,
      output,
      sessionFactory: async () => {
        createCalls += 1;
        return createFakeSession("acp-session");
      },
    });

    for (const [id, params] of [
      [1, []],
      [2, null],
      [3, "unexpected"],
    ] as const) {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "session/new", params })}\n`);
      const response = await collector.waitFor((frame) => frame["id"] === id);
      expect(response["error"]).toMatchObject({ code: -32602 });
    }
    expect(createCalls).toBe(0);

    input.end();
    await server.closed;
  });
});
