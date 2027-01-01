import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { StreamEvent } from "@zenshi/ai";
import { createAgentSession, hydrateWorkspaceMentions } from "../src/sdk.js";
import { startRpcServer } from "../src/rpc-server.js";

function makeDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("Issue #73: session.goalCommand bypasses active turn queue", () => {
  it("updates maxIterations via runGoalCommand while a turn is actively running", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-issue73-"));
    const started = makeDeferred();
    const gate = makeDeferred();
    const goalUpdates: Array<{ status: string; maxIterations: number }> = [];

    try {
      const handle = await createAgentSession({
        cwd: tmpDir,
        model: "mock-model",
        persistGoalState: false,
        onGoalUpdate: (snap) => {
          goalUpdates.push({ status: snap.status, maxIterations: snap.maxIterations });
        },
        streamFn: async function* (_req, opts): AsyncGenerator<StreamEvent> {
          started.resolve();
          await Promise.race([
            gate.promise,
            new Promise<void>((resolve) => {
              opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
            }),
          ]);
          yield { type: "text_delta", text: "done" };
          yield {
            type: "done",
            stopReason: "end_turn",
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              reasoningTokens: 0,
              estimatedCostUsd: 0,
            },
          };
        },
      });

      const turnPromise = handle.prompt("Long running task");
      await started.promise;
      expect(handle.agent.isRunning).toBe(true);

      const res = await handle.runGoalCommand("/goal max 100");
      expect(res.ok).toBe(true);
      expect(res.handled).toBe(true);
      expect(res.goal.maxIterations).toBe(100);
      expect(handle.getGoalSnapshot().maxIterations).toBe(100);
      expect(handle.agent.pendingSteeringCount).toBe(0);
      expect(handle.agent.pendingFollowUpCount).toBe(0);
      expect(goalUpdates.some((g) => g.maxIterations === 100)).toBe(true);

      gate.resolve();
      await turnPromise;
      await handle.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exposes session.goalCommand over JSON-RPC server", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-issue73-rpc-"));
    const input = new PassThrough();
    const output = new PassThrough();
    const frames: Array<Record<string, unknown>> = [];
    let buf = "";
    output.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) frames.push(JSON.parse(line) as Record<string, unknown>);
        nl = buf.indexOf("\n");
      }
    });

    const server = startRpcServer({
      input,
      output,
      defaultSessionOptions: {
        cwd: tmpDir,
        model: "mock-model",
        persistGoalState: false,
        streamFn: async function* (): AsyncGenerator<StreamEvent> {
          yield { type: "text_delta", text: "ok" };
          yield {
            type: "done",
            stopReason: "end_turn",
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              reasoningTokens: 0,
              estimatedCostUsd: 0,
            },
          };
        },
      },
    });

    const waitForId = async (id: number): Promise<Record<string, unknown>> => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const hit = frames.find((f) => f["id"] === id);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`Timed out waiting for RPC response id=${id}`);
    };

    try {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session.create", params: { cwd: tmpDir } })}\n`);
      const created = await waitForId(1);
      const sessionId = (created["result"] as Record<string, unknown>)["sessionId"] as string;

      input.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session.goalCommand",
          params: { sessionId, command: "/goal max 100" },
        })}\n`,
      );
      const updated = await waitForId(2);
      const res = updated["result"] as Record<string, unknown>;
      expect(res["ok"]).toBe(true);
      expect(res["handled"]).toBe(true);
      expect((res["goal"] as Record<string, unknown>)["maxIterations"]).toBe(100);
      expect(
        frames.some(
          (f) =>
            f["method"] === "goal.updated" &&
            (f["params"] as Record<string, unknown>)?.["maxIterations"] === 100,
        ),
      ).toBe(true);
    } finally {
      input.end();
      await server.closed;
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Issue #75: CJK, (), [], +, and extensionless @ mention hydration", () => {
  it("hydrates CJK paths, grouped/dynamic routes, + routes, extensionless files, and strips trailing punctuation", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-issue75-"));
    try {
      const files: Record<string, string> = {
        "文档/说明.md": "# 说明文档\n这是中文内容",
        "src/app/(auth)/[id]/page.tsx": "export default function AuthPage() { return 1; }",
        "src/routes/+page.svelte": "<h1>Hello Svelte</h1>",
        Dockerfile: "FROM node:22-alpine\nCMD [\"node\"]",
      };
      for (const [rel, content] of Object.entries(files)) {
        const abs = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, "utf8");
      }

      const h1 = hydrateWorkspaceMentions("请看@文档/说明.md。", tmpDir);
      expect(h1).toContain("[Referenced File @文档/说明.md]");
      expect(h1).toContain("这是中文内容");

      const h2 = hydrateWorkspaceMentions("Check (@src/app/(auth)/[id]/page.tsx), thanks!", tmpDir);
      expect(h2).toContain("[Referenced File @src/app/(auth)/[id]/page.tsx]");
      expect(h2).toContain("AuthPage");

      const h3 = hydrateWorkspaceMentions("Open @src/routes/+page.svelte，and @Dockerfile！", tmpDir);
      expect(h3).toContain("[Referenced File @src/routes/+page.svelte]");
      expect(h3).toContain("Hello Svelte");
      expect(h3).toContain("[Referenced File @Dockerfile]");
      expect(h3).toContain("FROM node:22-alpine");

      const h4 = hydrateWorkspaceMentions(
        "Preserve @terminal:1 @conversation:abc @rule:workspace-memory @mcp:fs/doc https://example.com/@user",
        tmpDir,
      );
      expect(h4).toBe(
        "Preserve @terminal:1 @conversation:abc @rule:workspace-memory @mcp:fs/doc https://example.com/@user",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
