import { describe, expect, it, vi } from "vitest";
import { AccountPool, DispatchScheduler, SmartRouter, userMessage, type ModelEndpoint } from "../src/index.js";
import { getEndpointApiKeys } from "../src/router/pool.js";

const primary = { id: "account-a", key: "key-a", allowedModels: ["X"], maxConcurrency: 2 };
const shared = { id: "account-b", key: "key-b", allowedModels: ["X", "Y"], maxConcurrency: 5 };
const dormant = { id: "account-c", key: "key-c", allowedModels: [] };
const endpoint = (model: string, patch: Partial<ModelEndpoint> = {}): ModelEndpoint => ({
  id: model, model, dialect: "openai-responses", baseUrl: "https://provider.invalid/v1",
  keySelectionMode: "sticky-primary", apiKey: "stale", apiKeys: ["stale"],
  apiKeyEntries: [primary, dormant, shared], ...patch,
});
const request = (model: string) => ({ model, messages: [userMessage("hello")] });
const success = () => Response.json({
  status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
});

describe("#165 model eligibility", () => {
  it("uses the exact upstream ID, including templates, and keeps unrestricted and legacy pools working", () => {
    const account = { id: "unrestricted", key: "key-d" };
    expect(getEndpointApiKeys(endpoint("alias", { wireModel: "Y" }))).toEqual([shared.key]);
    expect(getEndpointApiKeys(endpoint("X", { wireModel: "vendor/*", apiKeyEntries: [primary,
      { ...shared, allowedModels: ["vendor/X"] }] }))).toEqual([shared.key]);
    expect(getEndpointApiKeys(endpoint("x", { apiKeyEntries: [primary, account] }))).toEqual([account.key]);
    expect(getEndpointApiKeys(endpoint("future", { apiKeyEntries: [primary, account] }))).toEqual([account.key]);
    expect(getEndpointApiKeys(endpoint("legacy", { apiKeyEntries: undefined, apiKeys: ["other"] }))).toEqual(["stale", "other"]);
  });

  it("filters before primary, round robin, pinned retries, health and cooldown resets", async () => {
    const pool = new AccountPool([endpoint("X", { keySelectionMode: "round-robin" }), endpoint("Y")]);
    expect([pool.acquireApiKey("X"), pool.acquireApiKey("X"), pool.acquireApiKey("X")])
      .toEqual([primary.key, shared.key, primary.key]);
    expect(pool.peekApiKey("Y")).toBe(shared.key);
    expect(await pool.acquireDispatch("Y", undefined, undefined, primary.key)).toBeNull();
    expect(pool.hasHealthyUntriedKey("Y", new Set([shared.key]))).toBe(false);
    pool.recordFailure("X", { apiKey: primary.key, statusCode: 401, reason: "denied" });
    pool.clearCooldown("Y");
    expect(pool.getHealth("X")).toMatchObject({ healthyKeyCount: 1, totalKeyCount: 2 });
    pool.recordFailure("Y", { apiKey: shared.key, statusCode: 429, reason: "busy" });
    expect(pool.getHealth("Y")).toMatchObject({ status: "cooldown", healthyKeyCount: 0, totalKeyCount: 1 });
    expect(pool.getHealth("X")?.healthyKeyCount).toBe(0);
  });

  it("does not import a blocked account's aggregate cooldown onto its replacement", () => {
    const old = new AccountPool([endpoint("X", { apiKeyEntries: [primary] })]);
    old.recordFailure("X", { apiKey: primary.key, statusCode: 401, reason: "denied" });
    const next = new AccountPool([endpoint("X", { apiKeyEntries: [{ ...primary, allowedModels: [] }, shared] })]);
    next.importHealthSnapshot(old.exportHealthSnapshot());
    expect(next.getHealth("X")).toMatchObject({ status: "healthy", healthyKeyCount: 1, totalKeyCount: 1 });
    expect(next.peekApiKey("X")).toBe(shared.key);
  });

  it("only rotates to an eligible sibling on a pre-commit retry", async () => {
    const ep = endpoint("alias", { wireModel: "Y", apiKeyEntries: [primary, shared, dormant,
      { id: "account-d", key: "key-d", allowedModels: ["Y"] }] });
    const sent: string[] = [];
    const router = new SmartRouter({ pool: new AccountPool([ep]), retryPolicy: { mode: "off" },
      fetch: async (_url, init) => {
        sent.push(`${new Headers(init?.headers).get("authorization")} ${JSON.parse(String(init?.body)).model}`);
        return sent.length === 1 ? new Response("busy", { status: 429 }) : success();
      } });
    expect((await router.complete(request("model/alias"))).text).toBe("ok");
    expect(sent).toEqual(["Bearer key-b Y", "Bearer key-d Y"]);
  });

  it("rejects denied pools before scheduling or fetching, even with stale key strings or infinite retry", async () => {
    const scheduler = new DispatchScheduler();
    const acquire = vi.spyOn(scheduler, "acquire");
    const pool = new AccountPool({ scheduler, endpoints: [endpoint("future"), endpoint("none", { apiKeyEntries: [] })],
      groups: [
        { id: "blocked", endpointIds: ["future"], strategy: "sequential" },
        { id: "nested", endpointIds: ["group/blocked"], strategy: "sequential" },
      ] });
    const fetch = vi.fn(async () => success());
    const router = new SmartRouter({ pool, fetch, retryPolicy: { mode: "infinite" } });
    for (const target of ["model/future", "auto/future", "group/blocked", "group/nested", "model/none"]) {
      const { error } = await router.complete(request(target));
      expect(error).toMatchObject({ code: "NO_ELIGIBLE_KEY", retryable: false });
      expect(error?.message).toContain(target === "model/none" ? "none" : "future");
      expect(error?.message).toContain("Allowed models");
      expect(error?.message).not.toMatch(/key-a|key-b|stale/);
    }
    expect(pool.getHealth("future")).toMatchObject({ status: "disabled", totalKeyCount: 0, totalRequests: 0 });
    expect(await pool.acquireDispatch("future")).toBeNull();
    expect(acquire).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("skips a blocked group member before spending the sole attempt", async () => {
    const pool = new AccountPool({ endpoints: [endpoint("future"), endpoint("Y")], groups: [
      { id: "mixed", endpointIds: ["future", "Y"], strategy: "sequential", maxFailoverAttempts: 1 },
    ] });
    const fetch = vi.fn(async () => success());
    expect((await new SmartRouter({ pool, fetch }).complete(request("group/mixed"))).text).toBe("ok");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(pool.getHealth("Y")?.totalRequests).toBe(1);
  });

  it("shares five slots across X and Y while enforcing Y's own limit", async () => {
    const scheduler = new DispatchScheduler();
    const pool = new AccountPool({ scheduler, endpoints: [endpoint("X"), endpoint("Y", { maxConcurrency: 2 })] });
    const slots = await Promise.all(Array.from({ length: 5 }, () => pool.acquireDispatch("X")));
    expect(slots.map((lease) => lease?.apiKey)).toEqual([primary.key, primary.key, shared.key, shared.key, shared.key]);
    const y1 = await pool.acquireDispatch("Y");
    const y2 = await pool.acquireDispatch("Y");
    expect(scheduler.activity("Y", shared.id, Date.now())).toMatchObject({ inflight: 5, endpointInflight: 2 });
    const take = vi.fn();
    const queuedX = pool.acquireDispatch("X").then((lease) => { take("X"); return lease; });
    const queuedY = pool.acquireDispatch("Y").then((lease) => { take("Y"); return lease; });
    await Promise.resolve();
    expect(take).not.toHaveBeenCalled();
    slots[2]!.release();
    const x = await queuedX;
    expect(x?.apiKey).toBe(shared.key);
    expect(take.mock.calls).toEqual([["X"]]);
    x!.release();
    await Promise.resolve();
    expect(take.mock.calls).toEqual([["X"]]);
    y1!.release();
    const y = await queuedY;
    expect(y?.apiKey).toBe(shared.key);
    y!.release();
    y2!.release();
    for (const lease of slots) lease!.release();
  });
});
