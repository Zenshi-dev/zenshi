import { describe, expect, it, vi } from "vitest";
import {
  AccountPool, RouteTelemetryBus, SmartRouter, collectStreamResponse, executeWithFailover, userMessage,
  type ModelEndpoint, type RoutingGroup,
} from "../src/index.js";

const request = { model: "group/pool", messages: [userMessage("hello")] };
const ok = () => Response.json({
  status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
});
const endpoints: ModelEndpoint[] = ["a", "b"].map((id, i) => ({
  id, model: id, priority: i + 1, dialect: "openai-responses", baseUrl: `https://${id}.invalid/v1`,
  apiKeyEntries: [{ id: `key-${id}`, key: `sample-${id}` }],
}));
const group: RoutingGroup = { id: request.model, strategy: "sequential", endpointIds: ["a", "b"] };

function fixture(override: Partial<RoutingGroup>, retries = 0, status = 429, failures = 1) {
  const pool = new AccountPool({ endpoints, groups: [{ ...group, ...override }] });
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = async (url) => {
    calls.push(new URL(String(url)).hostname.split(".")[0]!);
    return calls.length <= failures ? new Response("busy", { status }) : ok();
  };
  const router = new SmartRouter({
    pool, defaultGroupId: group.id, fetch,
    retryPolicy: retries ? { mode: "limited", maxRetries: retries } : { mode: "off" },
    // Only skip backoff. The policy still determines whether another attempt is allowed.
    onAfterRequestError: async () => ({ action: "default", delayMs: 0 }),
  });
  const failovers = vi.fn();
  router.telemetry.on("route:failover", failovers);
  return { router, calls, failovers, pool, fetch };
}

describe("#164 group failover", () => {
  it.each([
    { enabled: false, retries: 0, failures: 1, expected: ["a"] },
    { enabled: true, retries: 0, failures: 1, expected: ["a", "b"] },
    { enabled: false, retries: 1, failures: 1, expected: ["a", "a"] },
    { enabled: true, retries: 1, failures: 2, expected: ["a", "b", "a"] },
  ])("separates 429 failover=$enabled from retries=$retries", async ({ enabled, retries, failures, expected }) => {
    const { router, calls, failovers } = fixture({ enableFailover: enabled }, retries, 429, failures);
    const result = await router.complete(request);
    expect(calls).toEqual(expected);
    expect(failovers).toHaveBeenCalledTimes(enabled ? 1 : 0);
    if (expected.length === 1) expect(result.error?.statusCode).toBe(429);
    else expect(result.text).toBe("ok");
  });

  it("defaults to enabled and preserves order and independent group limits across toggles", async () => {
    const { pool, router, calls } = fixture({});
    pool.addGroup({ ...group, id: "group/single", enableFailover: false, maxFailoverAttempts: 5 });
    expect(router.peekRoute({ ...request, model: "group/single" }).maxAttempts).toBe(1);
    expect((await router.complete(request)).text).toBe("ok");
    expect(calls).toEqual(["a", "b"]);
    const single = pool.getGroup("group/single")!;
    pool.addGroup({ ...single, enableFailover: true });
    expect(pool.getGroup(single.id)?.endpointIds).toEqual(["a", "b"]);
    expect(router.peekRoute({ ...request, model: single.id }).maxAttempts).toBe(5);
  });

  it("selects by rules before limiting the default group, including 5xx retries", async () => {
    const { router, calls, failovers } = fixture({ enableFailover: false, maxFailoverAttempts: 3,
      rules: [{ id: "choose-b", condition: "always", targetEndpointId: "b" }],
    }, 2, 503, 3);
    const fallback = { ...request, model: "unmatched" };
    expect(router.peekRoute(fallback).maxAttempts).toBe(1);
    expect((await router.complete(fallback)).error?.statusCode).toBe(503);
    expect(calls).toEqual(["b", "b", "b"]);
    expect(failovers).not.toHaveBeenCalled();
  });

  it("applies the selected group's limit across nested virtual pools without changing the child", async () => {
    const { pool, router, calls } = fixture({ enableFailover: false, endpointIds: ["group/child"] });
    pool.addGroup({ id: "group/child", strategy: "sequential", endpointIds: ["auto/a", "auto/b"], enableFailover: true });
    expect((await router.complete(request)).error?.statusCode).toBe(429);
    expect(calls).toEqual(["a"]);
    expect(router.peekRoute({ ...request, model: "group/child" }).maxAttempts).toBeUndefined();
  });

  it("keeps infinite retries on one endpoint until it succeeds", async () => {
    const { pool, fetch, calls } = fixture({ enableFailover: false }, 0, 503, 2);
    const router = new SmartRouter({ pool, fetch, retryPolicy: { mode: "infinite" },
      onAfterRequestError: async () => ({ action: "default", delayMs: 0 }) });
    expect((await router.complete(request)).text).toBe("ok");
    expect(calls).toEqual(["a", "a", "a"]);
  });

  it("continues choosing a fresh endpoint for each new request", async () => {
    const { router, calls } = fixture({ enableFailover: false, strategy: "round-robin" }, 0, 429, 0);
    await router.complete(request);
    await router.complete(request);
    expect(calls).toEqual(["a", "b"]);
  });

  it.each([true, false])("respects failover=%s for compaction without chat retry rounds", async (enabled) => {
    const { router, calls } = fixture({ enableFailover: enabled }, 3, 503);
    const result = await router.complete({ ...request, metadata: { purpose: "compaction" } });
    expect(calls).toEqual(enabled ? ["a", "b"] : ["a"]);
    if (enabled) expect(result.text).toBe("ok");
    else expect(result.error?.statusCode).toBe(503);
  });

  it("keeps sibling key rotation on the chosen endpoint even with both options off", async () => {
    const { pool, router, calls, failovers } = fixture({ enableFailover: false });
    const a = endpoints[0]!;
    pool.addEndpoint({ ...a, apiKeyEntries: [...a.apiKeyEntries!, { id: "next", key: "sample-next" }] });
    expect((await router.complete(request)).text).toBe("ok");
    expect(calls).toEqual(["a", "a"]);
    expect(failovers).not.toHaveBeenCalled();
  });

  it("limits direct execution and forced retries after compaction to the original endpoint", async () => {
    const { pool, fetch, calls } = fixture({ enableFailover: false }, 0, 503);
    const compact = vi.fn(async () => true);
    const result = await collectStreamResponse(executeWithFailover({
      reqId: "req", groupId: group.id, strategy: group.strategy, selectionReason: "test",
      pool, request, fetchImpl: fetch, hasCustomFetch: true, defaultTtftTimeoutMs: 5000,
      telemetry: new RouteTelemetryBus(), candidates: endpoints, retryPolicy: { mode: "off" },
      onAfterRequestError: async () => ({ action: "retry", compactFirst: true, delayMs: 0 }),
      onCompactBeforeRetry: compact,
    }));
    expect(result.text).toBe("ok");
    expect(compact).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["a", "a"]);
  });
});
