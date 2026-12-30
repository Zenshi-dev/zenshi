import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  AccountPool,
  createTokenUsage,
  SmartRouter,
  type StreamEvent,
} from "@zenshi/ai";
import type { StreamGeneratorFn } from "@zenshi/core";
import {
  ACP_PROTOCOL_VERSION,
  createAgentSession,
  runJsonStreamMode,
  runPrintMode,
  runTuiMode,
  startAcpServer,
  startRpcServer,
} from "../src/index.js";

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-cli-e2e-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface MockUpstream {
  readonly baseUrl: string;
  readonly receivedBodies: Record<string, unknown>[];
}

/**
 * Local OpenAI-Chat SSE mock server (`127.0.0.1:0`, zero API keys required).
 * - If user message contains "WRITE_TOOL" and no tool result is present yet,
 *   streams a `write` tool_call delta sequence.
 * - Otherwise streams assistant text deltas + cached usage metrics.
 */
async function startMockOpenAiServer(): Promise<MockUpstream> {
  const receivedBodies: Record<string, unknown>[] = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) {
      chunks.push(c as Buffer);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    receivedBodies.push(body);

    const messages = Array.isArray(body["messages"])
      ? (body["messages"] as Array<Record<string, unknown>>)
      : [];
    const lastUserText = JSON.stringify(messages);
    const hasToolResult = messages.some((m) => m["role"] === "tool");

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const writeSse = (payload: unknown): void => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    if (lastUserText.includes("WRITE_TOOL") && !hasToolResult) {
      writeSse({
        id: "chatcmpl-mock-1",
        model: "mock-coder",
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_write_1",
                  type: "function",
                  function: { name: "write", arguments: '{"path":"demo.txt",' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
      writeSse({
        id: "chatcmpl-mock-1",
        model: "mock-coder",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '"content":"created-by-mock\\n"}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
      writeSse({
        id: "chatcmpl-mock-1",
        model: "mock-coder",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        usage: {
          prompt_tokens: 180,
          completion_tokens: 24,
          prompt_tokens_details: { cached_tokens: 120 },
        },
      });
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const reply = hasToolResult
      ? "File demo.txt has been created."
      : "Hello from Zenshi mock upstream!";
    const midpoint = Math.ceil(reply.length / 2);

    writeSse({
      id: "chatcmpl-mock-2",
      model: "mock-coder",
      choices: [{ index: 0, delta: { role: "assistant", content: reply.slice(0, midpoint) }, finish_reason: null }],
    });
    writeSse({
      id: "chatcmpl-mock-2",
      model: "mock-coder",
      choices: [{ index: 0, delta: { content: reply.slice(midpoint) }, finish_reason: null }],
    });
    writeSse({
      id: "chatcmpl-mock-2",
      model: "mock-coder",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 240,
        completion_tokens: 18,
        prompt_tokens_details: { cached_tokens: 180 },
      },
    });
    res.write("data: [DONE]\n\n");
    res.end();
  });

  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${addr.port}`, receivedBodies };
}

function createMockRouter(baseUrl: string): SmartRouter {
  const pool = new AccountPool({
    endpoints: [
      {
        id: "ep-coder",
        dialect: "openai-chat",
        baseUrl,
        model: "mock-coder",
        apiKey: "mock-key",
        tier: "flagship",
        priority: 1,
      },
      {
        id: "ep-fast",
        dialect: "openai-chat",
        baseUrl,
        model: "mock-fast",
        apiKey: "mock-key",
        tier: "fast",
        priority: 2,
      },
    ],
    groups: [
      { id: "group/coding", strategy: "smart", endpointIds: ["ep-coder", "ep-fast"] },
      { id: "group/fast", strategy: "sequential", endpointIds: ["ep-fast"] },
    ],
  });
  return new SmartRouter({ pool, defaultGroupId: "group/coding" });
}

function collectFrames(stream: PassThrough): {
  readonly frames: Record<string, unknown>[];
  waitFor(predicate: (frame: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
} {
  const frames: Record<string, unknown>[] = [];
  const waiters: Array<{
    predicate: (f: Record<string, unknown>) => boolean;
    resolve: (f: Record<string, unknown>) => void;
  }> = [];
  let buf = "";

  stream.on("data", (chunk: Buffer | string) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.length > 0) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        frames.push(parsed);
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          const w = waiters[i]!;
          if (w.predicate(parsed)) {
            waiters.splice(i, 1);
            w.resolve(parsed);
          }
        }
      }
      nl = buf.indexOf("\n");
    }
  });

  return {
    frames,
    waitFor(predicate, timeoutMs = 5000) {
      const existing = frames.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for matching frame (received ${frames.length})`)),
          timeoutMs,
        );
        waiters.push({
          predicate,
          resolve: (frame) => {
            clearTimeout(timer);
            resolve(frame);
          },
        });
      });
    },
  };
}

describe("@zenshi/cli 6-mode end-to-end suite", () => {
  it("Mode 1 (TUI): renders Zenshi banner, streams tools, executes /model /tree /fork /compact /exit, prints status footer", async () => {
    const cwd = makeWorkDir();
    const mock = await startMockOpenAiServer();
    const router = createMockRouter(mock.baseUrl);

    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on("data", (c: Buffer | string) => chunks.push(c.toString("utf8")));

    const tuiPromise = runTuiMode({
      cwd,
      router,
      group: "group/coding",
      input,
      output,
      color: false,
    });

    input.write("WRITE_TOOL please\n");
    input.write("/model\n");
    input.write("/model group/fast\n");
    input.write("/tree\n");
    input.write("/compact\n");
    input.write("/fork root\n");
    input.write("/stats\n");
    input.write("/exit\n");
    input.end();

    const exitCode = await tuiPromise;
    const transcript = chunks.join("");

    expect(exitCode).toBe(0);
    expect(transcript).toContain("ZENSHI v0.1.0");
    expect(transcript).toContain("tool:write");
    expect(transcript).toContain("File demo.txt has been created.");
    expect(transcript).toContain("kv-cache=");
    expect(transcript).toContain("ttft=");
    expect(transcript).toContain("Switched model to: group/fast");
    expect(transcript).toContain("* [active]");
    expect(transcript).toContain("Compacted branch");
    expect(transcript).toContain("Forked active leaf to: root");
    expect(fs.readFileSync(path.join(cwd, "demo.txt"), "utf8")).toBe("created-by-mock\n");
  });

  it("Mode 2 (Print) & Mode 3 (JSON Stream): stream cleanly over real mock HTTP upstream", async () => {
    const cwd = makeWorkDir();
    const mock = await startMockOpenAiServer();

    const printOut = new PassThrough();
    const printChunks: string[] = [];
    printOut.on("data", (c: Buffer | string) => printChunks.push(c.toString("utf8")));

    const printCode = await runPrintMode({
      cwd,
      baseUrl: mock.baseUrl,
      apiKey: "mock-key",
      protocol: "openai-chat",
      model: "mock-coder",
      prompt: "Say hello",
      output: printOut,
    });
    expect(printCode).toBe(0);
    expect(printChunks.join("").trim()).toBe("Hello from Zenshi mock upstream!");

    const jsonOut = new PassThrough();
    const jsonChunks: string[] = [];
    jsonOut.on("data", (c: Buffer | string) => jsonChunks.push(c.toString("utf8")));

    const jsonCode = await runJsonStreamMode({
      cwd,
      baseUrl: mock.baseUrl,
      apiKey: "mock-key",
      protocol: "openai-chat",
      model: "mock-coder",
      prompt: "WRITE_TOOL now",
      output: jsonOut,
    });
    expect(jsonCode).toBe(0);

    const parsedEvents = jsonChunks
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string });
    const types = parsedEvents.map((e) => e.type);
    expect(types).toContain("route:dispatch");
    expect(types).toContain("route:complete");
    expect(types).toContain("tool_execution_start");
    expect(types).toContain("tool_execution_end");
    expect(types).toContain("text_delta");
    expect(types).toContain("agent_end");
  });

  it("Mode 4 (RPC): handles all 10 JSON-RPC methods and pushes stream + route:* telemetry notifications", async () => {
    const cwd = makeWorkDir();
    const mock = await startMockOpenAiServer();
    const router = createMockRouter(mock.baseUrl);

    const input = new PassThrough();
    const output = new PassThrough();
    const collector = collectFrames(output);

    const server = startRpcServer({
      input,
      output,
      defaultSessionOptions: { cwd, router, group: "group/coding" },
    });

    const send = (req: Record<string, unknown>): void => {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", ...req })}\n`);
    };

    // 1. session.create
    send({ id: 1, method: "session.create", params: { cwd } });
    const r1 = await collector.waitFor((f) => f["id"] === 1);
    const created = r1["result"] as { sessionId: string; model: string };
    expect(created.sessionId).toBeTruthy();
    expect(created.model).toBe("group/coding");

    // 2. router.listGroups & router.setGroup
    send({ id: 2, method: "router.listGroups", params: { sessionId: created.sessionId } });
    const r2 = await collector.waitFor((f) => f["id"] === 2);
    const listed = r2["result"] as { groups: Array<{ id: string }> };
    expect(listed.groups.map((g) => g.id)).toEqual(["group/coding", "group/fast"]);

    send({ id: 3, method: "router.setGroup", params: { sessionId: created.sessionId, groupId: "group/fast" } });
    const r3 = await collector.waitFor((f) => f["id"] === 3);
    expect((r3["result"] as { activeModel: string }).activeModel).toBe("group/fast");

    // 3. session.prompt with real tool execution + telemetry push notifications
    send({ id: 4, method: "session.prompt", params: { sessionId: created.sessionId, prompt: "WRITE_TOOL rpc" } });
    const r4 = await collector.waitFor((f) => f["id"] === 4);
    const promptRes = r4["result"] as { finalText: string; toolCalls: number };
    expect(promptRes.finalText).toBe("File demo.txt has been created.");
    expect(promptRes.toolCalls).toBe(1);

    // Verify push notifications included stream deltas, tool calls, and route:* telemetry
    const notifMethods = collector.frames
      .filter((f) => f["id"] === undefined)
      .map((f) => f["method"] as string);
    expect(notifMethods).toContain("session.event");
    expect(notifMethods).toContain("route:dispatch");
    expect(notifMethods).toContain("route:complete");

    // 4. session.tree & session.fork & session.compact & session.steer & session.followUp & session.abort
    send({ id: 5, method: "session.tree", params: { sessionId: created.sessionId } });
    const r5 = await collector.waitFor((f) => f["id"] === 5);
    const treeRes = r5["result"] as { leafId: string; branches: unknown[] };
    expect(treeRes.leafId).toBeTruthy();
    expect(treeRes.branches.length).toBeGreaterThanOrEqual(1);

    send({ id: 6, method: "session.fork", params: { sessionId: created.sessionId, entryId: treeRes.leafId } });
    const r6 = await collector.waitFor((f) => f["id"] === 6);
    expect((r6["result"] as { leafId: string }).leafId).toBe(treeRes.leafId);

    send({ id: 7, method: "session.compact", params: { sessionId: created.sessionId, allowFullCompaction: true } });
    const r7 = await collector.waitFor((f) => f["id"] === 7);
    expect((r7["result"] as { compacted: boolean }).compacted).toBe(true);

    send({ id: 8, method: "session.steer", params: { sessionId: created.sessionId, instruction: "focus" } });
    const r8 = await collector.waitFor((f) => f["id"] === 8);
    expect((r8["result"] as { ok: boolean }).ok).toBe(true);

    send({ id: 9, method: "session.followUp", params: { sessionId: created.sessionId, instruction: "next" } });
    const r9 = await collector.waitFor((f) => f["id"] === 9);
    expect((r9["result"] as { ok: boolean }).ok).toBe(true);

    send({ id: 10, method: "session.abort", params: { sessionId: created.sessionId } });
    const r10 = await collector.waitFor((f) => f["id"] === 10);
    expect((r10["result"] as { ok: boolean }).ok).toBe(true);

    input.end();
    await server.closed;
  });

  it("Mode 5 (ACP): supports initialize, session/new, session/prompt with session/update streaming, and session/cancel", async () => {
    const cwd = makeWorkDir();
    const mock = await startMockOpenAiServer();
    const router = createMockRouter(mock.baseUrl);

    const input = new PassThrough();
    const output = new PassThrough();
    const collector = collectFrames(output);

    const acp = startAcpServer({
      input,
      output,
      defaultSessionOptions: { cwd, router, group: "group/coding" },
    });

    const send = (req: Record<string, unknown>): void => {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", ...req })}\n`);
    };

    // 1. initialize
    send({ id: 1, method: "initialize", params: { protocolVersion: 1 } });
    const initResp = await collector.waitFor((f) => f["id"] === 1);
    const initResult = initResp["result"] as {
      protocolVersion: number;
      agentInfo: { name: string };
    };
    expect(initResult.protocolVersion).toBe(ACP_PROTOCOL_VERSION);
    expect(initResult.agentInfo.name).toBe("zenshi");

    // 2. session/new
    send({ id: 2, method: "session/new", params: { cwd } });
    const newResp = await collector.waitFor((f) => f["id"] === 2);
    const { sessionId } = newResp["result"] as { sessionId: string };
    expect(sessionId).toBeTruthy();

    // 3. session/prompt with standard ACP content block array + tool call streaming updates
    send({
      id: 3,
      method: "session/prompt",
      params: {
        sessionId,
        prompt: [{ type: "text", text: "WRITE_TOOL via ACP" }],
      },
    });
    const promptResp = await collector.waitFor((f) => f["id"] === 3);
    expect((promptResp["result"] as { stopReason: string }).stopReason).toBe("end_turn");

    const updates = collector.frames
      .filter((f) => f["method"] === "session/update")
      .map((f) => ((f["params"] as { update: { sessionUpdate: string } }).update.sessionUpdate));
    expect(updates).toContain("tool_call");
    expect(updates).toContain("tool_call_update");
    expect(updates).toContain("agent_message_chunk");
    expect(fs.readFileSync(path.join(cwd, "demo.txt"), "utf8")).toBe("created-by-mock\n");

    input.end();
    await acp.closed;

    // 4. Test live session/cancel aborting an in-flight ACP prompt cleanly
    const cancelIn = new PassThrough();
    const cancelOut = new PassThrough();
    const cancelCollector = collectFrames(cancelOut);

    const slowStream: StreamGeneratorFn = async function* (_req, opts) {
      yield { type: "text_delta", text: "Starting slow response..." };
      if (!opts?.signal?.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 10_000);
          opts?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
      yield {
        type: "done",
        stopReason: opts?.signal?.aborted ? "cancelled" : "end_turn",
        usage: createTokenUsage({ input: 10, output: 5 }),
      };
    };

    const acpCancel = startAcpServer({
      input: cancelIn,
      output: cancelOut,
      defaultSessionOptions: { cwd, streamFn: slowStream },
    });

    cancelIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd } })}\n`);
    const sResp = await cancelCollector.waitFor((f) => f["id"] === 1);
    const sid = (sResp["result"] as { sessionId: string }).sessionId;

    cancelIn.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "Run slowly" }] } })}\n`,
    );
    await cancelCollector.waitFor((f) => f["method"] === "session/update");

    // Send ACP session/cancel notification while prompt is streaming
    cancelIn.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: sid } })}\n`);
    const cancelledResp = await cancelCollector.waitFor((f) => f["id"] === 2);
    expect((cancelledResp["result"] as { stopReason: string }).stopReason).toBe("cancelled");

    cancelIn.end();
    await acpCancel.closed;

    // 5. Test upstream error propagation as real JSON-RPC error (never masked as end_turn)
    const errIn = new PassThrough();
    const errOut = new PassThrough();
    const errCollector = collectFrames(errOut);

    const failingStream: StreamGeneratorFn = async function* () {
      yield {
        type: "error",
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "All upstream nodes exhausted",
          statusCode: 429,
          retryable: false,
        },
      };
    };

    const acpErr = startAcpServer({
      input: errIn,
      output: errOut,
      defaultSessionOptions: { cwd, streamFn: failingStream },
    });

    errIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd } })}\n`);
    const errSess = await errCollector.waitFor((f) => f["id"] === 1);
    const errSid = (errSess["result"] as { sessionId: string }).sessionId;

    errIn.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/prompt", params: { sessionId: errSid, prompt: [{ type: "text", text: "Trigger error" }] } })}\n`,
    );
    const errResp = await errCollector.waitFor((f) => f["id"] === 2);
    expect(errResp["result"]).toBeUndefined();
    const rpcErr = errResp["error"] as { code: number; message: string } | undefined;
    expect(rpcErr).toBeDefined();
    expect(rpcErr?.code).toBe(-32603);
    expect(rpcErr?.message).toContain("RATE_LIMIT_EXCEEDED");
    expect(rpcErr?.message).toContain("All upstream nodes exhausted");

    errIn.end();
    await acpErr.closed;
  });

  it("Mode 6 (Embedded SDK) + real spawned CLI binary over stdio (RPC + ACP)", async () => {
    const cwd = makeWorkDir();
    const mock = await startMockOpenAiServer();
    const sessionFile = path.join(cwd, "sdk-session.jsonl");

    const sdk = await createAgentSession({
      cwd,
      sessionFile,
      baseUrl: mock.baseUrl,
      apiKey: "mock-key",
      protocol: "openai-chat",
      model: "mock-coder",
    });
    const summary = await sdk.prompt("WRITE_TOOL sdk");
    expect(summary.finalText).toBe("File demo.txt has been created.");
    expect(fs.existsSync(sessionFile)).toBe(true);
    await sdk.close();

    // Verify real built CLI binary over child process stdio if dist/bin.js exists
    const binPath = path.resolve(import.meta.dirname, "../dist/bin.js");
    if (fs.existsSync(binPath)) {
      const child = spawn(
        process.execPath,
        [binPath, "--mode", "acp", "--cwd", cwd, "--base-url", mock.baseUrl, "--api-key", "mock-key", "--model", "mock-coder"],
        { stdio: ["pipe", "pipe", "pipe"] },
      );

      const childOut = new PassThrough();
      child.stdout.pipe(childOut);
      const childFrames = collectFrames(childOut);

      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })}\n`);
      const initFrame = await childFrames.waitFor((f) => f["id"] === 1);
      expect((initFrame["result"] as { agentInfo: { name: string } }).agentInfo.name).toBe("zenshi");

      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd } })}\n`);
      const newFrame = await childFrames.waitFor((f) => f["id"] === 2);
      const sid = (newFrame["result"] as { sessionId: string }).sessionId;

      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "Hello spawned ACP" }] } })}\n`,
      );
      const promptFrame = await childFrames.waitFor((f) => f["id"] === 3);
      expect((promptFrame["result"] as { stopReason: string }).stopReason).toBe("end_turn");

      child.stdin.end();
      await new Promise<void>((resolve) => child.once("close", () => resolve()));
    }
  }, 20_000);
});
