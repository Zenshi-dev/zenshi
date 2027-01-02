import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import type { StreamGeneratorFn } from "@zenshi/core";
import {
  createAgentSession,
  createWebTools,
  htmlToCleanMarkdown,
  startRpcServer,
  type SubagentTelemetrySnapshot,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-orch-test-"));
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

describe("Orchestration tools: Subagents, Swarm, AskQuestion & Background Tasks", () => {
  it("spawns parallel isolated explore subagents, blocks writes in read-only profile, and emits telemetry", async () => {
    const cwd = makeWorkDir();
    fs.writeFileSync(path.join(cwd, "alpha.txt"), "ALPHA_CONTENT\n", "utf8");
    fs.writeFileSync(path.join(cwd, "beta.txt"), "BETA_CONTENT\n", "utf8");

    const subTelemetry: SubagentTelemetrySnapshot[] = [];
    const subagentRequestMeta: Array<Readonly<Record<string, string>> | undefined> = [];
    const mainRequestMeta: Array<Readonly<Record<string, string>> | undefined> = [];

    const mockStream: StreamGeneratorFn = async function* (req) {
      const lastMsg = req.messages[req.messages.length - 1];
      const msgText = JSON.stringify(lastMsg ?? {});
      const sysStr = typeof req.system === "string" ? req.system : JSON.stringify(req.system ?? "");
      const isSubagent = sysStr.includes("read-only exploration subagent");
      if (isSubagent) subagentRequestMeta.push(req.metadata);
      else mainRequestMeta.push(req.metadata);

      if (!isSubagent) {
        const hasToolResult = req.messages.some((m) => m.role === "tool");
        if (!hasToolResult) {
          yield makeToolCallEnd("tc_sub_1", "invoke_subagent", {
            typeName: "explore",
            role: "Alpha Reader",
            prompt: "Read alpha.txt and try writing hack.txt",
          });
          yield makeToolCallEnd("tc_sub_2", "invoke_subagent", {
            typeName: "explore",
            role: "Beta Reader",
            prompt: "Read beta.txt",
          });
          yield {
            type: "done",
            stopReason: "tool_use",
            usage: createTokenUsage({ input: 100, output: 30 }),
          };
          return;
        }
        yield { type: "text_delta", text: "Synthesized both subagent findings." };
        yield {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 180, output: 20 }),
        };
        return;
      }

      const hasSubTool = req.messages.some((m) => m.role === "tool");
      if (!hasSubTool) {
        if (msgText.includes("alpha.txt")) {
          yield makeToolCallEnd("sub_read_a", "read", { path: "alpha.txt" });
          yield makeToolCallEnd("sub_blocked_w", "write", {
            path: "hack.txt",
            content: "forbidden",
          });
        } else {
          yield makeToolCallEnd("sub_read_b", "read", { path: "beta.txt" });
        }
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 60, output: 15 }),
        };
        return;
      }

      yield {
        type: "text_delta",
        text: msgText.includes("ALPHA_CONTENT") ? "Found ALPHA" : "Found BETA",
      };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 90, output: 12 }),
      };
    };

    const handle = await createAgentSession({
      cwd,
      streamFn: mockStream,
      enableSearchTools: true,
      enableOrchestrationTools: true,
      onSubagentUpdate: (snap) => subTelemetry.push(snap),
    });

    const summary = await handle.prompt("Survey alpha and beta in parallel");
    expect(summary.finalText).toContain("Synthesized both subagent findings.");
    expect(fs.existsSync(path.join(cwd, "hack.txt"))).toBe(false);

    const doneSnapshots = subTelemetry.filter((s) => s.status === "done");
    expect(doneSnapshots).toHaveLength(2);
    expect(doneSnapshots.map((s) => s.role).sort()).toEqual(["Alpha Reader", "Beta Reader"]);
    expect(mainRequestMeta.length).toBeGreaterThan(0);
    expect(mainRequestMeta[0]?.["workspace"]).toBe(cwd);
    expect(subagentRequestMeta.length).toBeGreaterThanOrEqual(2);
    for (const meta of subagentRequestMeta) {
      expect(meta?.["isSubagent"]).toBe("true");
      expect(meta?.["role"]).toBe("subagent");
      expect(meta?.["parentSessionId"]).toBeTruthy();
      expect(meta?.["workspace"]).toBe(cwd);
    }
    await handle.close();
  });

  it("handles bidirectional ask_question over JSON-RPC App-Server and initializes Swarm board", async () => {
    const cwd = makeWorkDir();
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    const mockStream: StreamGeneratorFn = async function* (req) {
      const hasTool = req.messages.some((m) => m.role === "tool");
      if (!hasTool) {
        yield makeToolCallEnd("tc_q1", "ask_question", {
          questions: [
            {
              question: "Target runtime?",
              options: ["Node.js 22", "Bun"],
            },
          ],
        });
        yield makeToolCallEnd("tc_sw1", "post_message", {
          text: "@all [done] Architecture chosen",
        });
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 80, output: 25 }),
        };
        return;
      }

      const lastToolText = JSON.stringify(req.messages.filter((m) => m.role === "tool"));
      yield { type: "text_delta", text: `Confirmed choice from: ${lastToolText}` };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 120, output: 18 }),
      };
    };

    const rpc = startRpcServer({
      input: clientToServer,
      output: serverToClient,
      defaultSessionOptions: { streamFn: mockStream },
    });

    const responses = new Map<number, Record<string, unknown>>();
    let buffer = "";
    serverToClient.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
        if (!line) continue;
        const frame = JSON.parse(line) as Record<string, unknown>;
        if (frame["method"] === "question.request" && typeof frame["id"] === "string") {
          clientToServer.write(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: frame["id"],
              result: { answers: { q_1: ["Node.js 22"] } },
            })}\n`,
          );
        } else if (typeof frame["id"] === "number") {
          responses.set(frame["id"], frame);
        }
      }
    });

    const callRpc = async (id: number, method: string, params: Record<string, unknown>) => {
      clientToServer.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      while (!responses.has(id)) {
        await new Promise((r) => setTimeout(r, 15));
      }
      return responses.get(id)!;
    };

    const created = await callRpc(1, "session.create", { cwd });
    const sessionId = (created["result"] as { sessionId: string }).sessionId;

    const prompted = await callRpc(2, "session.prompt", {
      sessionId,
      prompt: "Clarify runtime and post to swarm board",
    });
    const finalText = (prompted["result"] as { finalText: string }).finalText;
    expect(finalText).toContain("Node.js 22");
    const scope = createHash("sha256").update(sessionId).digest("hex");
    expect(fs.existsSync(path.join(cwd, ".zenshi", "swarm", "sessions", scope, "board.jsonl"))).toBe(true);

    await rpc.stop();
  });

  it("executes built-in zero-config Exa web_search, code_search, web_fetch with resilient fallback, and expands /goal skill", async () => {
    const cwd = makeWorkDir();
    let exaShouldFail = false;

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("mcp.exa.ai/mcp")) {
        if (exaShouldFail) {
          return new Response("Upstream overloaded", { status: 503 });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        const toolName = body.params?.name;
        if (toolName === "web_search_exa") {
          const sse = [
            "event: message",
            `data: ${JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                content: [
                  {
                    type: "text",
                    text: "Title: Electron 35 Release Notes\nURL: https://www.electronjs.org/blog/electron-35-0\nText: Chromium 134 and Node 22 upgrade.",
                  },
                ],
              },
            })}`,
            "",
          ].join("\n");
          return new Response(sse, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (toolName === "get_code_context_exa") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                content: [
                  {
                    type: "text",
                    text: "```ts\nconst win = new BrowserWindow({ titleBarOverlay: true });\n```",
                  },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("Not mocked", { status: 404 });
      }

      if (url.includes("lite.duckduckgo.com")) {
        return new Response(
          `<html><body>
            <a class="result-link" href="https://nodejs.org/en/about">Node.js Runtime</a>
            <table><tr><td class="result-snippet">Asynchronous event-driven JS runtime.</td></tr></table>
          </body></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }

      if (url === "http://localhost:8080/docs") {
        return new Response(
          `<!doctype html><html><head><script>window.secret=1;</script><style>.x{color:red}</style></head>
           <body><h1>API Guide</h1><p>Read <a href="https://example.com/spec">the spec</a>.</p>
           <pre><code>npm test</code></pre></body></html>`,
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }

      return new Response("Not found", { status: 404 });
    };

    const tools = createWebTools({ fetch: mockFetch });
    const webSearch = tools.find((t) => t.schema.name === "web_search")!;
    const codeSearch = tools.find((t) => t.schema.name === "code_search")!;
    const webFetch = tools.find((t) => t.schema.name === "web_fetch")!;

    const ctx = { cwd, toolCallId: "tc_web_1" };

    // 1. Exa zero-key MCP SSE web_search
    const res1 = await webSearch.execute({ query: "Electron 35 release" }, ctx);
    expect(res1.isError).toBe(false);
    expect(res1.content).toContain("Electron 35 Release Notes");
    expect(res1.metadata?.["provider"]).toBe("exa-mcp");

    // 2. Exa get_code_context_exa code_search
    const res2 = await codeSearch.execute({ query: "BrowserWindow titleBarOverlay" }, ctx);
    expect(res2.isError).toBe(false);
    expect(res2.content).toContain("titleBarOverlay");
    expect(res2.metadata?.["provider"]).toBe("exa-code-context");

    // 3. Automatic zero-key fallback when Exa endpoint is unreachable
    exaShouldFail = true;
    const res3 = await webSearch.execute({ query: "Node.js runtime" }, ctx);
    expect(res3.isError).toBe(false);
    expect(res3.content).toContain("Node.js Runtime");
    expect(res3.metadata?.["provider"]).toBe("ddg-fallback");

    // 4. Clean HTML-to-Markdown web_fetch stripping scripts & styles
    const res4 = await webFetch.execute({ url: "http://localhost:8080/docs" }, ctx);
    expect(res4.isError).toBe(false);
    expect(res4.content).toContain("# API Guide");
    expect(res4.content).toContain("[the spec](https://example.com/spec)");
    expect(res4.content).toContain("npm test");
    expect(res4.content).not.toContain("window.secret");

    expect(htmlToCleanMarkdown("<h2>Hello</h2><script>bad()</script>")).toBe("## Hello");

    // 5. /goal autonomous verification skill expansion + web tool mounting in AgentSession
    const handle = await createAgentSession({
      cwd,
      fetch: mockFetch,
      enableWebTools: true,
      streamFn: async function* () {
        yield { type: "text_delta", text: "ok" };
        yield {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 10, output: 2 }),
        };
      },
    });
    const expanded = await handle.expandSlashSkillPrompt("/goal Make all tests pass");
    expect(expanded.matchedSkill).toBe("goal");
    expect(expanded.expandedPrompt).toContain("Phase 2: Iterative Execute -> Verify -> Self-Heal Loop");
    await handle.close();
  });

  it("Issue #89 & #91: swarm add forwards reasoningEffort without altering model and respects inherited effort when omitted", async () => {
    const cwd = makeWorkDir();
    const recordedEfforts: Array<{ model: string; effort?: string; sys: string }> = [];

    const mockStream: StreamGeneratorFn = async function* (req) {
      const sysStr = typeof req.system === "string" ? req.system : JSON.stringify(req.system ?? "");
      const isWorker = sysStr.includes("You are Swarm worker");
      if (isWorker) {
        recordedEfforts.push({
          model: req.model,
          ...(req.reasoningEffort !== undefined ? { effort: req.reasoningEffort } : {}),
          sys: sysStr,
        });
        yield { type: "text_delta", text: "done" };
        yield {
          type: "done",
          stopReason: "end_turn",
          usage: createTokenUsage({ input: 10, output: 5 }),
        };
        return;
      }

      const hasTool = req.messages.some((m) => m.role === "tool");
      if (!hasTool) {
        yield makeToolCallEnd("tc_sw_e1", "swarm", {
          action: "add",
          name: "alpha",
          brief: "Alpha task",
          reasoningEffort: "xhigh",
        });
        yield makeToolCallEnd("tc_sw_e2", "swarm", {
          action: "add",
          name: "beta",
          brief: "Beta task",
        });
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 20, output: 10 }),
        };
        return;
      }

      yield { type: "text_delta", text: "Both workers launched." };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 20, output: 5 }),
      };
    };

    const handle = await createAgentSession({
      cwd,
      model: "group/default-main",
      reasoningEffort: "low",
      subagentReasoningEffort: "medium",
      enableOrchestrationTools: true,
      streamFn: mockStream,
    });

    await handle.prompt("Launch alpha with xhigh effort and beta with default effort");
    const deadline = Date.now() + 4000;
    while (recordedEfforts.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    const alphaCall = recordedEfforts.find((r) => r.sys.includes("@alpha"));
    const betaCall = recordedEfforts.find((r) => r.sys.includes("@beta"));

    expect(alphaCall?.model).toBe("group/default-main");
    expect(alphaCall?.effort).toBe("xhigh");
    expect(betaCall?.model).toBe("group/default-main");
    expect(betaCall?.effort).toBe("medium");

    await handle.close();
  });
});
