import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createTokenUsage, type GenerationRequest, type ModelEndpoint } from "@zenshi/ai";
import type { StreamGeneratorFn } from "@zenshi/core";
import { createAgentSession, type CreateAgentSessionOptions } from "../src/sdk.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

function call(name: string, args: Record<string, unknown> = {}, id = name) {
  return { type: "tool_call_end" as const, name, id, arguments: args, argumentsJson: JSON.stringify(args) };
}

function endpoint(id: string, contextWindow: number): ModelEndpoint {
  return { id, model: `mock-${id}`, contextWindow, dialect: "openai-chat", baseUrl: "https://mock.invalid" };
}

function lastTool(req: GenerationRequest) {
  const part = req.messages.at(-1)?.content[0];
  return part?.type === "tool_result" ? part : undefined;
}

async function setup(options: CreateAgentSessionOptions = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "zenshi-context-160-"));
  const requests: GenerationRequest[] = [];
  const streamFn: StreamGeneratorFn = async function* (req) {
    requests.push(req);
    const last = lastTool(req);
    if (last?.name === "context_status") {
      yield { type: "text_delta", text: "Done" };
      yield { type: "done", stopReason: "end_turn" };
      return;
    }
    const visible = req.tools?.some((tool) => tool.name === "context_status");
    yield visible ? call("context_status", {}, `status-${requests.length}`) : call("tool_search", { query: "context_status" });
    yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 765_432, output: 123 }) };
  };
  const handle = await createAgentSession({
    cwd, homeDir: cwd, model: "mock", streamFn, maxTurns: 5, autoCompact: false,
    autoMemory: false, enableSkills: false, enableLocalPlugins: false, enableLifecycleHooks: false,
    enableWebTools: false, enableMcpTools: false, enableSearchTools: false, ...options,
  });
  cleanup.push(async () => {
    await handle.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const totals: number[] = [];
  const statuses: Array<{ estimated: boolean; totalTokens: number; windowTokens: number | null;
    remainingTokens: number | null; percentUsed: number | null }> = [];
  handle.subscribe((event) => {
    if (event.type === "tool_execution_start" && event.name === "context_status") {
      totals.push(handle.getContextBreakdown().totalTokens);
    }
    if (event.type === "tool_execution_end" && event.name === "context_status") {
      expect(event.result.isError, event.result.content).toBe(false);
      statuses.push(JSON.parse(event.result.content));
    }
  });
  return { handle, requests, statuses, totals };
}

it("#160 discovers a read-only snapshot on demand and counts only active schemas and the current branch", async () => {
  const onApprovalRequest = vi.fn();
  const summarizer = vi.fn(() => "summary");
  const { handle, requests, statuses, totals } = await setup({
    contextWindow: 128_000, reserveTokens: 20_000, enableKnowledgeTools: true,
    approvalPolicy: "read-only", onApprovalRequest, compactionSummarizer: summarizer,
  });
  const prefix = handle.agent.stablePrefix;
  await handle.prompt("Check before reading the log.");
  expect(requests[0]?.tools?.find((tool) => tool.name === "tool_search")?.description).toContain("context_status");
  expect(requests[0]?.tools?.map((tool) => tool.name)).not.toContain("context_status");
  expect(requests[1]?.tools?.map((tool) => tool.name)).toContain("context_status");
  expect(handle.agent.stablePrefix).toBe(prefix);
  const total = totals[0]!;
  expect(total).toBeGreaterThan(prefix.estimatedTokens);
  expect(total).toBeLessThan(20_000);
  expect(statuses).toEqual([{
    estimated: true, totalTokens: total, windowTokens: 128_000,
    remainingTokens: 128_000 - total, percentUsed: Number((total * 100 / 128_000).toFixed(2)),
  }]);
  expect(handle.agent.getStats().usage.input).toBeGreaterThan(700_000);
  expect(onApprovalRequest).not.toHaveBeenCalled();
  expect(summarizer).not.toHaveBeenCalled();
});

it("#160 excludes sibling branches, refreshes after compaction and isolates independent sessions", async () => {
  const first = await setup({ contextWindow: 64_000 });
  const second = await setup({ contextWindow: 16_000 });
  await first.handle.prompt("large log ".repeat(5_000));
  const largeLeaf = first.handle.session.getLeafId();
  first.handle.fork(null);
  await Promise.all([first.handle.prompt("short"), second.handle.prompt("short")]);
  expect(first.statuses[0]!.totalTokens).toBeGreaterThan(first.statuses[1]!.totalTokens + 8_000);
  expect(first.statuses[1]!.windowTokens).toBe(64_000);
  expect(second.statuses[0]!.windowTokens).toBe(16_000);
  expect(second.statuses[0]!.totalTokens).toBeLessThan(3_000);
  first.handle.fork(largeLeaf);
  const entry = await first.handle.compact({ allowFullCompaction: true, keepRecentTokens: 0, summarizer: () => "brief" });
  expect(entry).not.toBeNull();
  await first.handle.prompt("after");
  expect(first.statuses[2]!.totalTokens).toBeLessThan(first.statuses[0]!.totalTokens - 8_000);
  expect(first.statuses.map((status) => status.totalTokens)).toEqual(first.totals);
});

it("#160 follows selected endpoints, model switches and unknown limits without reporting a policy default", async () => {
  const { handle, statuses } = await setup({
    model: "model/large", endpoints: [endpoint("large", 128_000), endpoint("small", 32_000)],
  });
  await handle.prompt("one");
  await handle.setModel("model/small");
  await handle.prompt("two");
  await handle.setModel("unknown-local");
  await handle.prompt("three");
  expect(statuses.map((status) => status.windowTokens)).toEqual([128_000, 32_000, null]);
  expect(statuses[2]).toMatchObject({ estimated: true, remainingTokens: null, percentUsed: null });
  expect(statuses[2]!.totalTokens).toBeGreaterThan(0);
});

it("#160 leaves an ambiguous group unknown until the caller's route is known", async () => {
  const { handle, statuses } = await setup({
    group: "group/pool", endpoints: [endpoint("a", 128_000), endpoint("b", 48_000)],
  });
  await handle.prompt("check without a route event");
  expect(statuses[0]).toMatchObject({ windowTokens: null, remainingTokens: null, percentUsed: null });
  await handle.reconfigureRouter({
    endpoints: [endpoint("a", 64_000)],
    groups: [{ id: "group/pool", strategy: "sequential", endpointIds: ["a"] }],
  });
  await handle.prompt("check after route update");
  expect(statuses[1]?.windowTokens).toBe(64_000);
});

it("#160 uses the step's successful route even when a different endpoint leads the group", async () => {
  const { handle, statuses } = await setup({
    group: "group/primary", endpoints: [endpoint("a", 128_000), endpoint("b", 48_000)],
    streamFn: async function* (req) {
      if (lastTool(req)) {
        yield { type: "done", stopReason: "end_turn" };
        return;
      }
      for (const [attempt, nodeId] of ["a", "b"].entries()) {
        yield { type: "route_selected", reqId: "request", nodeId, model: `mock-${nodeId}`,
          dialect: "openai-chat", attempt, timestamp: 1 };
      }
      yield call("context_status");
      yield { type: "done", stopReason: "tool_use" };
    },
  });
  await handle.prompt("inspect");
  expect(statuses[0]?.windowTokens).toBe(48_000);
});

it("#160 gives children and swarm workers their own branch and model even with a coordinator override", async () => {
  const snapshots = new Map<string, { totalTokens: number; windowTokens: number }>();
  const visible = new Set<string>();
  let finishWorker!: () => void;
  const workerDone = new Promise<void>((resolve) => { finishWorker = resolve; });
  const { handle } = await setup({
    enableOrchestrationTools: true, model: "model/main", contextWindow: 96_000,
    endpoints: [endpoint("main", 128_000), endpoint("child", 32_000), endpoint("worker", 48_000)],
    onSubagentUpdate: (snapshot) => {
      if (snapshot.id.startsWith("swarm_") && ["done", "error"].includes(snapshot.status)) finishWorker();
    },
    streamFn: async function* (req) {
      const role = req.routingRole;
      const result = lastTool(req);
      if (role === "subagent" || role === "worker") {
        if (!result) {
          if (req.tools?.some((tool) => tool.name === "context_status")) visible.add(role);
          yield call("context_status");
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        snapshots.set(role, JSON.parse(String(result.content)));
      } else if (!result) {
        yield call("invoke_subagent", { typeName: "explore", role: "inspect", prompt: "short", model: "model/child" });
        yield call("swarm", { action: "add", name: "reader", brief: "data ".repeat(4_000), model: "model/worker", workspace: "inherit" });
        yield { type: "done", stopReason: "tool_use" };
        return;
      }
      yield { type: "text_delta", text: "Done" };
      yield { type: "done", stopReason: "end_turn" };
    },
  });
  await handle.prompt("subagent and swarm " + "long coordinator context ".repeat(3_000));
  await workerDone;
  expect(visible).toEqual(new Set(["subagent", "worker"]));
  expect(snapshots.get("subagent")?.windowTokens).toBe(32_000);
  expect(snapshots.get("worker")?.windowTokens).toBe(48_000);
  expect(snapshots.get("subagent")!.totalTokens).toBeLessThan(3_000);
  expect(snapshots.get("worker")!.totalTokens).toBeGreaterThan(snapshots.get("subagent")!.totalTokens + 2_000);
  expect(snapshots.get("worker")!.totalTokens).toBeLessThan(handle.getContextBreakdown().totalTokens);
});
