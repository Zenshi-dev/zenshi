import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AccountPool, createTokenUsage, SmartRouter } from "@zenshi/ai";
import type { StreamGeneratorFn } from "@zenshi/core";
import { createAgentSession, type SubagentTelemetrySnapshot } from "../src/index.js";

const tempDirs: string[] = [];

function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-issue118-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeToolCallEnd(id: string, name: string, args: Readonly<Record<string, unknown>>) {
  return {
    type: "tool_call_end" as const,
    id,
    name,
    argumentsJson: JSON.stringify(args),
    arguments: args,
  };
}

function makeTestRouter(): SmartRouter {
  const pool = new AccountPool({
    endpoints: [
      {
        id: "ep-fast",
        dialect: "openai-chat",
        baseUrl: "http://mock.local/fast",
        model: "alpha-fast",
        priority: 1,
      },
      {
        id: "ep-pro",
        dialect: "openai-chat",
        baseUrl: "http://mock.local/pro",
        model: "beta-pro",
        priority: 2,
      },
      {
        id: "ep-disabled",
        dialect: "openai-chat",
        baseUrl: "http://mock.local/disabled",
        model: "gamma-off",
        enabled: false,
        priority: 3,
      },
    ],
    groups: [
      {
        id: "group/default",
        strategy: "sequential",
        endpointIds: ["ep-fast", "ep-pro"],
      },
      {
        id: "group/specialist",
        strategy: "sequential",
        endpointIds: ["ep-pro"],
      },
    ],
  });
  return new SmartRouter({ pool, defaultGroupId: "group/default" });
}

describe("Issue #118: invoke_subagent strict model validation & telemetry", () => {
  it("rejects unmatched explicit model before spawning a subagent and returns valid IDs", async () => {
    const cwd = makeWorkDir();
    const router = makeTestRouter();
    const subTelemetry: SubagentTelemetrySnapshot[] = [];
    const seenSubagentModels: string[] = [];
    let toolResultContent = "";

    const mockStream: StreamGeneratorFn = async function* (req) {
      const sysStr = typeof req.system === "string" ? req.system : JSON.stringify(req.system ?? "");
      const isSubagent = sysStr.includes("read-only exploration subagent");
      if (isSubagent) {
        seenSubagentModels.push(req.model);
        yield { type: "text_delta", text: "unexpected child" };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 5, output: 5 }) };
        return;
      }

      const toolMsg = req.messages.find((m) => m.role === "tool");
      if (!toolMsg) {
        yield makeToolCallEnd("tc_bad_model", "invoke_subagent", {
          typeName: "explore",
          role: "Invalid Model Check",
          prompt: "Inspect repo",
          model: "no-such-model-xyz",
        });
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 40, output: 20 }),
        };
        return;
      }

      toolResultContent = JSON.stringify(toolMsg.content);
      yield { type: "text_delta", text: "Handled invalid model error." };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 60, output: 15 }),
      };
    };

    const handle = await createAgentSession({
      cwd,
      router,
      streamFn: mockStream,
      enableOrchestrationTools: true,
      onSubagentUpdate: (snap) => subTelemetry.push(snap),
    });

    const summary = await handle.prompt("Invoke subagent with bogus model");
    expect(summary.finalText).toContain("Handled invalid model error.");
    expect(seenSubagentModels).toHaveLength(0);
    expect(subTelemetry).toHaveLength(0);
    expect(toolResultContent).toContain("no-such-model-xyz");
    expect(toolResultContent).toContain("group/default");
    expect(toolResultContent).toContain("group/specialist");
    expect(toolResultContent).toContain("ep-fast");
    expect(toolResultContent).toContain("ep-pro");
    expect(toolResultContent).not.toContain("ep-disabled");

    await handle.close();
  });

  it("accepts group ID, endpoint ID, model/<id>, auto/<model>, and omitted model, recording requested vs resolved telemetry", async () => {
    const cwd = makeWorkDir();
    const router = makeTestRouter();
    const subTelemetry: SubagentTelemetrySnapshot[] = [];
    const subagentReqModels: string[] = [];

    const mockStream: StreamGeneratorFn = async function* (req) {
      const sysStr = typeof req.system === "string" ? req.system : JSON.stringify(req.system ?? "");
      const isSubagent = sysStr.includes("read-only exploration subagent");
      if (isSubagent) {
        subagentReqModels.push(req.model);
        const promptStr = JSON.stringify(req.messages);
        if (promptStr.includes("case-omitted")) {
          yield {
            type: "route_selected",
            reqId: "req_omitted",
            groupId: "group/default",
            nodeId: "ep-pro",
            model: "beta-pro",
            dialect: "openai-chat",
            strategy: "sequential",
            attempt: 2,
            timestamp: Date.now(),
          };
        }
        yield { type: "text_delta", text: "ok" };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 10, output: 5 }) };
        return;
      }

      const hasToolResult = req.messages.some((m) => m.role === "tool");
      if (!hasToolResult) {
        yield makeToolCallEnd("tc_group", "invoke_subagent", {
          typeName: "explore",
          role: "Group Case",
          prompt: "case-group",
          model: "group/specialist",
        });
        yield makeToolCallEnd("tc_endpoint", "invoke_subagent", {
          typeName: "explore",
          role: "Endpoint Case",
          prompt: "case-endpoint",
          model: "ep-fast",
        });
        yield makeToolCallEnd("tc_prefixed", "invoke_subagent", {
          typeName: "explore",
          role: "Prefixed Case",
          prompt: "case-prefixed",
          model: "model/ep-pro",
        });
        yield makeToolCallEnd("tc_auto", "invoke_subagent", {
          typeName: "explore",
          role: "Auto Case",
          prompt: "case-auto",
          model: "auto/alpha-fast",
        });
        yield makeToolCallEnd("tc_omitted", "invoke_subagent", {
          typeName: "explore",
          role: "Omitted Case",
          prompt: "case-omitted",
        });
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 80, output: 40 }),
        };
        return;
      }

      yield { type: "text_delta", text: "All valid subagents finished." };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 120, output: 20 }),
      };
    };

    const handle = await createAgentSession({
      cwd,
      router,
      streamFn: mockStream,
      enableOrchestrationTools: true,
      onSubagentUpdate: (snap) => subTelemetry.push(snap),
    });

    const summary = await handle.prompt("Run all valid model formats");
    expect(summary.finalText).toContain("All valid subagents finished.");

    const doneByRole = new Map(
      subTelemetry.filter((s) => s.status === "done").map((s) => [s.role, s]),
    );
    expect(doneByRole.size).toBe(5);

    const groupSnap = doneByRole.get("Group Case")!;
    expect(groupSnap.requestedModel).toBe("group/specialist");
    expect(groupSnap.resolvedEndpointId).toBe("ep-pro");
    expect(groupSnap.model).toBe("beta-pro");

    const epSnap = doneByRole.get("Endpoint Case")!;
    expect(epSnap.requestedModel).toBe("ep-fast");
    expect(epSnap.resolvedEndpointId).toBe("ep-fast");
    expect(epSnap.model).toBe("alpha-fast");

    const prefixedSnap = doneByRole.get("Prefixed Case")!;
    expect(prefixedSnap.requestedModel).toBe("model/ep-pro");
    expect(prefixedSnap.resolvedEndpointId).toBe("ep-pro");
    expect(prefixedSnap.model).toBe("beta-pro");

    const autoSnap = doneByRole.get("Auto Case")!;
    expect(autoSnap.requestedModel).toBe("auto/alpha-fast");
    expect(autoSnap.resolvedEndpointId).toBe("ep-fast");
    expect(autoSnap.model).toBe("alpha-fast");

    // Omitted model inherits parent/default group and updates resolvedEndpointId from route_selected
    const omittedSnap = doneByRole.get("Omitted Case")!;
    expect(omittedSnap.requestedModel).toBe("group/default");
    expect(omittedSnap.resolvedEndpointId).toBe("ep-pro");
    expect(omittedSnap.model).toBe("beta-pro");

    expect(subagentReqModels.sort()).toEqual([
      "auto/alpha-fast",
      "ep-fast",
      "ep-pro",
      "group/default",
      "group/specialist",
    ]);

    await handle.close();
  });
});
