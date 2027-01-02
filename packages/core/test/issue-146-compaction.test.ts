import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPool, SmartRouter, type ModelEndpoint } from "@zenshi/ai";
import { SessionStore } from "@zenshi/session";
import { ZenshiAgent, type StreamGeneratorFn } from "../src/index.js";

async function history() {
  const session = SessionStore.inMemory({ cwd: process.cwd() });
  for (const text of ["Keep the API stable for #146", "Check src/state.ts for TypeError"]) {
    await session.appendMessage({ role: "user", content: [{ type: "text", text }] });
  }
  return session;
}

function response(text: string) {
  return Response.json({ choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }] });
}

function routerFor(fetch: typeof globalThis.fetch, primary: Partial<ModelEndpoint> = {}) {
  const pool = new AccountPool({
    endpoints: ["first", "backup"].map((id) => ({
      id, dialect: "openai-chat" as const, model: "test", baseUrl: `https://${id}.test/v1`,
      ...(id === "first" ? primary : {}),
    })),
    groups: [{ id: "group/test", strategy: "sequential", endpointIds: ["first", "backup"] }],
  });
  return new SmartRouter({
    fetch, pool, defaultGroupId: "group/test",
    retryPolicy: { mode: "infinite", baseDelayMs: 100, maxDelayMs: 100 },
  });
}

const full = { allowFullCompaction: true, customInstructions: "Preserve constraints" };

describe("#146 bounded compaction", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([false, true])("bounds an uncooperative iterator even after draft text (%s)", async (partial) => {
    const session = await history();
    const raw = session.getBranch();
    const parent = new AbortController();
    let child: AbortSignal | undefined;
    const streamFn: StreamGeneratorFn = async function* (_, opts) {
      child = opts?.signal;
      if (partial) yield { type: "text_delta", text: "unfinished draft" };
      await new Promise<void>(() => {});
    };
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "test", session, streamFn });
    const compact = agent.compact({ ...full, useLlm: true, signal: parent.signal });
    await vi.advanceTimersByTimeAsync(65_000);
    expect(child?.aborted).toBe(!partial);
    await vi.advanceTimersByTimeAsync(235_000);
    const entry = await compact;
    expect(child?.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
    expect(entry?.summary).toContain("Keep the API stable");
    expect(entry?.summary).toContain("Preserve constraints");
    expect(entry?.summary).toContain("## Anchor Index");
    expect(entry?.summary).toContain("src/state.ts");
    expect(entry?.summary).not.toContain("unfinished draft");
    expect(session.getBranch()).toEqual([...raw, entry]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a stuck provider immediately and leaves the branch untouched", async () => {
    const session = await history();
    const raw = session.getBranch();
    const streamFn: StreamGeneratorFn = async function* () {
      yield { type: "text_delta", text: "partial" };
      await new Promise<void>(() => {});
    };
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "test", session, streamFn });
    const compact = agent.compact({ ...full, useLlm: true });
    await vi.advanceTimersByTimeAsync(1);
    agent.abort();
    await expect(compact).rejects.toMatchObject({ name: "AbortError" });
    expect(session.getBranch()).toEqual(raw);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["eof", "max_tokens", "cancelled"] as const)("rejects an incomplete %s draft", async (stop) => {
    const session = await history();
    const streamFn: StreamGeneratorFn = async function* () {
      yield { type: "text_delta", text: "unfinished draft".repeat(50) };
      if (stop !== "eof") yield { type: "done", stopReason: stop };
    };
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "test", session, streamFn });
    const entry = await agent.compact({ ...full, useLlm: true });
    expect(entry?.summary).toContain("Keep the API stable");
    expect(entry?.summary).not.toContain("unfinished draft");
  });

  it("allows slow prefill for a large input and cleans up the timers", async () => {
    const session = await history();
    await session.appendMessage({ role: "assistant", content: [{ type: "text", text: "more info ".repeat(16_000) }] });
    const router = routerFor(async () => {
      await new Promise((resolve) => setTimeout(resolve, 85_000));
      return response("Completed handoff");
    });
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "model/first", session, router });
    const compact = agent.compact(full);
    await vi.advanceTimersByTimeAsync(85_000);
    expect((await compact)?.summary).toContain("Completed handoff");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["model/first", "group/test"])("respects %s and never enters infinite chat retries", async (model) => {
    const session = await history();
    const calls: string[] = [];
    const router = routerFor(async (url) => {
      calls.push(new URL(String(url)).hostname);
      if (calls.length === 1) return new Promise<Response>(() => {});
      return response("Backup handoff");
    }, { ttftTimeoutMs: 25 });
    const hops: string[] = [];
    router.telemetry.on("route:hop", (hop) => { hops.push(hop.reason); });
    const agent = new ZenshiAgent({ cwd: process.cwd(), model, session, router });
    const compact = agent.compact(full);
    await vi.advanceTimersByTimeAsync(25);
    const entry = await compact;
    const pinned = model === "model/first";
    expect(calls).toEqual(pinned ? ["first.test"] : ["first.test", "backup.test"]);
    expect(entry?.summary).toContain(pinned ? "Keep the API stable" : "Backup handoff");
    expect(hops.some((reason) => reason.startsWith("transient_retry_"))).toBe(false);
    expect(router.pool.getHealth("first")?.activeRequests).toBe(0);
  });

  it("does not let status-only SSE frames renew the first-response deadline", async () => {
    const session = await history();
    const router = routerFor(async () => new Response(new ReadableStream({
      start(controller) {
        setTimeout(() => controller.enqueue(new TextEncoder().encode(
          'data: {"choices":[{"index":0,"delta":{"role":"assistant"}}]}\n\n',
        )), 20);
      },
    }), { headers: { "content-type": "text/event-stream" } }), { ttftTimeoutMs: 25 });
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "model/first", session, router });
    const compact = agent.compact(full);
    await vi.advanceTimersByTimeAsync(25);
    expect(router.pool.getHealth("first")?.activeRequests).toBe(0);
    expect((await compact)?.summary).toContain("Keep the API stable");
  });

  it("honors an explicit router timeout and keeps infinite retries for the next chat", async () => {
    const session = await history();
    const pool = new AccountPool({
      endpoints: [{ id: "first", dialect: "openai-chat", baseUrl: "https://first.test/v1", model: "test" }],
      baseCooldownMs: 1,
    });
    let calls = 0;
    let recursiveCompactions = 0;
    const router = new SmartRouter({
      pool, defaultTtftTimeoutMs: 15,
      retryPolicy: { mode: "infinite", baseDelayMs: 100, maxDelayMs: 100 },
      onAfterRequestError: ({ maxRetries }) => maxRetries === 0 ? { action: "retry", compactFirst: true } : {},
      onCompactBeforeRetry: async () => { recursiveCompactions++; return true; },
      fetch: async () => {
        calls++;
        if (calls === 1) return new Promise<Response>(() => {});
        if (calls < 6) return new Response("unavailable", { status: 503 });
        return response("Recovered chat");
      },
    });
    const retries: boolean[] = [];
    router.telemetry.on("route:hop", (hop) => {
      if (hop.reason.startsWith("transient_retry_")) retries.push(hop.infinite === true);
    });
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "model/first", session, router });
    const compact = agent.compact(full);
    await vi.advanceTimersByTimeAsync(15);
    expect((await compact)?.summary).toContain("Keep the API stable");
    expect(calls).toBe(1);
    expect(recursiveCompactions).toBe(0);
    expect(retries).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    const chat = router.complete({ model: "model/first", messages: [{ role: "user", content: [{ type: "text", text: "continue" }] }] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await chat).text).toBe("Recovered chat");
    expect(retries).toEqual([true, true, true, true]);
  });

  it("discards a stalled draft before trying a permitted alternative", async () => {
    const session = await history();
    let cancelled = false;
    const router = routerFor(async (url) => {
      if (String(url).includes("backup.test")) return response("Complete second draft");
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"content":"first draft"}}]}\n\n'));
        },
        cancel() { cancelled = true; },
      }), { headers: { "content-type": "text/event-stream" } });
    }, { ttftTimeoutMs: 10, requestTimeoutMs: 40 });
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "group/test", session, router });
    const compact = agent.compact(full);
    await vi.advanceTimersByTimeAsync(20);
    expect(cancelled).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    const entry = await compact;
    expect(cancelled).toBe(true);
    expect(entry?.summary).toContain("Complete second draft");
    expect(entry?.summary).not.toContain("first draft");
  });
});
