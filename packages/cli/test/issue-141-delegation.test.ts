import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { createAgentSession } from "../src/sdk.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

it("routes delegated requests without replacing the conversation model", async () => {
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), "delegation-"));
  const requests: string[] = [];
  let spawned = false;
  let resolveWorker!: () => void;
  const workerStarted = new Promise<void>((resolve) => { resolveWorker = resolve; });
  const handle = await createAgentSession({
    cwd, model: "group/chat", subagentModel: "group/review", swarmModel: "group/team",
    enableOrchestrationTools: true,
    streamFn: async function* (req) {
      requests.push(`${req.routingRole ?? "main"}:${req.model}`);
      if (req.routingRole === "worker") resolveWorker();
      if (req.routingRole === "coordinator" && !spawned) {
        spawned = true;
        const args = { action: "add", name: "builder", brief: "Check the output", workspace: "inherit" };
        yield { type: "tool_call_end", id: "add", name: "swarm", arguments: args, argumentsJson: JSON.stringify(args) };
        yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 1, output: 1 }) };
        return;
      }
      if (requests.length === 1) {
        const args = { prompt: "Check result", typeName: "explore" };
        yield { type: "tool_call_end", id: "review", name: "invoke_subagent", arguments: args, argumentsJson: JSON.stringify(args) };
        yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 1, output: 1 }) };
        return;
      }
      yield { type: "text_delta", text: "done" };
      yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 1, output: 1 }) };
    },
  });
  try {
    await handle.prompt("Review");
    expect(requests).toContain("subagent:group/review");
    await handle.updateSwarmMemberModels([{ name: "coordinator", model: "group/lead" }]);
    await handle.prompt("/swarm Check the result");
    expect(requests).toContain("coordinator:group/lead");
    await workerStarted;
    expect(requests).toContain("worker:group/team");
    await handle.prompt("Next");
    expect(requests.at(-1)).toBe("main:group/chat");
  } finally {
    await handle.close();
    await fsp.rm(cwd, { recursive: true, force: true });
  }
});
