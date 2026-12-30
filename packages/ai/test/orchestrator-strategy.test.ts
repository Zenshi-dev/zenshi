import { describe, expect, it } from "vitest";
import { AccountPool, SmartRouter, userMessage } from "../src/index.js";

describe("Dual-model Orchestrator routing strategy", () => {
  it("routes planning/complex turns to planner and subagent/simple turns to executor with automatic failover order", () => {
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-planner",
          label: "Flagship Planner",
          dialect: "openai-chat",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: "flagship-model",
          tier: "flagship",
          priority: 1,
          enabled: true,
        },
        {
          id: "ep-executor",
          label: "Fast Executor",
          dialect: "openai-chat",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: "fast-model",
          tier: "fast",
          priority: 2,
          enabled: true,
        },
      ],
      groups: [
        {
          id: "group/orchestrator",
          strategy: "orchestrator",
          endpointIds: ["ep-planner", "ep-executor"],
          orchestratorEndpointId: "ep-planner",
          executorEndpointId: "ep-executor",
        },
      ],
    });
    const router = new SmartRouter({ pool });

    // Complex architectural turn -> planner first, executor fallback
    const complexPlan = router.peekRoute({
      model: "group/orchestrator",
      messages: [
        userMessage(
          "Refactor packages/core/src/loop.ts and packages/ai/src/router/client.ts to fix a concurrency race condition and optimize architecture.",
        ),
      ],
      tools: [
        { name: "read", description: "read", inputSchema: { type: "object" } },
        { name: "edit", description: "edit", inputSchema: { type: "object" } },
        { name: "bash", description: "bash", inputSchema: { type: "object" } },
      ],
    });
    expect(complexPlan.candidates.map((c) => c.id)).toEqual(["ep-planner", "ep-executor"]);
    expect(complexPlan.selectionReason).toContain("orchestrator:planner");
    expect(complexPlan.decisionSteps.join(" ")).toContain("planner ep-planner");

    // Subagent execution turn -> executor first, planner fallback
    const subagentPlan = router.peekRoute({
      model: "group/orchestrator",
      messages: [userMessage("Run quick verification check.")],
      metadata: { isSubagent: "true" },
    });
    expect(subagentPlan.candidates.map((c) => c.id)).toEqual(["ep-executor", "ep-planner"]);
    expect(subagentPlan.selectionReason).toContain("orchestrator:executor");
    expect(subagentPlan.decisionSteps.join(" ")).toContain("executor ep-executor");

    // Simple greeting turn -> executor first
    const simplePlan = router.peekRoute({
      model: "group/orchestrator",
      messages: [userMessage("ok")],
    });
    expect(simplePlan.candidates.map((c) => c.id)).toEqual(["ep-executor", "ep-planner"]);
  });

  it("auto-pairs flagship/fast tiers when explicit ids are omitted and falls back gracefully with one endpoint", () => {
    const dualPool = new AccountPool({
      endpoints: [
        {
          id: "ep-fast",
          dialect: "openai-chat",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: "fast-worker",
          tier: "fast",
          priority: 1,
          enabled: true,
        },
        {
          id: "ep-flagship",
          dialect: "openai-chat",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: "flagship-lead",
          tier: "flagship",
          priority: 2,
          enabled: true,
        },
      ],
      groups: [
        {
          id: "group/orchestrator",
          strategy: "orchestrator",
          endpointIds: ["ep-fast", "ep-flagship"],
        },
      ],
    });
    const dualRouter = new SmartRouter({ pool: dualPool });
    const plan = dualRouter.peekRoute({
      model: "group/orchestrator",
      messages: [userMessage("Design a migration plan")],
      metadata: { role: "orchestrator" },
    });
    expect(plan.candidates.map((c) => c.id)).toEqual(["ep-flagship", "ep-fast"]);

    const singlePool = new AccountPool({
      endpoints: [
        {
          id: "ep-only",
          dialect: "openai-chat",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: "only-model",
          tier: "balanced",
          enabled: true,
        },
      ],
      groups: [
        {
          id: "group/orchestrator",
          strategy: "orchestrator",
          endpointIds: ["ep-only"],
        },
      ],
    });
    const singleRouter = new SmartRouter({ pool: singlePool });
    const singlePlan = singleRouter.peekRoute({
      model: "group/orchestrator",
      messages: [userMessage("hello")],
    });
    expect(singlePlan.candidates.map((c) => c.id)).toEqual(["ep-only"]);
  });

  it("normalizes desktop tier aliases (reasoning -> flagship, standard -> balanced) without NaN sort drift", () => {
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-std",
          dialect: "openai-chat",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: "std-model",
          tier: "standard" as unknown as "balanced",
          priority: 1,
          enabled: true,
        },
        {
          id: "ep-reason",
          dialect: "openai-chat",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: "reason-model",
          tier: "reasoning" as unknown as "flagship",
          priority: 2,
          enabled: true,
        },
      ],
      groups: [
        {
          id: "group/orchestrator",
          strategy: "orchestrator",
          endpointIds: ["ep-std", "ep-reason"],
        },
      ],
    });
    const router = new SmartRouter({ pool });
    const plan = router.peekRoute({
      model: "group/orchestrator",
      messages: [userMessage("Plan the distributed locking design")],
      metadata: { role: "planner" },
    });
    expect(plan.candidates.map((c) => c.id)).toEqual(["ep-reason", "ep-std"]);
  });
});
