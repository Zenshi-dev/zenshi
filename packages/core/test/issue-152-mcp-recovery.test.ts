import { describe, expect, it } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { ZenshiAgent, type AgentEvent, type CoreTool } from "../src/index.js";

const name = "mcp_demo_validate";
const usage = createTokenUsage({ input: 5, output: 5 });

describe("MCP error streaks", () => {
  it.each(["success", "different error", "different tool", "denial", "steering", "non-MCP"])(
    "permits progress across a %s boundary",
    async (boundary) => {
      let calls = 0;
      let turns = 0;
      const events: AgentEvent[] = [];
      const makeTool = (toolName: string): CoreTool => ({
        schema: { name: toolName, description: "Mock", parameters: { type: "object", properties: {} } },
        async execute() {
          calls++;
          if (calls === 5 && boundary === "steering") agent.steer("Use the corrected path");
          if (calls === 5 && boundary === "success") return { content: "error count 0", isError: false };
          return { content: calls === 5 && boundary === "different error" ? "HTTP 404" : "HTTP 403", isError: true };
        },
      });
      const agent = new ZenshiAgent({
        cwd: process.cwd(), model: "mock", extraTools: [makeTool(name), makeTool("mcp_other_validate"), makeTool("ordinary")],
        toolGuard: {
          beforeToolCall(ctx) {
            if (boundary === "denial" && ctx.toolCallId === "5") return { action: "deny", reason: "HTTP 403" };
            return { action: "allow" };
          },
        },
        streamFn: async function* () {
          turns++;
          if (turns <= 9) {
            const toolName = boundary === "non-MCP" ? "ordinary"
              : turns === 5 && boundary === "different tool" ? "mcp_other_validate" : name;
            yield { type: "tool_call_end", id: String(turns), name: toolName, argumentsJson: "{}", arguments: {} };
            yield { type: "done", stopReason: "tool_use", usage };
          } else {
            yield { type: "text_delta", text: "Done" };
            yield { type: "done", stopReason: "end_turn", usage };
          }
        },
      });
      agent.subscribe((event) => { events.push(event); });
      expect(await agent.prompt("test")).toMatchObject({ finalText: "Done", stopReason: "end_turn" });
      expect(calls).toBe(boundary === "denial" ? 8 : 9);
      expect(events.some(e => e.type === "error")).toBe(false);
    },
  );

  it("counts only executed calls across provider retries and resets on an explicit next prompt", async () => {
    let calls = 0;
    const agent = new ZenshiAgent({
      cwd: process.cwd(), model: "mock", maxTurns: 8,
      extraTools: [{
        schema: { name, description: "Mock", parameters: { type: "object", properties: {} } },
        async execute() {
          calls++;
          return { isError: calls !== 7, content: calls === 7 ? "OK" : "missing input" };
        },
      }],
      streamFn: async function* () {
        if (calls === 7) {
          yield { type: "text_delta", text: "Fixed" };
          yield { type: "done", stopReason: "end_turn", usage };
          return;
        }
        const call = { type: "tool_call_end" as const, name, argumentsJson: "{}", arguments: {} };
        yield { ...call, id: "discarded" };
        yield { type: "retry_reset", attempt: 1, maxAttempts: 2, reason: "network" };
        yield { ...call, id: `call-${calls}` };
        yield { type: "done", stopReason: "tool_use", usage };
      },
    });
    expect(await agent.prompt("test")).toMatchObject({ turns: 5, toolCalls: 5, stopReason: "error" });
    expect(await agent.prompt("try again")).toMatchObject({ toolCalls: 2, finalText: "Fixed" });
  });
});
