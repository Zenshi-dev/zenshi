import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createTokenUsage, type GenerationRequest } from "@zenshi/ai";
import { createAgentSession } from "../src/sdk.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

it("#143 applies coordinator settings to swarm turns and keeps the main pin independent", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "member-routing-"));
  const seen: GenerationRequest[] = [];
  const handle = await createAgentSession({
    cwd, model: "model/first", swarmModel: "model/workers", reasoningEffort: "low",
    enableOrchestrationTools: true,
    streamFn: async function* (request) {
      seen.push(request);
      yield { type: "text_delta", text: "Done" };
      yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 3, output: 1 }) };
    },
  });
  try {
    await handle.prompt("/swarm initial task");
    expect(seen.at(-1)).toMatchObject({ model: "model/workers", reasoningEffort: "low", routingRole: "coordinator" });
    await handle.updateSwarmMemberModels([{ name: "coordinator", model: "group/g-lead", reasoningEffort: "high" }]);
    await handle.prompt("/swarm first task");
    expect(seen.at(-1)).toMatchObject({ model: "group/g-lead", reasoningEffort: "high", routingRole: "coordinator" });
    expect(handle.agent.model).toBe("model/first");
    await handle.updateSwarmMemberModels([{ name: "coordinator", model: null }]);
    await handle.setGroup("group/g-new");
    await handle.prompt("/swarm second task");
    expect(seen.at(-1)).toMatchObject({ model: "group/g-new", reasoningEffort: "high", routingRole: "coordinator" });
    await handle.prompt("ordinary chat");
    expect(seen.at(-1)).toMatchObject({ model: "group/g-new", reasoningEffort: "low" });
    expect(seen.at(-1)?.routingRole).not.toBe("coordinator");
  } finally {
    await handle.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
