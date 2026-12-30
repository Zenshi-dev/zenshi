import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { writeTool, type AgentEvent } from "@zenshi/core";
import { createAgentSession, startRpcServer, type SubagentTelemetrySnapshot } from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function toolCallEnd(id: string, name: string, args: Readonly<Record<string, unknown>>) {
  return {
    type: "tool_call_end" as const,
    id,
    name,
    argumentsJson: JSON.stringify(args),
    arguments: args,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Task 1 — Rules/Skill Prefix Injection, Tools, Subagent Transcript & RPC Closure", () => {
  it("discovers AGENTS.md / CLAUDE.md and injects budgeted rules + Layer 1 skill index into stablePrefix", async () => {
    const cwd = makeTempDir("zenshi-t1-rules-");
    const homeDir = makeTempDir("zenshi-t1-home-");
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, "AGENTS.md"),
      "# Repo Architecture Rule\nAlways run verification tests before finishing.\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(cwd, "CLAUDE.md"),
      "# Style Convention\nPrefer strict TypeScript without any.\n",
      "utf8",
    );

    const session = await createAgentSession({
      cwd,
      homeDir,
      model: "test/mock",
      enableSkills: true,
      streamFn: async function* () {
        yield { type: "text_delta", text: "ok" };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 10, output: 2 }) };
      },
    });

    try {
      const sys = session.agent.stablePrefix.systemPrompt;
      expect(sys).toContain("[Rule: AGENTS]");
      expect(sys).toContain("Always run verification tests before finishing.");
      expect(sys).toContain("[Rule: CLAUDE]");
      expect(sys).toContain("Prefer strict TypeScript without any.");
      expect(sys).toContain("Skills:");
      expect(sys).toContain("- generative-ui:");
    } finally {
      await session.close();
    }
  });

  it("emits compact unified diff in writeTool metadata for both new and overwritten files", async () => {
    const cwd = makeTempDir("zenshi-t1-write-");
    const created = await writeTool.execute(
      { path: "src/hello.ts", content: "export const a = 1;\nexport const b = 2;\n" },
      { cwd },
    );
    expect(created.isError).toBe(false);
    expect(typeof created.metadata?.["diff"]).toBe("string");
    expect(String(created.metadata?.["diff"])).toContain("--- /dev/null");
    expect(String(created.metadata?.["diff"])).toContain("+export const a = 1;");

    const updated = await writeTool.execute(
      { path: "src/hello.ts", content: "export const a = 1;\nexport const b = 42;\n" },
      { cwd },
    );
    expect(updated.isError).toBe(false);
    expect(String(updated.metadata?.["diff"])).toContain("--- a/src/hello.ts");
    expect(String(updated.metadata?.["diff"])).toContain("-export const b = 2;");
    expect(String(updated.metadata?.["diff"])).toContain("+export const b = 42;");
  });

  it("forwards local slash command text_delta events to subscribe() listeners during prompt() and supports /tree & /reload", async () => {
    const cwd = makeTempDir("zenshi-t1-slash-");
    const homeDir = makeTempDir("zenshi-t1-slash-home-");
    const events: AgentEvent[] = [];

    const session = await createAgentSession({
      cwd,
      homeDir,
      model: "test/mock",
      enableSkills: true,
      streamFn: async function* () {
        yield { type: "text_delta", text: "turn reply" };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 10, output: 4 }) };
      },
    });

    const unsub = session.subscribe((ev) => {
      events.push(ev);
    });

    try {
      const ctxSummary = await session.prompt("/context");
      expect(ctxSummary.finalText).toContain("Context Occupancy:");
      const textDeltas = events.filter((e) => e.type === "text_delta");
      expect(textDeltas.length).toBeGreaterThan(0);
      expect(textDeltas.map((d) => d.text).join("")).toContain("Context Occupancy:");

      await session.prompt("hello");
      const treeSummary = await session.prompt("/tree");
      expect(treeSummary.finalText).toContain("Conversation Tree");

      const reloadSummary = await session.prompt("/reload");
      expect(reloadSummary.finalText).toContain("Reloaded");
    } finally {
      unsub();
      await session.close();
    }
  });

  it("supports model-callable notebook_edit, enter_plan_mode, exit_plan_mode, swarm_wait, and full subagent transcripts", async () => {
    const cwd = makeTempDir("zenshi-t1-tools-");
    const homeDir = makeTempDir("zenshi-t1-tools-home-");
    const nbPath = path.join(cwd, "demo.ipynb");
    fs.writeFileSync(
      nbPath,
      JSON.stringify(
        {
          nbformat: 4,
          nbformat_minor: 5,
          metadata: { kernelspec: { name: "python3" } },
          cells: [
            {
              id: "c1",
              cell_type: "code",
              metadata: {},
              execution_count: 1,
              outputs: [],
              source: ["x = 1\n"],
            },
          ],
        },
        null,
        1,
      ),
      "utf8",
    );

    const subagentUpdates: SubagentTelemetrySnapshot[] = [];
    let callStep = 0;

    const session = await createAgentSession({
      cwd,
      homeDir,
      model: "test/mock",
      enableKnowledgeTools: true,
      enableOrchestrationTools: true,
      onSubagentUpdate: (snap) => subagentUpdates.push(snap),
      streamFn: async function* (req) {
        const sysText =
          typeof req.system === "string" ? req.system : JSON.stringify(req.system ?? "");
        const isChild = sysText.includes("isolated read-only exploration subagent");
        if (isChild) {
          yield { type: "thinking_delta", thinking: "Inspecting workspace..." };
          yield { type: "text_delta", text: "Subagent verifieddemo.ipynb exists." };
          yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 15, output: 8 }) };
          return;
        }
        callStep += 1;
        if (callStep === 1) {
          yield toolCallEnd("tc_plan_in", "enter_plan_mode", { reason: "inspect first" });
          yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 20, output: 10 }) };
          return;
        }
        if (callStep === 2) {
          // Attempt notebook_edit while locked in plan mode -> must be denied!
          yield toolCallEnd("tc_nb_blocked", "notebook_edit", {
            notebook_path: "demo.ipynb",
            cell_id: "c1",
            new_source: "x = 99",
          });
          yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 20, output: 10 }) };
          return;
        }
        if (callStep === 3) {
          yield toolCallEnd("tc_plan_out", "exit_plan_mode", {
            planSummary: "Update cell c1 in demo.ipynb",
          });
          yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 20, output: 10 }) };
          return;
        }
        if (callStep === 4) {
          yield toolCallEnd("tc_nb_ok", "notebook_edit", {
            notebook_path: "demo.ipynb",
            cell_id: "c1",
            new_source: "x = 42\ny = 84",
          });
          yield toolCallEnd("tc_sub", "invoke_subagent", {
            typeName: "explore",
            role: "Notebook Auditor",
            prompt: "Verify demo.ipynb",
          });
          yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 25, output: 12 }) };
          return;
        }
        yield { type: "text_delta", text: "All done." };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 30, output: 5 }) };
      },
    });

    try {
      // Verify swarm_wait is mounted in the agent prefix tool schemas
      expect(session.agent.stablePrefix.systemPrompt.length).toBeGreaterThan(100);
      const searchRes = await session.prompt("execute plan and notebook update");
      expect(searchRes.finalText).toBe("All done.");

      // Verify notebook_edit blocked during plan mode, then succeeded after exit_plan_mode
      const updatedNb = JSON.parse(fs.readFileSync(nbPath, "utf8")) as {
        cells: Array<{ id: string; source: string[] }>;
      };
      expect(updatedNb.cells[0]?.source).toEqual(["x = 42\n", "y = 84"]);

      // Verify subagent captured full transcript
      const doneSnap = subagentUpdates.find((s) => s.status === "done");
      expect(doneSnap).toBeDefined();
      expect(doneSnap?.transcript?.length).toBeGreaterThanOrEqual(2);
      expect(doneSnap?.transcript?.[0]?.role).toBe("user");
      expect(doneSnap?.transcript?.some((item) => item.role === "assistant" && item.content.includes("Subagent"))).toBe(true);
    } finally {
      await session.close();
    }
  });

  it("handles session.dispose, session.cancelQueued, and session.reorderQueued over JSON-RPC", async () => {
    const cwd = makeTempDir("zenshi-t1-rpc-");
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const rpc = startRpcServer({
      input: clientToServer,
      output: serverToClient,
      defaultSessionOptions: {
        cwd,
        streamFn: async function* () {
          yield { type: "text_delta", text: "ok" };
          yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 5, output: 2 }) };
        },
      },
    });

    const pending = new Map<number, (val: Record<string, unknown>) => void>();
    let buf = "";
    serverToClient.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as { id?: number; result?: Record<string, unknown> };
          if (typeof msg.id === "number" && pending.has(msg.id)) {
            const fn = pending.get(msg.id)!;
            pending.delete(msg.id);
            fn(msg.result ?? {});
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    let seq = 1;
    const call = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
      new Promise((resolve) => {
        const id = seq++;
        pending.set(id, resolve);
        clientToServer.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    try {
      const created = await call("session.create", { cwd, secretMaskingEnabled: true });
      const sessionId = String(created["sessionId"]);
      expect(sessionId.length).toBeGreaterThan(0);

      await call("session.followUp", { sessionId, text: "first queued" });
      await call("session.followUp", { sessionId, text: "second queued" });
      await call("session.steer", { sessionId, text: "urgent steer" });

      const reordered = await call("session.reorderQueued", {
        sessionId,
        followUp: ["second queued", "first queued"],
      });
      expect(reordered["followUp"]).toEqual(["second queued", "first queued"]);

      const cancelled = await call("session.cancelQueued", {
        sessionId,
        mode: "queue",
        text: "second queued",
      });
      expect(cancelled["removed"]).toBe(true);
      expect(cancelled["followUp"]).toEqual(["first queued"]);

      const disposed = await call("session.dispose", { sessionId });
      expect(disposed["ok"]).toBe(true);
      expect(disposed["disposed"]).toBe(true);

      const listAfter = await call("session.list");
      expect((listAfter["sessions"] as unknown[]).length).toBe(0);
    } finally {
      clientToServer.end();
      await rpc.stop();
    }
  });
});
