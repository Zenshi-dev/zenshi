import { CLIENT_CLOCK_SLEEP_TOOL_NAME, type GenerationRequest, type StreamEvent } from "@zenshi/ai";
import { SessionStore } from "@zenshi/session";
import { describe, expect, it } from "vitest";
import { createPersistentClockSleepTool, runAgentLoop } from "../src/loop.js";
import { CORE_TOOL_NAMES } from "../src/tools/index.js";

describe("Issue #96 — core client-clock persistent reasoning tool", () => {
  it("keeps clock_sleep out of the locked base 4 core tools", () => {
    expect(CORE_TOOL_NAMES).toEqual(["read", "write", "edit", "bash"]);
    expect((CORE_TOOL_NAMES as readonly string[]).includes(CLIENT_CLOCK_SLEEP_TOOL_NAME)).toBe(
      false,
    );
  });

  it("clock_sleep sleeps briefly, clamps to deadline, and aborts immediately on AbortSignal", async () => {
    // 1. Short sleep returns valid timestamps & remaining deadline.
    const deadlineFuture = Date.now() + 60_000;
    const tool = createPersistentClockSleepTool(deadlineFuture);
    const res = await tool.execute({ seconds: 0.03, reason: "poll interval" }, { cwd: process.cwd() });
    expect(res.isError).toBe(false);
    const parsed = JSON.parse(res.content) as {
      sleptSeconds: number;
      now: string;
      deadline: string;
      remainingSeconds: number;
      deadlineReached: boolean;
      aborted?: boolean;
    };
    expect(parsed.sleptSeconds).toBeGreaterThanOrEqual(0.015);
    expect(Number.isFinite(Date.parse(parsed.now))).toBe(true);
    expect(parsed.deadline).toBe(new Date(deadlineFuture).toISOString());
    expect(parsed.remainingSeconds).toBeGreaterThan(0);
    expect(parsed.deadlineReached).toBe(false);
    expect(parsed.aborted).toBeUndefined();

    // 2. Clamps immediately when deadline is already reached.
    const pastTool = createPersistentClockSleepTool(Date.now() - 1_000);
    const pastStart = Date.now();
    const pastRes = await pastTool.execute({ seconds: 120 }, { cwd: process.cwd() });
    const pastElapsed = Date.now() - pastStart;
    expect(pastElapsed).toBeLessThan(200);
    const pastParsed = JSON.parse(pastRes.content) as {
      sleptSeconds: number;
      remainingSeconds: number;
      deadlineReached: boolean;
    };
    expect(pastParsed.remainingSeconds).toBe(0);
    expect(pastParsed.deadlineReached).toBe(true);

    // 3. Aborts immediately on AbortSignal.
    const ac = new AbortController();
    const longTool = createPersistentClockSleepTool(Date.now() + 600_000);
    const abortStart = Date.now();
    setTimeout(() => ac.abort(), 20);
    const abortRes = await longTool.execute(
      { seconds: 60 },
      { cwd: process.cwd(), signal: ac.signal },
    );
    const abortElapsed = Date.now() - abortStart;
    expect(abortElapsed).toBeLessThan(1_000);
    const abortParsed = JSON.parse(abortRes.content) as { aborted?: boolean };
    expect(abortParsed.aborted).toBe(true);
  });

  it("runAgentLoop attaches clock_sleep only when persistentReasoning is enabled (and not in hosted mode)", async () => {
    const captureTools = async (opts: {
      persistentReasoning?: boolean;
      persistentReasoningMode?: "auto" | "hosted" | "client-clock";
      persistentReasoningDeadline?: string;
    }): Promise<GenerationRequest> => {
      let captured: GenerationRequest | undefined;
      const session = SessionStore.inMemory({ cwd: process.cwd() });
      const gen = runAgentLoop({
        session,
        cwd: process.cwd(),
        model: "gpt-5",
        prompt: "hi",
        ...opts,
        streamFn: async function* (req): AsyncIterable<StreamEvent> {
          captured = req;
          yield { type: "text_delta", text: "ok" };
          yield { type: "done", stopReason: "end_turn" };
        },
      });
      while (!(await gen.next()).done) {
        // drain
      }
      if (!captured) throw new Error("Expected request to be captured");
      return captured;
    };

    const normalReq = await captureTools({});
    expect(normalReq.tools?.map((t) => t.name)).toEqual(["read", "write", "edit", "bash"]);
    expect(normalReq.persistentReasoning).toBeUndefined();

    const hostedReq = await captureTools({
      persistentReasoning: true,
      persistentReasoningMode: "hosted",
      persistentReasoningDeadline: "4h",
    });
    expect(hostedReq.tools?.map((t) => t.name)).toEqual(["read", "write", "edit", "bash"]);
    expect(hostedReq.persistentReasoning).toBe(true);
    expect(hostedReq.persistentReasoningMode).toBe("hosted");
    expect(hostedReq.persistentReasoningDeadline).toBe("4h");

    const autoReq = await captureTools({
      persistentReasoning: true,
      persistentReasoningMode: "auto",
      persistentReasoningDeadline: "6h",
    });
    expect(autoReq.tools?.map((t) => t.name)).toEqual([
      "read",
      "write",
      "edit",
      "bash",
      CLIENT_CLOCK_SLEEP_TOOL_NAME,
    ]);
    expect(autoReq.persistentReasoning).toBe(true);
    expect(autoReq.persistentReasoningMode).toBe("auto");
    expect(autoReq.persistentReasoningDeadline).toBe("6h");

    const clientClockReq = await captureTools({
      persistentReasoning: true,
      persistentReasoningMode: "client-clock",
    });
    expect(clientClockReq.tools?.some((t) => t.name === CLIENT_CLOCK_SLEEP_TOOL_NAME)).toBe(true);
    expect(clientClockReq.persistentReasoningMode).toBe("client-clock");
  });

  it.each([false, true])("#125 scopes ordinary mode to this prompt (pre-registered clock: %s)", async (registeredClock) => {
    const session = SessionStore.inMemory({ cwd: process.cwd() });
    const requests: GenerationRequest[] = [];
    const options = {
      session,
      cwd: process.cwd(),
      model: "gpt-5",
      prompt: "Check status",
      ...(registeredClock ? { extraTools: [createPersistentClockSleepTool(Date.now() + 60_000)] } : {}),
      reasoningEffort: "low" as const,
      persistentReasoning: true,
      persistentReasoningDeadline: "2h",
      persistentReasoningMode: "auto" as const,
      streamFn: async function* (req: GenerationRequest): AsyncIterable<StreamEvent> {
        requests.push(req);
        if (requests.length === 1) {
          yield {
            type: "route_selected", reqId: "request", nodeId: "chosen", model: req.model,
            dialect: "openai-responses", attempt: 1, timestamp: Date.now(), persistentReasoningFallback: true,
          };
          yield {
            type: "tool_call_end", name: CLIENT_CLOCK_SLEEP_TOOL_NAME, id: "clock",
            argumentsJson: '{"seconds":0}', arguments: { seconds: 0 },
          };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        yield { type: "text_delta", text: "ok" };
        yield { type: "done", stopReason: "end_turn" };
      },
    };
    const errors: string[] = [];
    for await (const event of runAgentLoop(options)) {
      if (event.type === "tool_execution_end" && event.result.isError) errors.push(event.result.content);
    }
    expect(errors[0]).toContain("Unknown tool");
    expect(requests).toHaveLength(2);
    const next = requests[1]!;
    expect(next.reasoningEffort).toBe("low");
    expect(next.persistentReasoning).toBeUndefined();
    expect(next.persistentReasoningMode).toBeUndefined();
    expect(next.persistentReasoningDeadline).toBeUndefined();
    expect(next.tools?.map((tool) => tool.name)).toEqual(CORE_TOOL_NAMES);
    for await (const _ of runAgentLoop(options)) { /* drain the next prompt */ }
    expect(requests[2]!.persistentReasoning).toBe(true);
    expect(requests[2]!.tools?.some((tool) => tool.name === CLIENT_CLOCK_SLEEP_TOOL_NAME)).toBe(true);
  });

  it("runAgentLoop executes clock_sleep tool calls when persistentReasoning is active", async () => {
    const session = SessionStore.inMemory({ cwd: process.cwd() });
    let turn = 0;
    const toolResults: string[] = [];

    const gen = runAgentLoop({
      session,
      cwd: process.cwd(),
      model: "gpt-5",
      prompt: "Wait briefly then finish",
      persistentReasoning: true,
      persistentReasoningMode: "client-clock",
      persistentReasoningDeadline: "1h",
      streamFn: async function* (): AsyncIterable<StreamEvent> {
        turn += 1;
        if (turn === 1) {
          yield {
            type: "tool_call_start",
            id: "call_sleep_1",
            name: CLIENT_CLOCK_SLEEP_TOOL_NAME,
          };
          yield {
            type: "tool_call_end",
            id: "call_sleep_1",
            name: CLIENT_CLOCK_SLEEP_TOOL_NAME,
            argumentsJson: '{"seconds":0.02,"reason":"brief check"}',
            arguments: { seconds: 0.02, reason: "brief check" },
          };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        yield { type: "text_delta", text: "done" };
        yield { type: "done", stopReason: "end_turn" };
      },
    });

    for await (const ev of gen) {
      if (ev.type === "tool_execution_end" && ev.name === CLIENT_CLOCK_SLEEP_TOOL_NAME) {
        expect(ev.result.isError).toBe(false);
        toolResults.push(ev.result.content);
      }
    }

    expect(turn).toBe(2);
    expect(toolResults).toHaveLength(1);
    const parsed = JSON.parse(toolResults[0]!) as {
      sleptSeconds: number;
      remainingSeconds: number;
      deadlineReached: boolean;
    };
    expect(parsed.deadlineReached).toBe(false);
    expect(parsed.remainingSeconds).toBeGreaterThan(3_500);
  });
});
