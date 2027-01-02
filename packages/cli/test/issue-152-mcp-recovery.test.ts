import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createTokenUsage, type GenerationRequest } from "@zenshi/ai";
import type { AgentEvent } from "@zenshi/core";
import { createAgentSession } from "../src/sdk.js";

it("pauses an active goal after equivalent MCP errors without judging, rerouting or executing queued tools", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-mcp-recovery-"));
  const requests: GenerationRequest[] = [];
  const events: AgentEvent[] = [];
  const approved: string[] = [];
  const name = "mcp_demo_check";
  const handle = await createAgentSession({
    cwd, maxTurns: 9,
    toolGuard: {
      beforeToolCall(ctx) {
        approved.push(ctx.toolCallId);
        return { action: "allow" };
      },
    },
    extraTools: [{
      schema: { name, description: "Mock", parameters: { type: "object", properties: {} } },
      async execute(args) {
        return { content: `Missing field 'path' (request_id=${args['attempt']})`, isError: true };
      },
    }],
    streamFn: async function* (req) {
      const n = requests.push(req);
      const args = { attempt: n };
      const call = { type: "tool_call_end" as const, name, arguments: args, argumentsJson: JSON.stringify(args) };
      yield { ...call, id: `call-${n}` };
      if (n === 5) yield { ...call, id: "queued" };
      yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 20, output: 10 }) };
    },
  });
  try {
    handle.subscribe((event) => { events.push(event); });
    const result = await handle.prompt("/goal Check sample using MCP");
    expect(result).toMatchObject({ stopReason: "error", turns: 5, toolCalls: 5 });
    expect(result.finalText).toContain(name);
    expect(handle.getGoalSnapshot().status).toBe("paused");
    expect(requests).toHaveLength(5);
    expect(approved).toEqual(["call-1", "call-2", "call-3", "call-4", "call-5"]);
    expect(JSON.stringify(requests[1]!.messages.at(-1))).not.toContain("consecutive failures");
    const feedback = JSON.stringify(requests[2]!.messages.at(-1));
    expect(feedback).toContain("Missing field 'path'");
    expect(feedback).toContain("2 consecutive failures");
    expect(events.filter(e => e.type === "error")).toMatchObject([
      { error: { code: "MCP_REPEATED_FAILURE", retryable: false } },
    ]);
    expect(events.filter(e => e.type === "tool_skipped")).toMatchObject([{ id: "queued" }]);
  } finally {
    await handle.close();
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
});
