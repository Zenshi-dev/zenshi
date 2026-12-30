import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import type { AgentEvent, StreamGeneratorFn } from "@zenshi/core";
import {
  createAgentSession,
  createKnowledgeToolset,
  startRpcServer,
  type ExecutionPolicyChangedContext,
  type ExecutionSandboxPolicy,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type TodoSnapshot,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeWorkDir(prefix = "zenshi-steps-plan-mcp-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function writeTestMcpServerScript(dir: string): string {
  const scriptPath = path.join(dir, "mock-mcp-resources.mjs");
  fs.writeFileSync(
    scriptPath,
    [
      'import readline from "node:readline";',
      "const rl = readline.createInterface({ input: process.stdin });",
      "const RESOURCES = {",
      '  "memo://arch": { mimeType: "text/markdown", text: "# Architecture Spec\\nZero-copy IPC pipeline." },',
      '  "memo://api": { mimeType: "application/json", text: "{\\"version\\":2,\\"ok\\":true}" },',
      '  "memo://notes": { mimeType: "text/plain", text: "Release checklist v1" },',
      '  "memo://extra": { mimeType: "text/plain", text: "Fourth resource beyond 3-cap" },',
      "};",
      'rl.on("line", (line) => {',
      "  if (!line.trim()) return;",
      "  const msg = JSON.parse(line);",
      "  if (msg.id === undefined) return;",
      '  if (msg.method === "initialize") {',
      '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "docs", version: "1.0.0" } } }) + "\\n");',
      '  } else if (msg.method === "tools/list") {',
      '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } }) + "\\n");',
      '  } else if (msg.method === "resources/list") {',
      '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { resources: [',
      '      { uri: "memo://arch", name: "Architecture", description: "Core IPC spec", mimeType: "text/markdown" },',
      '      { uri: "memo://api", name: "API Contract", mimeType: "application/json" },',
      '      { uri: "memo://notes", name: "Release Notes", mimeType: "text/plain" },',
      '      { uri: "memo://extra", name: "Extra Doc", mimeType: "text/plain" }',
      '    ] } }) + "\\n");',
      '  } else if (msg.method === "resources/read") {',
      "    const found = RESOURCES[msg.params?.uri];",
      "    if (!found) {",
      '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Resource not found" } }) + "\\n");',
      "    } else {",
      '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { contents: [{ uri: msg.params.uri, mimeType: found.mimeType, text: found.text }] } }) + "\\n");',
      "    }",
      "  }",
      "});",
    ].join("\n"),
    "utf8",
  );
  return scriptPath;
}

describe("First-class update_steps & update_focus tools, Plan Mode policy sync, and MCP resource APIs", () => {
  it("unifies update_steps, update_focus, and todo_list on the shared SessionTodoStore with live callbacks", async () => {
    const cwd = makeWorkDir("zenshi-steps-unit-");
    const homeDir = makeWorkDir("zenshi-steps-home-");
    const updates: TodoSnapshot[] = [];

    const { tools, todoStore } = createKnowledgeToolset({
      sessionId: "sess-steps-1",
      cwd,
      homeDir,
      onTodoUpdate: (snap) => updates.push(snap),
    });

    const updateSteps = tools.find((t) => t.schema.name === "update_steps")!;
    const updateFocus = tools.find((t) => t.schema.name === "update_focus")!;
    const todoList = tools.find((t) => t.schema.name === "todo_list")!;
    expect(updateSteps).toBeDefined();
    expect(updateFocus).toBeDefined();
    expect(todoList).toBeDefined();

    const ctx = { cwd };

    // 1. update_focus fires onTodoUpdate immediately and returns "OK"
    const focusRes = await updateFocus.execute(
      { focus: "Inspecting authentication middleware" },
      ctx,
    );
    expect(focusRes.isError).toBe(false);
    expect(focusRes.content).toBe("OK");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.focus).toBe("Inspecting authentication middleware");

    // 2. update_steps sets ordered 1..N steps, normalizes "done" -> "completed", and preserves skipped/failed
    const stepsRes = await updateSteps.execute(
      {
        steps: [
          { title: "Read auth types", status: "done" },
          { title: "Migrate legacy session token", status: "skipped" },
          { title: "Patch refresh endpoint", status: "in_progress" },
          { title: "Verify regression suite", status: "failed" },
          { title: "Publish release notes", status: "pending" },
        ],
      },
      ctx,
    );
    expect(stepsRes.isError).toBe(false);
    expect(stepsRes.content).toBe("Updated steps (1/5 done).");
    expect(updates).toHaveLength(2);

    const latest = todoStore.getSnapshot();
    expect(latest.focus).toBe("Inspecting authentication middleware");
    expect(latest.items).toEqual([
      { id: "1", content: "Read auth types", status: "completed" },
      { id: "2", content: "Migrate legacy session token", status: "skipped" },
      { id: "3", content: "Patch refresh endpoint", status: "in_progress" },
      { id: "4", content: "Verify regression suite", status: "failed" },
      { id: "5", content: "Publish release notes", status: "pending" },
    ]);

    // 3. todo_list reads & merges seamlessly on the exact same store
    const mergeRes = await todoList.execute(
      {
        merge: true,
        todos: [
          { id: "3", content: "Patch refresh endpoint", status: "done" },
          { id: "4", content: "Verify regression suite", status: "completed" },
        ],
      },
      ctx,
    );
    expect(mergeRes.isError).toBe(false);
    expect(mergeRes.content).toContain("Focus: Inspecting authentication middleware");
    expect(todoStore.getSnapshot().items.filter((i) => i.status === "completed")).toHaveLength(3);

    // 4. Verify multi-step guidance is injected into SDK staticInstructions when knowledge tools are enabled
    let seenSystem = "";
    const session = await createAgentSession({
      cwd,
      homeDir,
      enableKnowledgeTools: true,
      streamFn: async function* (req) {
        seenSystem = typeof req.system === "string" ? req.system : JSON.stringify(req.system ?? "");
        yield { type: "text_delta", text: "Ready." };
        yield {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 20, output: 5 }),
        };
      },
    });
    await session.prompt("Hello");
    expect(seenSystem).toContain("update_steps");
    expect(seenSystem).toContain("update_focus");
    expect(seenSystem).toContain("3+ distinct steps");
    await session.close();
  });

  it("pre-activates plan tools when executionPolicy.policy === 'plan', stores plan metadata, and emits execution.policy_changed over SDK & RPC", async () => {
    const cwd = makeWorkDir("zenshi-plan-sync-");
    const homeDir = makeWorkDir("zenshi-plan-home-");
    const policyChanges: Array<{
      policy: ExecutionSandboxPolicy;
      context?: ExecutionPolicyChangedContext;
    }> = [];
    const seenFirstTurnTools: string[] = [];
    const toolEndEvents: Array<Extract<AgentEvent, { type: "tool_execution_end" }>> = [];

    let turnStep = 0;
    const mockStream: StreamGeneratorFn = async function* (req) {
      turnStep += 1;
      if (turnStep === 1) {
        seenFirstTurnTools.push(...(req.tools ?? []).map((t) => t.name));
        yield makeToolCallEnd("tc_exit_plan", "exit_plan_mode", {
          planSummary: "1. Update parser.ts\n2. Run unit tests",
        });
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 40, output: 15 }),
        };
        return;
      }
      if (turnStep === 2) {
        // After approval, policy transitioned from "plan" -> "accept-edits", so write succeeds auto-approved!
        yield makeToolCallEnd("tc_write_after_plan", "write", {
          path: "implemented.txt",
          content: "plan approved and executed\n",
        });
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 50, output: 15 }),
        };
        return;
      }
      yield { type: "text_delta", text: "Implementation complete." };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 60, output: 10 }),
      };
    };

    const handle = await createAgentSession({
      cwd,
      homeDir,
      enableKnowledgeTools: true,
      executionPolicy: { policy: "plan" },
      onApprovalRequest: async (req) => {
        if (req.toolName === "exit_plan_mode") return "accept";
        return "decline";
      },
      onExecutionPolicyChanged: (policy, context) => {
        policyChanges.push({ policy, ...(context ? { context } : {}) });
      },
      streamFn: mockStream,
    });

    handle.subscribe((ev) => {
      if (ev.type === "tool_execution_end") {
        toolEndEvents.push(ev);
      }
    });

    // Prompt WITHOUT "/plan" keyword — plan tools must STILL be pre-activated because policy === "plan"!
    const summary = await handle.prompt("Design and implement the parser fix");
    expect(summary.finalText).toBe("Implementation complete.");
    expect(seenFirstTurnTools).toContain("enter_plan_mode");
    expect(seenFirstTurnTools).toContain("exit_plan_mode");

    expect(policyChanges).toHaveLength(1);
    expect(policyChanges[0]?.policy.policy).toBe("accept-edits");
    expect(policyChanges[0]?.context?.planFilePath).toBeTruthy();
    expect(fs.existsSync(policyChanges[0]!.context!.planFilePath!)).toBe(true);

    const exitPlanEvent = toolEndEvents.find((e) => e.name === "exit_plan_mode");
    expect(exitPlanEvent?.result.metadata).toMatchObject({
      approved: true,
      planFilePath: policyChanges[0]?.context?.planFilePath,
      planSummary: "1. Update parser.ts\n2. Run unit tests",
    });
    expect(fs.readFileSync(path.join(cwd, "implemented.txt"), "utf8")).toContain(
      "plan approved and executed",
    );
    await handle.close();

    // Also verify JSON-RPC server emits `execution.policy_changed` notification when exit_plan_mode is approved!
    const rpcCwd = makeWorkDir("zenshi-plan-rpc-");
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const frames: Array<JsonRpcRequest | JsonRpcResponse | JsonRpcNotification> = [];

    let lineBuf = "";
    serverToClient.on("data", (chunk: Buffer | string) => {
      lineBuf += chunk.toString();
      let nl = lineBuf.indexOf("\n");
      while (nl !== -1) {
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (line) {
          const parsed = JSON.parse(line) as JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;
          frames.push(parsed);
          if ("method" in parsed && parsed.method === "approval.request" && "id" in parsed && parsed.id) {
            clientToServer.write(
              `${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { decision: "accept" } })}\n`,
            );
          }
        }
        nl = lineBuf.indexOf("\n");
      }
    });

    let rpcTurn = 0;
    const rpc = startRpcServer({
      input: clientToServer,
      output: serverToClient,
      defaultSessionOptions: {
        cwd: rpcCwd,
        homeDir,
        streamFn: async function* () {
          rpcTurn += 1;
          if (rpcTurn === 1) {
            yield makeToolCallEnd("tc_rpc_exit", "exit_plan_mode", {
              planSummary: "RPC approved plan",
            });
            yield {
              type: "done",
              stopReason: "tool_use",
              usage: createTokenUsage({ input: 25, output: 10 }),
            };
            return;
          }
          yield { type: "text_delta", text: "RPC unlocked." };
          yield {
            type: "done",
            stopReason: "end_turn",
            usage: createTokenUsage({ input: 30, output: 8 }),
          };
        },
      },
    });

    const waitForResponse = async (id: string): Promise<JsonRpcResponse> => {
      for (let i = 0; i < 100; i += 1) {
        const hit = frames.find(
          (f): f is JsonRpcResponse => "id" in f && f.id === id && !("method" in f),
        );
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Timed out waiting for RPC response ${id}`);
    };

    clientToServer.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: "req-create",
        method: "session.create",
        params: { cwd: rpcCwd, executionPolicy: { policy: "plan" } },
      })}\n`,
    );
    const createdResp = await waitForResponse("req-create");
    expect(createdResp.error).toBeUndefined();

    clientToServer.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: "req-prompt",
        method: "session.prompt",
        params: { prompt: "Propose plan now" },
      })}\n`,
    );
    const promptResp = await waitForResponse("req-prompt");
    expect(promptResp.error).toBeUndefined();

    const policyNotif = frames.find(
      (f): f is JsonRpcNotification =>
        "method" in f && f.method === "execution.policy_changed",
    );
    expect(policyNotif).toBeDefined();
    expect(policyNotif?.params).toMatchObject({
      policy: "accept-edits",
      planSummary: "RPC approved plan",
    });
    expect((policyNotif?.params as Record<string, unknown>)["planFilePath"]).toBeTruthy();

    await rpc.stop();
  });

  it("exposes listMcpResources & readMcpResource on SDK + JSON-RPC and hydrates @mcp:<server>:<uri> & @mcp:<server>/<uri> mentions (capped at 3)", async () => {
    const cwd = makeWorkDir("zenshi-mcp-res-");
    const homeDir = makeWorkDir("zenshi-mcp-home-");
    const serverScript = writeTestMcpServerScript(cwd);

    const zenshiDir = path.join(cwd, ".zenshi");
    fs.mkdirSync(zenshiDir, { recursive: true });
    fs.writeFileSync(
      path.join(zenshiDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          docs: {
            transport: "stdio",
            command: process.execPath,
            args: [serverScript],
          },
        },
      }),
      "utf8",
    );

    const seenUserMessages: string[] = [];
    const handle = await createAgentSession({
      cwd,
      homeDir,
      enableMcpTools: true,
      streamFn: async function* (req) {
        const lastMsg = req.messages[req.messages.length - 1];
        seenUserMessages.push(
          typeof lastMsg?.content === "string"
            ? lastMsg.content
            : JSON.stringify(lastMsg?.content ?? ""),
        );
        yield { type: "text_delta", text: "Hydrated MCP resources inspected." };
        yield {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 50, output: 10 }),
        };
      },
    });

    // 1. Direct SDK methods: listMcpResources() & readMcpResource()
    const listed = await handle.listMcpResources();
    expect(listed).toHaveLength(4);
    expect(listed[0]).toEqual({
      server: "docs",
      uri: "memo://arch",
      name: "Architecture",
      description: "Core IPC spec",
      mimeType: "text/markdown",
    });

    const readArch = await handle.readMcpResource("docs", "memo://arch");
    expect(readArch).toEqual({
      server: "docs",
      uri: "memo://arch",
      content: "# Architecture Spec\nZero-copy IPC pipeline.",
      mimeType: "text/markdown",
    });

    // 2. Prompt hydration supports both @mcp:<server>:<uri> and @mcp:<server>/<uri> and caps at 3 resources
    await handle.prompt(
      "Compare @mcp:docs:memo://arch with @mcp:docs/memo://api, @mcp:docs:memo://notes, and @mcp:docs:memo://extra.",
    );
    expect(seenUserMessages[0]).toContain(
      "[Referenced MCP Resource @mcp:docs:memo://arch]",
    );
    expect(seenUserMessages[0]).toContain("Zero-copy IPC pipeline.");
    expect(seenUserMessages[0]).toContain(
      "[Referenced MCP Resource @mcp:docs:memo://api]",
    );
    expect(seenUserMessages[0]).toContain('\\"version\\":2');
    expect(seenUserMessages[0]).toContain(
      "[Referenced MCP Resource @mcp:docs:memo://notes]",
    );
    // 4th mention is capped at 3
    expect(seenUserMessages[0]).not.toContain(
      "[Referenced MCP Resource @mcp:docs:memo://extra]",
    );
    await handle.close();

    // 3. JSON-RPC `mcp.listResources` and `mcp.readResource`
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const rpcFrames: JsonRpcResponse[] = [];
    let buf = "";
    serverToClient.on("data", (chunk: Buffer | string) => {
      buf += chunk.toString();
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const parsed = JSON.parse(line) as JsonRpcResponse;
          if ("id" in parsed && parsed.id !== undefined) {
            rpcFrames.push(parsed);
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    const rpc = startRpcServer({
      input: clientToServer,
      output: serverToClient,
      defaultSessionOptions: {
        cwd,
        homeDir,
        streamFn: async function* () {
          yield { type: "text_delta", text: "ok" };
          yield { type: "done", stopReason: "end_turn" };
        },
      },
    });

    const sendRpc = async (id: string, method: string, params: Record<string, unknown>) => {
      clientToServer.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      for (let i = 0; i < 120; i += 1) {
        const hit = rpcFrames.find((f) => f.id === id);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`RPC timeout for ${method}`);
    };

    const sResp = await sendRpc("m1", "session.create", { cwd, enableMcpTools: true });
    expect(sResp.error).toBeUndefined();

    const listResp = await sendRpc("m2", "mcp.listResources", {});
    expect(listResp.error).toBeUndefined();
    const listResult = listResp.result as {
      resources: Array<{ server: string; uri: string; name?: string }>;
    };
    expect(listResult.resources).toHaveLength(4);
    expect(listResult.resources[0]?.uri).toBe("memo://arch");

    const readResp = await sendRpc("m3", "mcp.readResource", {
      server: "docs",
      uri: "memo://api",
    });
    expect(readResp.error).toBeUndefined();
    expect(readResp.result).toEqual({
      server: "docs",
      uri: "memo://api",
      content: '{"version":2,"ok":true}',
      mimeType: "application/json",
    });

    await rpc.stop();
  });

  it("activates updated /plan and /grill-me built-in skill instructions (exit_plan_mode & ask_question) with short frontmatter descriptions", async () => {
    const cwd = makeWorkDir("zenshi-skill-prompts-");
    const homeDir = makeWorkDir("zenshi-skill-prompts-home-");

    const handle = await createAgentSession({
      cwd,
      homeDir,
      enableSkills: true,
      streamFn: async function* () {
        yield { type: "text_delta", text: "ok" };
        yield { type: "done", stopReason: "end_turn" };
      },
    });

    const skills = await handle.listSkills();
    const planSkill = skills.find((s) => s.name === "plan");
    const grillSkill = skills.find((s) => s.name === "grill-me");
    expect(planSkill).toBeDefined();
    expect(planSkill!.description.length).toBeLessThanOrEqual(52);
    expect(grillSkill).toBeDefined();
    expect(grillSkill!.description.length).toBeLessThanOrEqual(52);

    const expandedPlan = await handle.expandSlashSkillPrompt("/plan Refactor parser");
    expect(expandedPlan.matchedSkill).toBe("plan");
    expect(expandedPlan.expandedPrompt).toContain("exit_plan_mode");
    expect(expandedPlan.expandedPrompt).toContain("planSummary");

    const expandedGrill = await handle.expandSlashSkillPrompt("/grill-me Build auth service");
    expect(expandedGrill.matchedSkill).toBe("grill-me");
    expect(expandedGrill.expandedPrompt).toContain("ask_question");
    expect(expandedGrill.expandedPrompt).toContain("5-Dimension Completeness Checklist");

    await handle.close();
  });
});
