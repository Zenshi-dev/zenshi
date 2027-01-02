import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { createOrchestrationToolset } from "../src/orchestration-tools.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

it("keeps each worker's conversation across completed runs and drains explicit tasks without a coordinator turn", async () => {
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), "swarm-context-"));
  const requests: string[] = [];
  const handle = createOrchestrationToolset({
    cwd, parentSessionId: "test", getModel: () => "model", searchTools: [],
    streamFn: async function* (req) {
      requests.push(JSON.stringify(req.messages));
      yield { type: "text_delta", text: `result-${requests.length}` };
      yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 5, output: 5 }) };
    },
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const tool = handle.tools.find((t) => t.schema.name === name)!;
    const res = await tool.execute(args, { cwd });
    expect(res.isError, res.content).toBe(false);
    return JSON.parse(res.content);
  };
  const drain = async () => {
    for (let i = 0; i < 8; i++) {
      const status = await call("swarm_wait", { timeout_ms: 2000 });
      if (!status.work.active.length) return;
    }
    throw new Error("Swarm did not settle");
  };
  try {
    await call("swarm", { action: "add", name: "writer", brief: "first-slice" });
    await drain();
    await call("swarm", { action: "continue", name: "writer", brief: "second-slice" });
    await call("swarm", { action: "queue", name: "writer", tasks: ["third-slice", "third-slice"] });
    await drain();
    expect(requests).toHaveLength(3);
    expect(requests[1]).toContain("result-1");
    expect(requests[2]).toContain("first-slice");
    expect(requests[2]).toContain("result-2");
    expect(requests[2]).toContain("third-slice");
    await call("swarm", { action: "add", name: "reader", brief: "separate" });
    await drain();
    expect(requests).toHaveLength(4);
    expect(requests[3]).not.toContain("first-slice");
    expect(requests[3]).not.toContain("result-2");
  } finally {
    await handle.dispose();
    await fsp.rm(cwd, { recursive: true, force: true });
  }
});

it("cancels pending and active work without starting another request or reporting success", async () => {
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), "swarm-stop-"));
  const statuses = new Map<string, string>();
  let calls = 0;
  let started!: () => void;
  const running = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const handle = createOrchestrationToolset({
    cwd, parentSessionId: "test", getModel: () => "model", searchTools: [], maxConcurrentWorkers: 1,
    onSubagentUpdate: (snap) => { statuses.set(snap.id, snap.status); },
    streamFn: async function* () {
      calls++;
      started();
      await hold;
      yield { type: "done", stopReason: "cancelled", usage: createTokenUsage({ input: 1, output: 0 }) };
    },
  });
  try {
    const swarm = handle.tools.find((tool) => tool.schema.name === "swarm")!;
    await swarm.execute({ action: "add", name: "batch", n: 2, brief: "first" }, { cwd });
    await running;
    await swarm.execute({ action: "queue", name: "batch", tasks: ["second"] }, { cwd });
    handle.cancelSwarmWorkers();
    release();
    await handle.dispose();
    expect(calls).toBe(1);
    expect([...statuses.values()]).toEqual(["error", "error"]);
    const scope = createHash("sha256").update("test").digest("hex");
    const board = await fsp.readFile(path.join(cwd, ".zenshi", "swarm", "sessions", scope, "board.jsonl"), "utf8");
    expect(board).not.toMatch(/\[done\]|\[stall\]|second/);
  } finally {
    release();
    await handle.dispose();
    await fsp.rm(cwd, { recursive: true, force: true });
  }
});
