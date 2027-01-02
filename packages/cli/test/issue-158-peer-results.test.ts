import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { createAgentSession } from "../src/sdk.js";
import type { PeerMessage } from "../src/peer-messaging.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });
const task: PeerMessage = { id: "task-1", from: "source", title: "Review", kind: "task", taskConfirmed: true };
async function simulated(text: string, calls: [string, Record<string, string>][] = []) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "peer-reports-"));
  const request = vi.fn(async () => ({ ok: true }));
  const approve = vi.fn(async () => "decline" as const);
  let turn = 0;
  const handle = await createAgentSession({
    cwd, homeDir: cwd, model: "mock", maxTurns: 5, enableSkills: false, autoCompact: false,
    enableLifecycleHooks: false, enableLocalPlugins: false, enableSearchTools: false, enableKnowledgeTools: false,
    enableWebTools: false, enableMcpTools: false, enableOrchestrationTools: false, autoMemory: false,
    peerMessaging: { request, approve }, executionPolicy: { policy: "always-proceed" },
    streamFn: async function* () {
      const actions = turn++ === 0 ? calls : [];
      for (const [i, [name, args]] of actions.entries()) {
        yield { type: "tool_call_end", id: `call_${i}`, name, argumentsJson: JSON.stringify(args), arguments: args };
      }
      if (!actions.length) yield { type: "text_delta", text };
      yield { type: "done", stopReason: actions.length ? "tool_use" : "end_turn", usage: createTokenUsage({ input: 8, output: 4 }) };
    },
  });
  cleanup.push(async () => { await handle.close(); fs.rmSync(cwd, { recursive: true, force: true }); });
  return { cwd, handle, request, approve };
}

describe("#158 task result delivery", () => {
  it("returns only a designated shareable outcome and isolates each mutating operation", async () => {
    const { cwd, handle, request, approve } = await simulated("Local details\nPEER_RESULT: Changes declined.", [
      ["write", { path: "example.txt", content: "no" }], ["bash", { command: "echo review" }],
    ]);
    const result = await handle.promptPeer!("Inspect the change", task);
    expect(result.peerResult).toBe("Changes declined.");
    expect(result.finalText).toContain("Local details");
    expect(request).not.toHaveBeenCalled();
    expect(approve.mock.calls).toMatchObject([
      [expect.objectContaining({ peerMessageId: task.id, toolName: "write" }), expect.anything()],
      [expect.objectContaining({ peerMessageId: task.id, toolName: "bash" }), expect.anything()],
    ]);
    expect(fs.existsSync(path.join(cwd, "example.txt"))).toBe(false);
  });

  it("does not forward local answers or propagate incoming replies", async () => {
    const { handle, request } = await simulated("Local details only");
    const result = await handle.promptPeer!("Review", task);
    expect(result.peerResult).toContain("without a shared summary");
    expect(result.peerResult).not.toContain("Local details");
    const reply = await handle.promptPeer!("Received", { id: "answer", from: "other", title: "Other", kind: "reply", replyTo: "sent" });
    expect(reply.peerResult).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it("does not synthesize a second response after an explicit reply", async () => {
    const { handle, request } = await simulated("PEER_RESULT: second", [
      ["send_message", { kind: "reply", replyTo: task.id, to: task.from, message: "first" }],
    ]);
    const result = await handle.promptPeer!("Review", task);
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.peerResult).toBeUndefined();
  });
});
