import { describe, expect, it } from "vitest";
import { userMessage } from "../src/ir.js";
import {
  AccountPool,
  SmartRouter,
  UnrecognizedModelError,
  type ModelEndpoint,
} from "../src/router/index.js";

function makeEndpoint(overrides: Partial<ModelEndpoint> & { id: string }): ModelEndpoint {
  return {
    dialect: "openai-chat",
    baseUrl: `http://mock.local/${overrides.id}`,
    model: `model-${overrides.id}`,
    ...overrides,
  };
}

function makeTestRouter(): SmartRouter {
  const pool = new AccountPool({
    endpoints: [
      makeEndpoint({ id: "ep-fast", model: "alpha-fast", priority: 1 }),
      makeEndpoint({ id: "ep-pro", model: "beta-pro", priority: 2 }),
      makeEndpoint({ id: "ep-off", model: "gamma-off", enabled: false, priority: 3 }),
    ],
    groups: [
      {
        id: "group/default",
        strategy: "sequential",
        endpointIds: ["ep-fast", "ep-pro"],
      },
      {
        id: "group/worker",
        strategy: "sequential",
        endpointIds: ["ep-pro"],
      },
    ],
  });

  return new SmartRouter({
    pool,
    defaultGroupId: "group/default",
  });
}

describe("Issue #118: SmartRouter strictModelMatch", () => {
  it("preserves default fallback behavior when strictModelMatch is omitted or false", () => {
    const router = makeTestRouter();
    const plan = router.peekRoute({
      model: "does-not-exist",
      messages: [userMessage("hi")],
    });
    expect(plan.groupId).toBe("group/default");
    expect(plan.selectionReason).toContain("fallback:does-not-exist");

    const explicitFalsePlan = router.peekRoute(
      { model: "does-not-exist", messages: [userMessage("hi")] },
      { strictModelMatch: false },
    );
    expect(explicitFalsePlan.groupId).toBe("group/default");
  });

  it("matches valid group ID, direct endpoint ID, model/<id>, and non-empty auto/<model> in strict mode", () => {
    const router = makeTestRouter();

    const byGroup = router.resolveExplicitModelReference("group/worker");
    expect(byGroup.groupId).toBe("group/worker");
    expect(byGroup.candidates.map((ep) => ep.id)).toEqual(["ep-pro"]);

    const byEndpoint = router.resolveExplicitModelReference("ep-pro");
    expect(byEndpoint.strategy).toBe("direct");
    expect(byEndpoint.candidates.map((ep) => ep.id)).toEqual(["ep-pro"]);

    const byPrefixedEndpoint = router.resolveExplicitModelReference("model/ep-fast");
    expect(byPrefixedEndpoint.strategy).toBe("direct");
    expect(byPrefixedEndpoint.candidates.map((ep) => ep.id)).toEqual(["ep-fast"]);

    const byAuto = router.resolveExplicitModelReference("auto/beta-pro");
    expect(byAuto.groupId).toBe("auto/beta-pro");
    expect(byAuto.candidates.map((ep) => ep.id)).toEqual(["ep-pro"]);

    expect(router.hasModelReference("group/worker")).toBe(true);
    expect(router.hasModelReference("ep-fast")).toBe(true);
    expect(router.hasModelReference("model/ep-pro")).toBe(true);
    expect(router.hasModelReference("auto/alpha-fast")).toBe(true);
    expect(router.hasModelReference("ep-off")).toBe(false);
    expect(router.hasModelReference("auto/gamma-off")).toBe(false);
    expect(router.hasModelReference("auto/unknown-model")).toBe(false);
    expect(router.hasModelReference("nonexistent")).toBe(false);
  });

  it("throws UnrecognizedModelError with valid references instead of falling back in strict mode", () => {
    const router = makeTestRouter();

    const runStrictThrow = (model: string): UnrecognizedModelError => {
      try {
        router.peekRoute(
          { model, messages: [userMessage("hi")] },
          { strictModelMatch: true },
        );
      } catch (err) {
        if (err instanceof UnrecognizedModelError) return err;
        throw err;
      }
      throw new Error(`Expected UnrecognizedModelError for "${model}"`);
    };

    const err = runStrictThrow("typo-model-id");
    expect(err.requestedModel).toBe("typo-model-id");
    expect(err.validReferences.groupIds).toEqual(["group/default", "group/worker"]);
    expect(err.validReferences.endpointIds).toEqual(["ep-fast", "ep-pro"]);
    expect(err.validReferences.autoModels).toEqual(["alpha-fast", "beta-pro"]);
    expect(err.message).toContain("typo-model-id");
    expect(err.message).toContain("group/default");
    expect(err.message).toContain("ep-fast");
    expect(err.message).toContain("auto/beta-pro");

    expect(() =>
      router.stream(
        { model: "auto/missing", messages: [userMessage("hi")] },
        { strictModelMatch: true },
      ),
    ).toThrow(UnrecognizedModelError);

    expect(() =>
      router.stream(
        { model: "ep-off", messages: [userMessage("hi")] },
        { strictModelMatch: true },
      ),
    ).toThrow(UnrecognizedModelError);

    expect(() => router.resolveExplicitModelReference("   ")).toThrow(UnrecognizedModelError);
  });

  it("exposes listValidModelReferences excluding disabled endpoints", () => {
    const router = makeTestRouter();
    expect(router.listValidModelReferences()).toEqual({
      groupIds: ["group/default", "group/worker"],
      endpointIds: ["ep-fast", "ep-pro"],
      autoModels: ["alpha-fast", "beta-pro"],
    });
  });
});
