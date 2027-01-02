import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { startRpcServer } from "../../cli/src/rpc-server.js";
import { encodeJsonRpcRequest, JsonRpcLineBuffer } from "../src/main/sidecar.js";

it("expands desktop goals once, preserves the objective on resume and pauses after Stop", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-goal-rpc-"));
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = new JsonRpcLineBuffer();
  const replies = new Map<number, (result: Record<string, unknown>) => void>();
  const prompts: string[] = [];
  let started!: () => void;
  const running = new Promise<void>((resolve) => { started = resolve; });
  const server = startRpcServer({
    input, output,
    defaultSessionOptions: {
      cwd, homeDir: cwd, model: "mock", persistGoalState: false, autoMemory: false,
      enableLocalPlugins: false, enableLifecycleHooks: false, enableMcpTools: false,
      streamFn: async function* (req, opts) {
        const judge = JSON.stringify(req.system).includes("strict verification judge");
        if (!judge) {
          prompts.push(JSON.stringify(req.messages.at(-1)));
          if (prompts.length === 1) {
            started();
            await new Promise<void>((resolve) => opts?.signal?.addEventListener("abort", () => resolve(), { once: true }));
          }
        }
        yield { type: "text_delta", text: judge ? JSON.stringify({ verdict: "done", reason: "Verified" }) : "Finished" };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 10, output: 1 }) };
      },
    },
  });
  output.on("data", (chunk: Buffer) => {
    for (const msg of lines.push(chunk)) {
      if (msg.kind !== "response") continue;
      replies.get(Number(msg.frame.id))?.((msg.frame.result ?? { error: msg.frame.error }) as Record<string, unknown>);
    }
  });
  let id = 0;
  const call = (method: string, params: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
    replies.set(++id, resolve);
    input.write(encodeJsonRpcRequest(id, method, params));
  });
  try {
    const { sessionId } = await call("session.create", { cwd });
    const turn = call("session.prompt", { sessionId, prompt: "/goal verify", goalContext: "\n\nfirst.txt", computerTurnId: "first" });
    await running;
    expect(await call("session.prompt", { sessionId, prompt: "/goal second", goalContext: "" })).toHaveProperty("error");
    expect(await call("session.goalCommand", { sessionId, command: "/goal max 8" })).toMatchObject({
      goal: { status: "active", goalText: "verify", maxIterations: 8 },
    });
    await call("session.abort", { sessionId });
    expect(await turn).toMatchObject({ stopReason: "cancelled" });
    expect(await call("session.getState", { sessionId })).toMatchObject({ goal: { status: "paused", goalText: "verify" } });
    const resumed = await call("session.prompt", {
      sessionId, prompt: "/goal resume", goalContext: "\n\nsecond.txt", computerTurnId: "second",
      images: [{ mimeType: "image/png", base64: "AAAA" }],
    });
    expect(resumed).toMatchObject({ finalText: "Finished" });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("Standing Autonomous Goal Activated");
    expect(prompts[0]).toContain("first.txt");
    expect(prompts[1]).toContain("Continuing toward your standing goal");
    expect(prompts[1]).toContain("Goal: verify");
    expect(prompts[1]).toContain("second.txt");
    expect(prompts[1]).toContain("AAAA");
    expect(await call("session.getState", { sessionId })).toMatchObject({ goal: { status: "done", goalText: "verify" } });
  } finally {
    input.end();
    await server.closed;
    await server.stop();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
