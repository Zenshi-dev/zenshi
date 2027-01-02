import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountPool, DispatchScheduler, SmartRouter, userMessage,
  type ModelEndpoint, type RoutingGroup, type RoutingRole,
} from "../src/index.js";
import { getEndpointApiKeys } from "../src/router/pool.js";

const primary = { id: "account-one", key: "key-one", maxConcurrency: 1 };
const backup = { id: "account-two", key: "key-two", maxConcurrency: 1 };
const endpoint = (id: string, patch: Partial<ModelEndpoint> = {}): ModelEndpoint => ({
  id, model: "shared", dialect: "openai-responses", baseUrl: `https://${id}.invalid/v1`,
  apiKey: "stale", apiKeys: ["stale"], keySelectionMode: "sticky-primary",
  apiKeyEntries: [primary, backup], ...patch,
});
const request = (model: string, routingRole?: RoutingRole) => ({ model, routingRole, messages: [userMessage("hello")] });
const ok = () => Response.json({
  status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
});
const group: RoutingGroup = { id: "group/team", strategy: "sequential", endpointIds: ["a", "b", "c"] };

afterEach(() => { vi.useRealTimers(); });

describe("#204 routing pauses", () => {
  it("checks the pool clock at the deadline and preserves independent manual and disabled settings", async () => {
    let now = 100;
    const a = endpoint("a", { pausedUntil: 200, apiKeyEntries: [
      { ...primary, pausedUntil: -1 }, { ...backup, pausedUntil: 300 },
    ] });
    const pool = new AccountPool({ now: () => now, endpoints: [a, endpoint("off", { enabled: false, pausedUntil: 200 })] });
    expect(getEndpointApiKeys(a, now)).toEqual([]);
    expect(pool.getHealth("a")).toMatchObject({ status: "paused", healthyKeyCount: 0, totalKeyCount: 2 });
    now = 200;
    pool.clearCooldown("a");
    expect(pool.isHealthy("a")).toBe(false);
    expect(pool.acquireApiKey("a")).toBeUndefined();
    expect(await pool.acquireDispatch("a", undefined, undefined, primary.key)).toBeNull();
    expect(pool.getHealth("off")?.status).toBe("disabled");
    now = 300;
    expect(pool.getHealth("a")).toMatchObject({ status: "healthy", healthyKeyCount: 1, totalKeyCount: 2 });
    expect(pool.peekApiKey("a")).toBe(backup.key);
    expect(pool.hasHealthyUntriedKey("a", new Set([backup.key]))).toBe(false);
    pool.addEndpoint({ ...a, pausedUntil: 0, apiKeyEntries: [{ ...primary, pausedUntil: 0 }, backup] });
    expect(pool.peekApiKey("a")).toBe(primary.key);
    expect(pool.getHealth("off")?.status).toBe("disabled");
  });

  it("blocks direct, pinned, virtual and nested routes without a default, legacy, cooldown or retry escape", async () => {
    const scheduler = new DispatchScheduler();
    const acquire = vi.spyOn(scheduler, "acquire");
    const pool = new AccountPool({ scheduler, endpoints: [
      endpoint("a", { pausedUntil: -1, apiKeyEntries: undefined }),
      endpoint("b", { apiKeyEntries: [{ ...primary, pausedUntil: -1 }, { ...backup, allowedModels: [] }] }),
      endpoint("free", { model: "local", pausedUntil: -1, apiKeyEntries: undefined, apiKeys: undefined, apiKey: undefined }),
      endpoint("other", { model: "other" }),
    ], groups: [
      { ...group, endpointIds: ["group/child"] },
      { ...group, id: "group/child", endpointIds: ["auto/shared"] },
      { ...group, id: "group/default", endpointIds: ["other"] },
      { ...group, id: "model/a", endpointIds: ["other"] },
    ] });
    const fetch = vi.fn(async () => ok());
    const router = new SmartRouter({ pool, fetch, defaultGroupId: "group/default", retryPolicy: { mode: "infinite" } });
    const errors = vi.fn();
    router.telemetry.on("route:error", errors);
    for (const ref of ["a", "model/a", "model/b", "auto/shared", "group/team", "free"]) {
      expect(router.resolveExplicitModelReference(ref, "worker").candidates).toEqual([]);
      const result = await router.complete(request(ref, "worker"), { strictModelMatch: true });
      expect(result.error).toMatchObject({ code: "ROUTING_PAUSED", statusCode: 422, retryable: false });
      expect(result.error?.message).not.toMatch(/key-one|key-two|stale/);
      expect(errors.mock.lastCall?.[0]).toMatchObject({ code: "ROUTING_PAUSED" });
    }
    expect(router.listValidModelReferences().endpointIds).toEqual(["other"]);
    expect(pool.getHealth("b")).toMatchObject({ status: "paused", totalKeyCount: 1, totalFailures: 0,
      totalRequests: 0, errorStreak: 0, cooldownUntil: 0 });
    expect(pool.resolveAutoModelEndpoints("shared")).toEqual([]);
    expect(acquire).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("applies role gates, rules, pins and affinity after excluding paused endpoints, even with only cooling backups", () => {
    let now = 100;
    const pool = new AccountPool({ now: () => now, endpoints: [
      endpoint("a", { pausedUntil: 200 }), endpoint("b"), endpoint("c"),
    ], groups: [
      { ...group, endpointIds: ["group/child"], memberRoles: { b: ["worker"], c: ["subagent"] },
        pinnedEndpointId: "a", cacheAffinityEnabled: true, rules: [{ id: "pin", condition: "always", targetEndpointId: "a" }] },
      { ...group, id: "group/child", endpointIds: ["auto/shared", "group/team"] },
    ] });
    pool.recordSessionAffinity("sticky", "a");
    pool.recordFailure("b", { statusCode: 503, reason: "busy" });
    const router = new SmartRouter({ pool });
    const ids = (role: RoutingRole) => router.peekRoute({ ...request(group.id, role), promptCacheKey: "sticky" })
      .candidates.map((ep) => ep.id);
    expect(ids("main")).toEqual([]);
    expect(ids("worker")).toEqual(["b"]);
    expect(ids("subagent")).toEqual(["c"]);
    expect(pool.getSessionAffinity("sticky")).toBeUndefined();
    now = 200;
    expect(ids("worker")).toEqual(["a", "b"]);
    expect(pool.getSessionAffinity("sticky")).toBe("a");
  });

  it("preserves real cooldowns across pause, snapshot reload and resume without blocking siblings", () => {
    const now = () => 100;
    const pool = new AccountPool({ now, endpoints: [endpoint("a")] });
    pool.recordFailure("a", { apiKey: primary.key, statusCode: 429, reason: "busy" });
    const paused = endpoint("a", { apiKeyEntries: [{ ...primary, pausedUntil: -1 }, backup] });
    pool.addEndpoint(paused);
    const restored = new AccountPool({ now, endpoints: [paused] });
    restored.importHealthSnapshot(pool.exportHealthSnapshot());
    restored.addEndpoint(endpoint("a"));
    expect(restored.peekApiKey("a")).toBe(backup.key);
    expect(restored.getHealth("a")).toMatchObject({ status: "healthy", healthyKeyCount: 1, totalFailures: 1 });
    expect(restored.peekApiKey("a", 1_100)).toBe(primary.key);
  });

  it("wakes a queued selection at a sibling's deadline without waiting for the current lease", async () => {
    vi.useFakeTimers();
    const pool = new AccountPool([endpoint("a", { apiKeyEntries: [primary, { ...backup, pausedUntil: Date.now() + 100 }] })]);
    const first = await pool.acquireDispatch("a");
    const second = pool.acquireDispatch("a");
    await vi.advanceTimersByTimeAsync(100);
    const next = await second;
    expect(next?.entry?.id).toBe(backup.id);
    next!.release();
    first!.release();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reselects a queued account using the updated key settings and transport", async () => {
    const pool = new AccountPool([endpoint("a", { apiKeyEntries: [primary] })]);
    const held = await pool.acquireDispatch("a");
    const queued = pool.acquireDispatch("a");
    pool.addEndpoint(endpoint("a", { apiKeyEntries: [
      { ...primary, pausedUntil: -1 }, { ...backup, headers: { "X-Account": "replacement" } },
    ] }));
    const next = await queued;
    expect(next?.entry).toMatchObject({ id: backup.id, headers: { "X-Account": "replacement" } });
    expect(pool.getHealth("a")).toMatchObject({ healthyKeyCount: 1, totalKeyCount: 2, totalFailures: 0 });
    next!.release();
    held!.release();
  });

  it("never sends a queued compatibility retry to an account paused while waiting for its slot", async () => {
    const ep = endpoint("a", { apiKeyEntries: [primary] });
    const pool = new AccountPool([ep]);
    const fetch = vi.fn(async () => new Response("unsupported parameter", { status: 400 }));
    const router = new SmartRouter({ pool, fetch, retryPolicy: { mode: "infinite" } });
    let held: ReturnType<AccountPool["acquireDispatch"]> | undefined;
    const queued = Promise.withResolvers<void>();
    router.telemetry.on("route:hop", ({ reason }) => {
      if (!reason.startsWith("compat_retry:")) return;
      held = pool.acquireDispatch("a");
      queued.resolve();
    });
    const result = router.complete(request("model/a"));
    await queued.promise;
    pool.addEndpoint({ ...ep, apiKeyEntries: [{ ...primary, pausedUntil: -1 }] });
    expect((await result).error).toMatchObject({ code: "ROUTING_PAUSED", retryable: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(pool.getHealth("a")).toMatchObject({ totalRequests: 1, totalFailures: 0, cooldownUntil: 0 });
    (await held)?.release();
  });

  it("rechecks the queued provider before admission and preserves the sole attempt and in-flight success", async () => {
    const a = endpoint("a", { maxConcurrency: 1 });
    const b = endpoint("b");
    const groups = [{ ...group, maxFailoverAttempts: 1 }];
    const pool = new AccountPool({ endpoints: [a, b], groups });
    const held = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const sent: string[] = [];
    const router = new SmartRouter({ pool, fetch: async (input) => {
      sent.push(new URL(String(input)).hostname);
      if (sent.length === 1) { started.resolve(); return held.promise; }
      return ok();
    } });
    const running = router.complete(request(group.id));
    await started.promise;
    const queued = router.complete(request(group.id));
    pool.reconfigure([{ ...a, pausedUntil: -1 }, b], groups);
    expect((await queued).text).toBe("ok");
    expect(pool.getHealth("a")).toMatchObject({ status: "paused", activeRequests: 1, totalRequests: 1 });
    held.resolve(ok());
    expect((await running).text).toBe("ok");
    expect(sent).toEqual(["a.invalid", "b.invalid"]);
    expect(pool.getHealth("a")).toMatchObject({ activeRequests: 0, totalSuccesses: 1, totalFailures: 0, cooldownUntil: 0 });
  });

  it("skips a newly paused failover target and spends its remaining attempt on the next eligible endpoint", async () => {
    const pool = new AccountPool({ endpoints: [endpoint("a", { apiKeyEntries: [primary] }), endpoint("b"), endpoint("c")],
      groups: [{ ...group, maxFailoverAttempts: 2 }] });
    const sent: string[] = [];
    const router = new SmartRouter({ pool, retryPolicy: { mode: "off" }, fetch: async (input) => {
      sent.push(new URL(String(input)).hostname);
      pool.addEndpoint(endpoint("b", { pausedUntil: -1 }));
      return sent.length === 1 ? new Response("busy", { status: 503 }) : ok();
    } });
    const failover = vi.fn();
    router.telemetry.on("route:failover", failover);
    expect((await router.complete(request(group.id))).text).toBe("ok");
    expect(sent).toEqual(["a.invalid", "c.invalid"]);
    expect(failover.mock.lastCall?.[0]).toMatchObject({ failedNode: "a", nextNode: "c" });
    expect(pool.getHealth("b")).toMatchObject({ totalRequests: 0, totalFailures: 0, cooldownUntil: 0 });
  });

  it("stops infinite retry when all accounts pause and counts only the actual upstream error", async () => {
    const pool = new AccountPool([endpoint("a", { apiKeyEntries: [primary] })]);
    const fetch = vi.fn(async () => new Response("busy", { status: 503 }));
    const router = new SmartRouter({ pool, fetch, retryPolicy: { mode: "infinite" }, onAfterRequestError: () => {
      pool.addEndpoint(endpoint("a", { apiKeyEntries: [{ ...primary, pausedUntil: -1 }] }));
      return { action: "retry", delayMs: 0 };
    } });
    expect((await router.complete(request("model/a"))).error).toMatchObject({ code: "ROUTING_PAUSED", retryable: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(pool.getHealth("a")).toMatchObject({ status: "paused", totalRequests: 1, totalFailures: 1 });
  });
});
