import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountPool,
  DispatchScheduler,
  SmartRouter,
  userMessage,
  type ApiKeyActivity,
  type ModelEndpoint,
} from "../src/index.js";
import * as transport from "../src/router/transport.js";

const a = { id: "acct-a", key: "secret-one", maxConcurrency: 1 };
const b = { id: "acct-b", key: "secret-two", maxConcurrency: 1 };
const endpoint: ModelEndpoint = {
  id: "fast", model: "fast", dialect: "openai-responses", baseUrl: "https://example.test/v1",
  keySelectionMode: "sticky-primary", apiKeyEntries: [a, b],
};
const request = { model: "model/fast", messages: [userMessage("hello")] };
const ok = () => Response.json({
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("joint model and account admission", () => {
  it("registers array-form endpoints for direct failover and applies account limits", async () => {
    const pool = new AccountPool([endpoint]);
    expect(pool.getEndpoint(endpoint.id)).toBe(endpoint);
    const first = await pool.acquireDispatch(endpoint.id);
    const next = await pool.acquireDispatch(endpoint.id);
    expect([first?.apiKey, next?.apiKey]).toEqual([a.key, b.key]);
    first!.release();
    next!.release();
  });

  it("shares account capacity across models and sessions without occupying a blocked model", async () => {
    const scheduler = new DispatchScheduler();
    const fast = new AccountPool({ scheduler, endpoints: [{ ...endpoint, maxConcurrency: 1 }] });
    const other = new AccountPool({ scheduler, endpoints: [
      { ...endpoint, id: "other", apiKeyEntries: [a] }, { ...endpoint, maxConcurrency: 1 },
    ] });
    const first = await other.acquireDispatch("other");
    const waiting = fast.acquireDispatch("fast", undefined, new Set([b.key]));
    const second = await other.acquireDispatch("fast");
    expect(second?.apiKey).toBe(b.key);
    first!.release();
    first!.release();
    const acquired = vi.fn();
    void waiting.then(acquired);
    await Promise.resolve();
    expect(acquired).not.toHaveBeenCalled();
    second!.release();
    const third = await waiting;
    expect(third?.apiKey).toBe(a.key);
    third!.release();
  });

  it("separates concurrent models sharing the same account when a lease ends", async () => {
    const observations: ApiKeyActivity[] = [];
    const ep = { ...endpoint, apiKeyEntries: [{ ...a, maxConcurrency: 3 }] };
    const pool = new AccountPool({ endpoints: [ep, { ...ep, id: "other" }],
      onApiKeyActivity: (event) => observations.push(event) });
    const one = await pool.acquireDispatch("fast");
    const two = await pool.acquireDispatch("other");
    const three = await pool.acquireDispatch("fast");
    two!.release();
    one!.release();
    three!.release();
    expect(observations.map(({ endpointId, inflight, endpointInflight }) =>
      [endpointId, inflight, endpointInflight])).toEqual([
      ["fast", 1, 1], ["other", 2, 1], ["fast", 3, 2], ["other", 2, 0], ["fast", 1, 1], ["fast", 0, 0],
    ]);
  });

  it("rotates parallel requests in order, aggregates counts and leaves independent pools isolated", async () => {
    const events: ApiKeyActivity[] = [];
    const ep = { ...endpoint, keySelectionMode: "round-robin" as const, apiKeyEntries: [{ ...a, maxConcurrency: 2 }, b] };
    const scheduler = new DispatchScheduler();
    const options = { endpoints: [ep], scheduler, onApiKeyActivity: (event: ApiKeyActivity) => events.push(event) };
    const pool = new AccountPool(options);
    const other = new AccountPool(options);
    const leases = await Promise.all([pool.acquireDispatch("fast"), pool.acquireDispatch("fast"), other.acquireDispatch("fast")]);
    expect(leases.map((item) => item?.apiKey)).toEqual([a.key, b.key, a.key]);
    expect(events.map((event) => event.inflight)).toEqual([1, 1, 2]);
    const independent = await new AccountPool({ endpoints: [ep] }).acquireDispatch("fast");
    independent!.release();
    for (const lease of leases) lease!.release();
    expect(events.slice(3).map((event) => event.inflight)).toEqual([1, 0, 0]);
  });

  it("wakes on the earliest key pace, keeps per-key RPM across models and bounds interval-only state", async () => {
    vi.useFakeTimers();
    const pool = new AccountPool({ endpoints: [
      { ...endpoint, apiKeyEntries: [{ ...a, requestsPerMinute: 1 }, { ...b, minIntervalMs: 100 }] },
      { ...endpoint, id: "other", apiKeyEntries: [{ ...a, requestsPerMinute: 1 }] },
    ] });
    const first = await pool.acquireDispatch("fast");
    first!.release();
    const second = await pool.acquireDispatch("fast");
    expect(second?.apiKey).toBe(b.key);
    second!.release();
    const next = pool.acquireDispatch("fast");
    const crossModel = pool.acquireDispatch("other");
    const acquired = vi.fn();
    void crossModel.then(acquired);
    await vi.advanceTimersByTimeAsync(100);
    const third = await next;
    expect(third?.apiKey).toBe(b.key);
    third!.release();
    await vi.advanceTimersByTimeAsync(59_899);
    expect(acquired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    (await crossModel)!.release();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("wakes when a cooling sibling recovers while the other account remains busy", async () => {
    vi.useFakeTimers();
    const pool = new AccountPool({ endpoints: [endpoint] });
    pool.recordFailure("fast", { apiKey: a.key, statusCode: 429, reason: "busy" });
    const first = await pool.acquireDispatch("fast");
    expect(first?.apiKey).toBe(b.key);
    const pending = pool.acquireDispatch("fast");
    await vi.advanceTimersByTimeAsync(1_000);
    const second = await pending;
    expect(second?.apiKey).toBe(a.key);
    second!.release();
    first!.release();
  });

  it("retains identity through account reorder and preserves auth cooldowns on transient reset", () => {
    const pool = new AccountPool({ endpoints: [endpoint] });
    pool.recordFailure("fast", { apiKey: a.key, statusCode: 429, reason: "busy" });
    const reordered = new AccountPool({ endpoints: [{ ...endpoint, apiKeyEntries: [b, a] }] });
    reordered.importHealthSnapshot(pool.exportHealthSnapshot());
    expect(reordered.peekApiKey("fast")).toBe(b.key);
    expect(reordered.getHealth("fast")?.healthyKeyCount).toBe(1);
    reordered.clearCooldown("fast");
    expect(reordered.getHealth("fast")?.healthyKeyCount).toBe(2);
    pool.recordFailure("fast", { apiKey: b.key, statusCode: 401, reason: "auth" });
    pool.resetTransientCooldowns();
    expect(pool.getHealth("fast")?.healthyKeyCount).toBe(1);
    expect(pool.peekApiKey("fast")).toBe(a.key);
  });

  it("cancels queued model and key waits without starting watchdogs or reserving budget", async () => {
    vi.useFakeTimers();
    const events: ApiKeyActivity[] = [];
    const pool = new AccountPool({ endpoints: [{ ...endpoint, maxConcurrency: 1, apiKeyEntries: [a],
      requestsPerMinute: 1, requestTimeoutMs: 10, ttftTimeoutMs: 5 }], onApiKeyActivity: (ev) => events.push(ev) });
    const fetch = vi.fn(async () => ok());
    const router = new SmartRouter({ pool, fetch });
    const first = await pool.acquireDispatch("fast");
    for (const release of [false, true]) {
      if (release) first!.release();
      const controller = new AbortController();
      const result = router.complete(request, { signal: controller.signal });
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      expect((await result).error?.code).toBe("ABORTED");
      expect(vi.getTimerCount()).toBe(0);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(pool.getHealth("fast")?.totalRequests).toBe(0);
    expect(events.map((event) => event.status)).toEqual(["active", "idle"]);
  });
});

describe("account transport and activity", () => {
  it.each([429, 502, 503])("uses the selected account's transport and reports safe HTTP %i cooldowns", async (status) => {
    const resolve = vi.spyOn(transport, "resolveEndpointFetch");
    const events: ApiKeyActivity[] = [];
    const ep = { ...endpoint, apiKey: "stale", apiKeys: ["stale"],
      headers: { "X-Org": "default", "X-Drop": "set", "X-Keep": "keep" }, proxyUrl: "direct",
      apiKeyEntries: [{ ...a, headers: { "x-org": "custom", "x-drop": "" }, proxyUrl: "https://proxy.test" }, b] };
    const pool = new AccountPool({ endpoints: [ep], onApiKeyActivity: (ev) => events.push(ev) });
    const calls: Headers[] = [];
    const router = new SmartRouter({ pool, retryPolicy: { mode: "off" }, fetch: async (_input, init) => {
      calls.push(new Headers(init?.headers));
      return calls.length === 1 ? new Response(`error contains ${a.key}`, { status, headers: { "retry-after": "5" } }) : ok();
    } });
    expect((await router.complete(request)).text).toBe("ok");
    expect(calls.map((headers) => headers.get("authorization"))).toEqual([`Bearer ${a.key}`, `Bearer ${b.key}`]);
    expect(calls.map((headers) => headers.get("x-org"))).toEqual(["custom", "default"]);
    expect(calls.map((headers) => headers.get("x-drop"))).toEqual([null, "set"]);
    expect(calls.every((headers) => headers.get("x-keep") === "keep")).toBe(true);
    expect(resolve.mock.calls.map(([ep]) => ep.proxyUrl)).toEqual(["https://proxy.test", "direct"]);
    expect(events.map((event) => [event.keyId, event.status, event.inflight])).toEqual([
      [a.id, "active", 1], [a.id, "cooldown", 0], [b.id, "active", 1], [b.id, "idle", 0],
    ]);
    expect(events[1]?.lastErrorCode).toBe(status);
    expect(events[1]!.cooldownUntil - events[1]!.timestamp).toBeGreaterThan(4_000);
    expect(JSON.stringify(events)).not.toMatch(/secret-|stale|custom|default|proxy\.test/);
    expect(pool.peekApiKey("fast")).toBe(b.key);
  });

  it("never sends a bare request on exhausted rotation and keeps the same account for compatibility retries", async () => {
    const pool = new AccountPool({ endpoints: [endpoint] });
    const calls: string[] = [];
    const router = new SmartRouter({ pool, retryPolicy: { mode: "off" }, fetch: async (_input, init) => {
      calls.push(new Headers(init?.headers).get("authorization") ?? "missing");
      return calls.length === 1 ? new Response("unsupported parameter", { status: 400 })
        : new Response("overloaded", { status: 503 });
    } });
    expect((await router.complete(request)).error?.statusCode).toBe(503);
    expect(calls).toEqual([`Bearer ${a.key}`, `Bearer ${a.key}`, `Bearer ${b.key}`]);
    expect(await pool.acquireDispatch("fast", undefined, new Set([a.key, b.key]))).toBeNull();
  });

  it("restarts rotation with the correct account options after a retry budget round", async () => {
    const pool = new AccountPool({ endpoints: [{ ...endpoint, apiKeyEntries: [
      { ...a, headers: { "X-Org": "alpha" } }, { ...b, headers: { "X-Org": "beta" } },
    ] }] });
    const attempts: Array<string | null> = [];
    const router = new SmartRouter({
      pool,
      retryPolicy: { mode: "limited", maxRetries: 1 },
      onAfterRequestError: async () => ({ action: "retry", delayMs: 0 }),
      fetch: async (_input, init) => {
        const headers = new Headers(init?.headers);
        const org = headers.get("x-org");
        attempts.push(org);
        expect(headers.get("authorization")).toBe(`Bearer ${org === "alpha" ? a.key : b.key}`);
        return attempts.length <= 2 ? new Response("overloaded", { status: 503 }) : ok();
      },
    });
    expect((await router.complete(request)).text).toBe("ok");
    expect(attempts).toEqual(["alpha", "beta", "alpha"]);
  });

  it("redacts untrusted error codes and clears health on recovery even when the observer throws", async () => {
    const events: ApiKeyActivity[] = [];
    const pool = new AccountPool({ endpoints: [{ ...endpoint, apiKeyEntries: [a] }], onApiKeyActivity(ev) {
      events.push(ev);
      throw new Error("observer failure");
    } });
    const first = await pool.acquireDispatch("fast");
    pool.recordFailure("fast", { apiKey: a.key, reason: a.key, code: a.key });
    first!.release();
    expect(events[1]?.lastErrorCode).toBe("UPSTREAM_ERROR");
    const next = await pool.acquireDispatch("fast");
    pool.recordSuccess("fast", 1, pool.now(), { apiKey: a.key });
    next!.release();
    expect(events.at(-1)).toMatchObject({ cooldownUntil: 0, status: "idle", inflight: 0 });
    expect(events.at(-1)?.lastErrorCode).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain(a.key);
  });
});
