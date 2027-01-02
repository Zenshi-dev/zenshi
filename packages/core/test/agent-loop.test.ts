import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTokenUsage,
  type GenerationRequest,
  type StreamEvent,
} from "@zenshi/ai";
import { buildSessionContext, SessionStore } from "@zenshi/session";
import {
  createLlmCompactionSummarizer,
  readTool,
  STRUCTURED_COMPACTION_SYSTEM_PROMPT,
  ZenshiAgent,
  type AgentEvent,
  type CoreTool,
  type StreamGeneratorFn,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-agent-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createScriptedStream(
  turns: readonly ((req: GenerationRequest, callIndex: number) => readonly StreamEvent[])[],
): { streamFn: StreamGeneratorFn; requests: GenerationRequest[] } {
  const requests: GenerationRequest[] = [];
  let idx = 0;

  const streamFn: StreamGeneratorFn = async function* (req) {
    const current = idx;
    idx += 1;
    requests.push(req);
    const factory = turns[current];
    if (!factory) {
      yield { type: "text_delta", text: "(no scripted turn)" };
      yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 10, output: 4 }) };
      return;
    }
    const events = factory(req, current);
    for (const ev of events) {
      yield ev;
    }
  };

  return { streamFn, requests };
}

describe("ZenshiAgent core loop invariants", () => {
  it("executes multi-turn tools with byte-identical prompt prefix and zero hidden LLM calls", async () => {
    const cwd = makeWorkDir();
    const { streamFn, requests } = createScriptedStream([
      () => [
        { type: "tool_call_start", id: "tc-1", name: "write" },
        {
          type: "tool_call_end",
          id: "tc-1",
          name: "write",
          argumentsJson: JSON.stringify({ path: "hello.txt", content: "v1\n" }),
          arguments: { path: "hello.txt", content: "v1\n" },
        },
        {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 200, output: 30, cacheWrite: 180 }),
        },
      ],
      () => [
        { type: "tool_call_start", id: "tc-2", name: "edit" },
        {
          type: "tool_call_end",
          id: "tc-2",
          name: "edit",
          argumentsJson: JSON.stringify({ path: "hello.txt", oldText: "v1", newText: "v2" }),
          arguments: { path: "hello.txt", oldText: "v1", newText: "v2" },
        },
        {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 230, output: 25, cacheRead: 180 }),
        },
      ],
      () => [
        { type: "text_delta", text: "Updated hello.txt to v2." },
        {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 280, output: 12, cacheRead: 220 }),
        },
      ],
    ]);

    const agent = new ZenshiAgent({ cwd, model: "mock/model", streamFn });
    const summary = await agent.prompt("Create and update hello.txt");

    // Zero hidden LLM calls: strictly 3 calls for 3 turns
    expect(requests).toHaveLength(3);
    expect(summary.turns).toBe(3);
    expect(summary.toolCalls).toBe(2);
    expect(summary.finalText).toBe("Updated hello.txt to v2.");
    // Total input = 200 + 230 + 280 = 710, total cacheRead = 0 + 180 + 220 = 400
    expect(summary.cacheHitRatio).toBe(Number((400 / 710).toFixed(4)));
    expect(agent.getStats().cacheHitRatio).toBe(Number((400 / 710).toFixed(4)));
    expect(fs.readFileSync(path.join(cwd, "hello.txt"), "utf8")).toBe("v2\n");

    // Prefix stability: system prompt + tool definitions MUST be byte-identical across every turn
    const prefix0 = JSON.stringify({ system: requests[0]!.system, tools: requests[0]!.tools });
    const prefix1 = JSON.stringify({ system: requests[1]!.system, tools: requests[1]!.tools });
    const prefix2 = JSON.stringify({ system: requests[2]!.system, tools: requests[2]!.tools });
    expect(prefix1).toBe(prefix0);
    expect(prefix2).toBe(prefix0);

    // Explicit KV cache control markers attached
    expect(Array.isArray(requests[0]!.system)).toBe(true);
    const sysBlocks = requests[0]!.system as readonly { cacheControl?: { type: string } }[];
    expect(sysBlocks[0]?.cacheControl).toEqual({ type: "ephemeral" });
    expect(requests[0]!.tools?.at(-1)?.cacheControl).toEqual({ type: "ephemeral" });
  });

  it("interrupts at active tool boundary on steer(), skips remaining queued tools, and injects immediately", async () => {
    const cwd = makeWorkDir();
    const executedTools: string[] = [];

    const probeTool: CoreTool<{ label: string }> = {
      schema: {
        name: "probe",
        description: "Test tool recording execution order.",
        parameters: {
          type: "object",
          properties: { label: { type: "string" } },
          required: ["label"],
          additionalProperties: false,
        },
      },
      async execute(args) {
        executedTools.push(args.label);
        if (args.label === "first") {
          agent.steer("Stop running remaining probes and summarize now.");
        }
        return { content: `ran ${args.label}`, isError: false };
      },
    };

    const { streamFn, requests } = createScriptedStream([
      () => [
        { type: "tool_call_end", id: "p1", name: "probe", argumentsJson: '{"label":"first"}', arguments: { label: "first" } },
        { type: "tool_call_end", id: "p2", name: "probe", argumentsJson: '{"label":"second"}', arguments: { label: "second" } },
        { type: "tool_call_end", id: "p3", name: "probe", argumentsJson: '{"label":"third"}', arguments: { label: "third" } },
        { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 50, output: 20 }) },
      ],
      () => [
        { type: "text_delta", text: "Steered summary complete." },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 90, output: 10 }) },
      ],
    ]);

    const agent = new ZenshiAgent({
      cwd,
      model: "mock/model",
      streamFn,
      extraTools: [probeTool],
    });

    const events: AgentEvent[] = [];
    agent.subscribe((e) => {
      events.push(e);
    });

    const summary = await agent.prompt("Run all three probes");

    // Only the first tool executed; second & third were skipped!
    expect(executedTools).toEqual(["first"]);
    const skipped = events.filter((e) => e.type === "tool_skipped");
    expect(skipped).toHaveLength(2);
    expect(events.some((e) => e.type === "steering_injected")).toBe(true);
    expect(summary.finalText).toBe("Steered summary complete.");

    // Protocol integrity: every tool_call (p1, p2, p3) STILL has a matching tool_result in Turn 2!
    const turn2Messages = requests[1]!.messages;
    const toolResultIds = turn2Messages
      .filter((m) => m.role === "tool")
      .flatMap((m) => m.content)
      .filter((p) => p.type === "tool_result")
      .map((p) => p.toolCallId);
    expect(toolResultIds).toEqual(["p1", "p2", "p3"]);

    // Steering user message was injected at the tail of Turn 2 messages
    const lastMsg = turn2Messages.at(-1);
    expect(lastMsg?.role).toBe("user");
    expect(JSON.stringify(lastMsg?.content)).toContain("Stop running remaining probes");
  });

  it("queues followUp() until the active run settles, then runs the follow-up turn automatically", async () => {
    const cwd = makeWorkDir();
    const order: string[] = [];

    const { streamFn } = createScriptedStream([
      () => {
        order.push("turn1-model");
        // Queue followUp while first turn is running
        agent.followUp("Follow-up check");
        return [
          { type: "tool_call_end", id: "w1", name: "write", argumentsJson: '{"path":"a.txt","content":"ok"}', arguments: { path: "a.txt", content: "ok" } },
          { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 40, output: 15 }) },
        ];
      },
      () => {
        order.push("turn1-final");
        return [
          { type: "text_delta", text: "First task done." },
          { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 60, output: 10 }) },
        ];
      },
      () => {
        order.push("turn2-followup");
        return [
          { type: "text_delta", text: "Follow-up task done." },
          { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 80, output: 12 }) },
        ];
      },
    ]);

    const agent = new ZenshiAgent({ cwd, model: "mock/model", streamFn });
    const events: AgentEvent[] = [];
    agent.subscribe((e) => {
      events.push(e);
    });

    const summary = await agent.prompt("Initial task");

    expect(order).toEqual(["turn1-model", "turn1-final", "turn2-followup"]);
    expect(events.some((e) => e.type === "followup_started")).toBe(true);
    expect(summary.turns).toBe(3);
    expect(summary.finalText).toBe("Follow-up task done.");
  });

  it("refuses tool execution when stopReason is max_tokens so truncated calls never mutate files", async () => {
    const cwd = makeWorkDir();
    const { streamFn } = createScriptedStream([
      () => [
        {
          type: "tool_call_end",
          id: "trunc-1",
          name: "write",
          argumentsJson: '{"path":"danger.txt","content":"half-written',
          arguments: { path: "danger.txt", content: "half-written" },
        },
        { type: "done", stopReason: "max_tokens", usage: createTokenUsage({ input: 50, output: 100 }) },
      ],
      () => [
        { type: "text_delta", text: "Retried cleanly without truncated write." },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 80, output: 15 }) },
      ],
    ]);

    const agent = new ZenshiAgent({ cwd, model: "mock/model", streamFn });
    const summary = await agent.prompt("Write danger.txt");

    expect(fs.existsSync(path.join(cwd, "danger.txt"))).toBe(false);
    expect(summary.turns).toBe(2);
    expect(summary.toolCalls).toBe(0);
    expect(summary.finalText).toBe("Retried cleanly without truncated write.");
  });

  it("supports pluggable ToolGuard hooks (beforeToolCall deny/modify and afterToolCall)", async () => {
    const cwd = makeWorkDir();
    const { streamFn } = createScriptedStream([
      () => [
        {
          type: "tool_call_end",
          id: "g1",
          name: "write",
          argumentsJson: '{"path":"blocked.txt","content":"secret"}',
          arguments: { path: "blocked.txt", content: "secret" },
        },
        {
          type: "tool_call_end",
          id: "g2",
          name: "write",
          argumentsJson: '{"path":"allowed.txt","content":"raw"}',
          arguments: { path: "allowed.txt", content: "raw" },
        },
        { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 30, output: 20 }) },
      ],
      () => [
        { type: "text_delta", text: "Handled guard outcomes." },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 50, output: 10 }) },
      ],
    ]);

    let afterObserved = false;
    const agent = new ZenshiAgent({
      cwd,
      model: "mock/model",
      streamFn,
      toolGuard: {
        name: "test-guard",
        beforeToolCall(ctx) {
          if (ctx.args["path"] === "blocked.txt") {
            return { action: "deny", reason: "Policy denied blocked.txt" };
          }
          if (ctx.args["path"] === "allowed.txt") {
            return {
              action: "modify",
              modifiedArgs: { path: "allowed.txt", content: "sanitized" },
            };
          }
          return { action: "allow" };
        },
        afterToolCall(ctx) {
          afterObserved = true;
          return { ...ctx.result, content: `${ctx.result.content} [audited]` };
        },
      },
    });

    await agent.prompt("Write two files");
    expect(fs.existsSync(path.join(cwd, "blocked.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(cwd, "allowed.txt"), "utf8")).toBe("sanitized");
    expect(afterObserved).toBe(true);
  });

  it.each([true, false])("#221 honors autoCompact=%s at the threshold and keeps the summarizer non-cacheable", async (autoCompact) => {
    const cwd = makeWorkDir();
    const session = SessionStore.inMemory({ cwd });

    // Seed enough conversation entries to exceed a small test context window
    for (let i = 0; i < 6; i += 1) {
      await session.appendMessage({
        role: "user",
        content: [{ type: "text", text: `User turn ${i}: ${"detailed code context ".repeat(30)}` }],
      });
      await session.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: `Assistant turn ${i}: ${"analysis output ".repeat(30)}` }],
      });
    }

    const summarizerRequests: GenerationRequest[] = [];
    const summarizerStream: StreamGeneratorFn = async function* (req) {
      summarizerRequests.push(req);
      yield { type: "text_delta", text: "Concise compacted summary of turns 0..4." };
      yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 200, output: 20 }) };
    };

    const { streamFn } = createScriptedStream([
      () => [
        { type: "text_delta", text: "Continuing after compaction." },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 100, output: 10 }) },
      ],
    ]);

    const agent = new ZenshiAgent({
      cwd,
      model: "mock/model",
      session,
      streamFn,
      contextWindow: 1500,
      reserveTokens: 400,
      keepRecentTokens: 250,
      autoCompact,
      compactionSummarizer: createLlmCompactionSummarizer(summarizerStream, "mock/fast"),
    });

    const events: AgentEvent[] = [];
    agent.subscribe((e) => {
      events.push(e);
    });

    const result = await agent.prompt("Continue work");
    expect(result.finalText).toBe("Continuing after compaction.");
    if (!autoCompact) {
      expect(events.some((e) => e.type === "compaction" || e.type === "compaction_start")).toBe(false);
      expect(summarizerRequests).toHaveLength(0);
      expect(buildSessionContext(session).activeCompaction).toBeNull();
      return;
    }
    expect(events.some((e) => e.type === "compaction")).toBe(true);
    expect(summarizerRequests).toHaveLength(1);
    expect(summarizerRequests[0]!.enablePromptCache).toBe(false);

    const ctx = buildSessionContext(session);
    expect(ctx.activeCompaction).not.toBeNull();
    expect(ctx.activeCompaction?.summary).toContain("Concise compacted summary");
    expect(ctx.activeCompaction?.preservedPrefixHash).toBe(agent.stablePrefix.prefixHash);
  });

  it("computes exact cacheHitRatio using total input tokens (1.0 for 1000/1000, 0.75 for 180/240)", async () => {
    const cwd = makeWorkDir();
    const { streamFn: fullHitStream } = createScriptedStream([
      () => [
        { type: "text_delta", text: "cached" },
        {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 1000, output: 10, cacheRead: 1000 }),
        },
      ],
    ]);
    const agent1 = new ZenshiAgent({ cwd, model: "mock/model", streamFn: fullHitStream });
    const s1 = await agent1.prompt("ping");
    expect(s1.cacheHitRatio).toBe(1);
    expect(agent1.getStats().cacheHitRatio).toBe(1);

    const { streamFn: partialHitStream } = createScriptedStream([
      () => [
        { type: "text_delta", text: "partial" },
        {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 240, output: 10, cacheRead: 180 }),
        },
      ],
    ]);
    const agent2 = new ZenshiAgent({ cwd, model: "mock/model", streamFn: partialHitStream });
    const s2 = await agent2.prompt("ping");
    expect(s2.cacheHitRatio).toBe(0.75);
    expect(agent2.getStats().cacheHitRatio).toBe(0.75);
  });

  describe("#215 parallel tool cap", () => {
    async function runReads(
      cap: number | undefined,
      count: number,
      scheduling: Pick<CoreTool, "concurrency" | "isConcurrencySafe"> = {},
    ) {
      const cwd = makeWorkDir();
      const calls = Array.from({ length: count }, (_, i) => {
        const args = { path: `${i}.txt` };
        fs.writeFileSync(path.join(cwd, args.path), `file ${i}`);
        return {
          type: "tool_call_end" as const, id: `read-${i}`, name: "read",
          argumentsJson: JSON.stringify(args), arguments: args,
        };
      });
      const { streamFn } = createScriptedStream([
        () => [...calls, { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 80, output: 30 }) }],
        () => [{ type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 120, output: 10 }) }],
      ]);

      // Start events fire during preparation. Count only the time spent inside execute().
      let active = 0;
      const inFlightAtStart: number[] = [];
      const completed = new Set<string>();
      const observedRead: CoreTool = {
        schema: readTool.schema,
        concurrency: readTool.concurrency,
        ...scheduling,
        async execute(args, ctx) {
          const file = String(args.path);
          inFlightAtStart.push(++active);
          try {
            const result = await readTool.execute({ path: file }, ctx);
            if (!result.isError) completed.add(file);
            return result;
          } finally {
            active -= 1;
          }
        },
      };
      const agent = new ZenshiAgent({
        cwd, model: "mock/model", streamFn, extraTools: [observedRead],
        ...(cap !== undefined ? { maxParallelToolConcurrency: cap } : {}),
      });
      await agent.prompt("Read the files independently");
      expect(completed.size).toBe(count);
      return inFlightAtStart;
    }

    it.each([
      { cap: undefined, count: 3, peak: 3 },
      { cap: 0, count: 3, peak: 3 },
      { cap: 1, count: 3, peak: 1 },
      { cap: 2, count: 3, peak: 2 },
      { cap: 3, count: 3, peak: 3 },
      { cap: 3, count: 4, peak: 3 },
      { cap: undefined, count: 11, peak: 10 },
      { cap: 0, count: 11, peak: 10 },
    ])("runs $count reads with cap $cap at a peak of $peak", async ({ cap, count, peak }) => {
      const inFlight = await runReads(cap, count);
      expect(Math.max(...inFlight)).toBe(peak);
    });

    it("keeps sequential tools exclusive at zero", async () => {
      expect(await runReads(0, 3, { concurrency: "sequential" })).toEqual([1, 1, 1]);
    });

    it("runs an unsafe invocation alone between two parallel batches at zero", async () => {
      const inFlight = await runReads(0, 5, { isConcurrencySafe: (args) => args.path !== "2.txt" });
      expect(inFlight).toEqual([1, 2, 1, 1, 2]);
    });
  });

  it("executes parallel-eligible tool batches concurrently via Promise.all while preserving source-order tool_results", async () => {
    const cwd = makeWorkDir();
    const activeSet = new Set<string>();
    let maxConcurrencyObserved = 0;

    const parallelProbe: CoreTool<{ id: string; delayMs: number }> = {
      schema: {
        name: "parallel_probe",
        description: "Concurrent probe tool.",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string" },
            delayMs: { type: "integer" },
          },
          required: ["id", "delayMs"],
          additionalProperties: false,
        },
      },
      concurrency: "parallel",
      async execute(args) {
        activeSet.add(args.id);
        maxConcurrencyObserved = Math.max(maxConcurrencyObserved, activeSet.size);
        await new Promise((r) => setTimeout(r, args.delayMs));
        activeSet.delete(args.id);
        return { content: `done:${args.id}`, isError: false };
      },
    };

    const { streamFn, requests } = createScriptedStream([
      () => [
        { type: "tool_call_end", id: "c1", name: "parallel_probe", argumentsJson: '{"id":"A","delayMs":60}', arguments: { id: "A", delayMs: 60 } },
        { type: "tool_call_end", id: "c2", name: "parallel_probe", argumentsJson: '{"id":"B","delayMs":15}', arguments: { id: "B", delayMs: 15 } },
        { type: "tool_call_end", id: "c3", name: "parallel_probe", argumentsJson: '{"id":"C","delayMs":30}', arguments: { id: "C", delayMs: 30 } },
        { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 80, output: 30 }) },
      ],
      () => [
        { type: "text_delta", text: "All three parallel probes finished." },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 120, output: 10 }) },
      ],
    ]);

    const agent = new ZenshiAgent({
      cwd,
      model: "mock/model",
      streamFn,
      extraTools: [parallelProbe],
    });
    await agent.prompt("Run concurrent probes");

    expect(maxConcurrencyObserved).toBe(3);
    const turn2ToolIds = requests[1]!.messages
      .filter((m) => m.role === "tool")
      .flatMap((m) => m.content)
      .filter((p) => p.type === "tool_result")
      .map((p) => p.toolCallId);
    // Even though B finished before C and A, tool_results commit in exact source order!
    expect(turn2ToolIds).toEqual(["c1", "c2", "c3"]);
  });

  it("uses 9-section <analysis>+<summary> compaction and recovers from prompt-too-long overflow without leaking error events", async () => {
    expect(STRUCTURED_COMPACTION_SYSTEM_PROMPT).toContain("## 1. Primary Request and Intent");
    expect(STRUCTURED_COMPACTION_SYSTEM_PROMPT).toContain("## 6. All User Messages");
    expect(STRUCTURED_COMPACTION_SYSTEM_PROMPT).toContain("## 9. Next Immediate Step");

    const cwd = makeWorkDir();
    const session = SessionStore.inMemory({ cwd });
    for (let i = 0; i < 4; i += 1) {
      await session.appendMessage({
        role: "user",
        content: [{ type: "text", text: `Request ${i}: ${"context payload ".repeat(35)}` }],
      });
      await session.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: `Response ${i}: ${"implementation ".repeat(35)}` }],
      });
    }

    const summarizerStream: StreamGeneratorFn = async function* () {
      yield {
        type: "text_delta",
        text: "<analysis>Private scratchpad thoughts</analysis><summary>## 1. Primary Request and Intent\nRecovered cleanly.</summary>",
      };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 120, output: 30 }),
      };
    };

    const { streamFn } = createScriptedStream([
      () => [
        {
          type: "error",
          error: {
            code: "INVALID_REQUEST",
            message: "prompt is too long: 210000 tokens > 200000 maximum",
            retryable: false,
          },
        },
      ],
      () => [
        { type: "text_delta", text: "Seamless recovery after overflow compaction!" },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 80, output: 12 }) },
      ],
    ]);

    const agent = new ZenshiAgent({
      cwd,
      model: "mock/model",
      session,
      streamFn,
      contextWindow: 200_000,
      compactionSummarizer: createLlmCompactionSummarizer(summarizerStream, "mock/fast"),
    });

    const events: AgentEvent[] = [];
    agent.subscribe((e) => {
      events.push(e);
    });

    const summary = await agent.prompt("Continue after giant context");
    expect(summary.finalText).toBe("Seamless recovery after overflow compaction!");
    // Must emit compaction_start + compaction, and MUST NOT leak the raw overflow error event!
    expect(events.some((e) => e.type === "compaction_start")).toBe(true);
    expect(events.some((e) => e.type === "compaction")).toBe(true);
    expect(events.some((e) => e.type === "error")).toBe(false);

    const ctx = buildSessionContext(session);
    expect(ctx.activeCompaction?.summary).not.toContain("Private scratchpad thoughts");
    expect(ctx.activeCompaction?.summary).toContain("## 1. Primary Request and Intent");
  });

  it("allows interactive sessions to exceed 40 turns by default while still honoring explicit maxTurns", async () => {
    const cwd = makeWorkDir();
    fs.writeFileSync(path.join(cwd, "note.txt"), "ok\n", "utf8");

    let step = 0;
    const streamFn: StreamGeneratorFn = async function* () {
      step += 1;
      if (step <= 42) {
        yield { type: "tool_call_start", id: `tc_${step}`, name: "read" };
        yield {
          type: "tool_call_end",
          id: `tc_${step}`,
          name: "read",
          argumentsJson: JSON.stringify({ path: "note.txt" }),
          arguments: { path: "note.txt" },
        };
        yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 20, output: 10 }) };
        return;
      }
      yield { type: "text_delta", text: "Finished after 42 tool turns." };
      yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 20, output: 10 }) };
    };

    const agent = new ZenshiAgent({ cwd, model: "mock/model", streamFn });
    const summary = await agent.prompt("Run a 42-step read sequence");
    expect(summary.turns).toBe(43);
    expect(summary.stopReason).toBe("end_turn");
    expect(summary.finalText).toBe("Finished after 42 tool turns.");

    // Explicit maxTurns (e.g. scheduled task cap) still enforces hard stop with MAX_TURNS_EXCEEDED
    const cappedAgent = new ZenshiAgent({
      cwd,
      model: "mock/model",
      maxTurns: 2,
      streamFn: async function* () {
        const tcId = `cap_${Math.random().toString(36).slice(2)}`;
        yield { type: "tool_call_start", id: tcId, name: "read" };
        yield {
          type: "tool_call_end",
          id: tcId,
          name: "read",
          argumentsJson: JSON.stringify({ path: "note.txt" }),
          arguments: { path: "note.txt" },
        };
        yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 10, output: 5 }) };
      },
    });
    const capEvents: AgentEvent[] = [];
    cappedAgent.subscribe((e) => {
      capEvents.push(e);
    });
    const cappedSummary = await cappedAgent.prompt("Capped run");
    expect(cappedSummary.turns).toBe(2);
    expect(cappedSummary.stopReason).toBe("error");
    expect(
      capEvents.some((e) => e.type === "error" && e.error.code === "MAX_TURNS_EXCEEDED"),
    ).toBe(true);
  });

  it("seamlessly auto-continues text replies truncated by max_tokens", async () => {
    const cwd = makeWorkDir();
    const { streamFn, requests } = createScriptedStream([
      () => [
        { type: "text_delta", text: "Part 1 of the long answer. " },
        { type: "done", stopReason: "max_tokens", usage: createTokenUsage({ input: 40, output: 100 }) },
      ],
      () => [
        { type: "text_delta", text: "Part 2 completing the answer." },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 60, output: 40 }) },
      ],
    ]);

    const agent = new ZenshiAgent({ cwd, model: "mock/model", streamFn });
    const summary = await agent.prompt("Write a detailed answer");
    expect(requests).toHaveLength(2);
    expect(summary.stopReason).toBe("end_turn");
    expect(summary.finalText).toBe("Part 2 completing the answer.");
  });

  it("includes verbatim constraint instruction in compaction prompt and respects maxOutputTokens reservation", async () => {
    expect(STRUCTURED_COMPACTION_SYSTEM_PROMPT).toContain(
      'Quote any explicit user-stated safety, architecture, or "never/always" rules verbatim',
    );
    expect(STRUCTURED_COMPACTION_SYSTEM_PROMPT).not.toContain("<pinned_constraints>");

    const cwd = makeWorkDir();
    const session = SessionStore.inMemory({ cwd });
    // Seed ~900 tokens of conversation history
    for (let i = 0; i < 4; i += 1) {
      await session.appendMessage({
        role: "user",
        content: [{ type: "text", text: `Turn ${i}: ${"detailed spec ".repeat(25)}` }],
      });
      await session.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: `Reply ${i}: ${"code notes ".repeat(25)}` }],
      });
    }

    const { streamFn } = createScriptedStream([
      () => [
        { type: "text_delta", text: "Done after reservation-aware compaction." },
        { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 100, output: 10 }) },
      ],
    ]);

    // contextWindow = 4000, maxOutputTokens = 2500 -> effectiveWindow = 1500 -> trigger = min(1200, 1500-200) = 1200
    // With system prefix + ~900 tokens history, this triggers auto-compaction!
    const agent = new ZenshiAgent({
      cwd,
      model: "mock/model",
      session,
      streamFn,
      contextWindow: 4000,
      maxOutputTokens: 2500,
      reserveTokens: 200,
      keepRecentTokens: 150,
      autoCompact: true,
    });

    const events: AgentEvent[] = [];
    agent.subscribe((e) => {
      events.push(e);
    });
    await agent.prompt("Continue");
    expect(events.some((e) => e.type === "compaction")).toBe(true);
  });
});
