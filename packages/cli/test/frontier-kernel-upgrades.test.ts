import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThinkTagStreamSplitter, openaiChatTranslator } from "@zenshi/ai";
import { bashTool, editTool, type ToolExecutionContext } from "@zenshi/core";
import {
  buildSessionContext,
  repairToolCallPairing,
  type ContextMessage,
  type SessionEntry,
} from "@zenshi/session";
import { grepTool } from "../../../bundles/search/src/grep.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "zenshi-frontier-"): string {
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

describe("Session tool-call pairing repair (repairToolCallPairing & buildSessionContext)", () => {
  it("injects synthetic isError tool_result entries when a crash leaves dangling tool_calls", () => {
    const crashed: ContextMessage[] = [
      { role: "user", content: [{ type: "text", text: "Run checks" }] },
      {
        role: "assistant",
        content: [{ type: "text", text: "Running bash check." }],
        toolCalls: [{ id: "tc-crash-1", name: "bash", arguments: { command: "echo hi" } }],
      },
      { role: "user", content: [{ type: "text", text: "Continue after restart" }] },
      {
        role: "assistant",
        content: [
          {
            type: "tool_call",
            id: "tc-crash-2",
            name: "read",
            arguments: { path: "README.md" },
          },
        ],
      },
    ];

    const repaired = repairToolCallPairing(crashed);

    expect(repaired).toHaveLength(6);
    expect(repaired[2]).toMatchObject({
      role: "tool_result",
      toolCallId: "tc-crash-1",
      toolName: "bash",
      isError: true,
    });
    expect(repaired[2]?.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("[interrupted]"),
    });
    expect(repaired[3]?.role).toBe("user");
    expect(repaired[5]).toMatchObject({
      role: "tool_result",
      toolCallId: "tc-crash-2",
      toolName: "read",
      isError: true,
    });

    // Also verify end-to-end reconstruction through buildSessionContext()
    const entries: SessionEntry[] = [
      {
        kind: "message",
        id: "e1",
        parentId: null,
        timestamp: 1_700_000_000_000,
        role: "user",
        content: [{ type: "text", text: "Inspect repo" }],
      },
      {
        kind: "message",
        id: "e2",
        parentId: "e1",
        timestamp: 1_700_000_001_000,
        role: "assistant",
        content: [{ type: "text", text: "Checking files" }],
        toolCalls: [{ id: "tc-ctx-1", name: "grep", arguments: { pattern: "main" } }],
      },
    ];

    const ctx = buildSessionContext(entries);
    expect(ctx.messages).toHaveLength(3);
    expect(ctx.messages[2]).toMatchObject({
      role: "tool_result",
      toolCallId: "tc-ctx-1",
      toolName: "grep",
      isError: true,
    });
  });

  it("drops orphaned tool_result messages and deduplicates duplicate tool_result entries", () => {
    const messy: ContextMessage[] = [
      {
        role: "tool_result",
        toolCallId: "tc-orphan-leading",
        toolName: "bash",
        content: [{ type: "text", text: "stale output" }],
      },
      { role: "user", content: [{ type: "text", text: "Read package.json" }] },
      {
        role: "assistant",
        content: [],
        toolCalls: [{ id: "tc-valid-1", name: "read", arguments: { path: "package.json" } }],
      },
      {
        role: "tool_result",
        toolCallId: "tc-valid-1",
        toolName: "read",
        content: [{ type: "text", text: '{"name":"demo"}' }],
      },
      {
        role: "tool_result",
        toolCallId: "tc-valid-1",
        toolName: "read",
        content: [{ type: "text", text: "duplicate result" }],
      },
      {
        role: "tool_result",
        toolCallId: "tc-orphan-trailing",
        toolName: "bash",
        content: [{ type: "text", text: "unrelated orphan" }],
      },
      { role: "assistant", content: [{ type: "text", text: "Done." }] },
    ];

    const repaired = repairToolCallPairing(messy);

    expect(repaired.map((m) => m.role)).toEqual(["user", "assistant", "tool_result", "assistant"]);
    const toolResults = repaired.filter((m) => m.role === "tool_result");
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]?.toolCallId).toBe("tc-valid-1");
    expect(toolResults[0]?.content).toEqual([{ type: "text", text: '{"name":"demo"}' }]);
  });
});

describe("OpenAI Chat <think> tag stream & static splitting", () => {
  it("handles chunk-boundary split <think> and </think> tags accurately", () => {
    const splitter = createThinkTagStreamSplitter();
    const chunks = ["<thi", "nk>step 1</th", "ink>final answer"];

    let thinking = "";
    let text = "";
    for (const chunk of chunks) {
      const out = splitter.push(chunk);
      thinking += out.thinking;
      text += out.text;
    }
    const tail = splitter.flush();
    thinking += tail.thinking;
    text += tail.text;

    expect(thinking).toBe("step 1");
    expect(text).toBe("final answer");
    expect(tail).toEqual({ thinking: "", text: "" });
  });

  it("flushes unclosed <think> content as thinking rather than dropping or misclassifying it", () => {
    const splitter = createThinkTagStreamSplitter();
    const first = splitter.push("<think>analyzing edge case");
    const second = splitter.push(" still reasoning</th");
    const flushed = splitter.flush();

    const totalThinking = first.thinking + second.thinking + flushed.thinking;
    const totalText = first.text + second.text + flushed.text;

    expect(flushed.thinking).toBe("</th");
    expect(flushed.text).toBe("");
    expect(totalThinking).toBe("analyzing edge case still reasoning</th");
    expect(totalText).toBe("");
  });

  it("splits static <think>...</think> blocks in non-streaming JSON responses", () => {
    const events = openaiChatTranslator.decodeJsonResponse({
      id: "chatcmpl-think-1",
      model: "demo-reasoner",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: "<think>\nstep 1\nstep 2\n</think>\nfinal answer",
          },
        },
      ],
    });

    const thinkingEvents = events.filter((e) => e.type === "thinking_delta");
    const textEvents = events.filter((e) => e.type === "text_delta");

    expect(thinkingEvents).toEqual([{ type: "thinking_delta", thinking: "step 1\nstep 2\n" }]);
    expect(textEvents).toEqual([{ type: "text_delta", text: "final answer" }]);

    const plainEvents = openaiChatTranslator.decodeJsonResponse({
      id: "chatcmpl-plain-1",
      model: "demo-chat",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: "plain response" },
        },
      ],
    });
    expect(plainEvents.some((e) => e.type === "thinking_delta")).toBe(false);
    expect(plainEvents.filter((e) => e.type === "text_delta")).toEqual([
      { type: "text_delta", text: "plain response" },
    ]);
  });
});

describe("editTool resilient matching upgrades", () => {
  it("strips accidental 123| and 12→ line-number prefixes copied from read output", async () => {
    const dir = makeTempDir("zenshi-edit-prefix-");
    const fileA = path.join(dir, "pipe.ts");
    const fileB = path.join(dir, "arrow.ts");

    fs.writeFileSync(fileA, "const a = 1;\nconst b = 2;\nconst c = 3;\n", "utf8");
    fs.writeFileSync(fileB, "export function greet() {\n  return 'old';\n}\n", "utf8");

    const resPipe = await editTool.execute(
      {
        path: "pipe.ts",
        oldText: "123| const a = 1;\n124| const b = 2;",
        newText: "const a = 10;\nconst b = 20;",
      },
      { cwd: dir },
    );

    expect(resPipe.isError).toBe(false);
    expect(fs.readFileSync(fileA, "utf8")).toBe("const a = 10;\nconst b = 20;\nconst c = 3;\n");

    const resArrow = await editTool.execute(
      {
        path: "arrow.ts",
        oldText: "12→ export function greet() {\n13→   return 'old';\n14→ }",
        newText: "12→ export function greet() {\n13→   return 'new';\n14→ }",
      },
      { cwd: dir },
    );

    expect(resArrow.isError).toBe(false);
    expect(fs.readFileSync(fileB, "utf8")).toBe(
      "export function greet() {\n  return 'new';\n}\n",
    );
  });

  it("matches a unique +2 space indentation-shifted multi-line block and auto-reindents replacement", async () => {
    const dir = makeTempDir("zenshi-edit-indent-");
    const target = path.join(dir, "service.ts");
    const original = [
      "export function run() {",
      "  if (true) {",
      "    const count = 1;",
      "    if (count > 0) {",
      "      return count;",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(target, original, "utf8");

    // Supply oldText shifted by -2 spaces relative to the file (+2 space shift in file)
    const res = await editTool.execute(
      {
        path: "service.ts",
        oldText: [
          "  const count = 1;",
          "  if (count > 0) {",
          "    return count;",
          "  }",
        ].join("\n"),
        newText: [
          "  const count = 42;",
          "  if (count > 0) {",
          "    return count * 2;",
          "  }",
        ].join("\n"),
      },
      { cwd: dir },
    );

    expect(res.isError).toBe(false);
    expect(fs.readFileSync(target, "utf8")).toBe(
      [
        "export function run() {",
        "  if (true) {",
        "    const count = 42;",
        "    if (count > 0) {",
        "      return count * 2;",
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("rejects ambiguous indentation-shifted matches without modifying disk", async () => {
    const dir = makeTempDir("zenshi-edit-ambiguous-");
    const target = path.join(dir, "dup.ts");
    const original = [
      "function first() {",
      "    const x = 1;",
      "    return x + 1;",
      "}",
      "function second() {",
      "      const x = 1;",
      "      return x + 1;",
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(target, original, "utf8");

    const res = await editTool.execute(
      {
        path: "dup.ts",
        oldText: "  const x = 1;\n  return x + 1;",
        newText: "  const x = 9;\n  return x + 9;",
      },
      { cwd: dir },
    );

    expect(res.isError).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe(original);
  });
});

describe("grepTool output modes & context lines", () => {
  it("supports files_with_matches, count, and contextLines=1 on a temporary workspace", async () => {
    const dir = makeTempDir("zenshi-grep-");
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });

    fs.writeFileSync(
      path.join(dir, "alpha.ts"),
      [
        "const top = 0;",
        "const hitOne = 'ZENSHI_NEEDLE';",
        "const mid = 1;",
        "const pad = 2;",
        "const hitTwo = 'ZENSHI_NEEDLE';",
        "const end = 3;",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "sub", "beta.ts"),
      ["const beforeBeta = true;", "const betaHit = 'ZENSHI_NEEDLE';", "const afterBeta = false;"].join(
        "\n",
      ),
      "utf8",
    );
    fs.writeFileSync(path.join(dir, "gamma.ts"), "const untouched = true;\n", "utf8");

    const filesMode = await grepTool.execute(
      { pattern: "ZENSHI_NEEDLE", outputMode: "files_with_matches" },
      { cwd: dir },
    );
    expect(filesMode.isError).toBe(false);
    const listedFiles = filesMode.content.split(/\r?\n/).sort();
    expect(listedFiles).toEqual(["alpha.ts", "sub/beta.ts"]);

    const countMode = await grepTool.execute(
      { pattern: "ZENSHI_NEEDLE", outputMode: "count" },
      { cwd: dir },
    );
    expect(countMode.isError).toBe(false);
    const countLines = countMode.content.split(/\r?\n/).sort();
    expect(countLines).toEqual(["alpha.ts:2", "sub/beta.ts:1"]);

    const contextMode = await grepTool.execute(
      { pattern: "ZENSHI_NEEDLE", path: "sub/beta.ts", contextLines: 1 },
      { cwd: dir },
    );
    expect(contextMode.isError).toBe(false);
    expect(contextMode.content).toContain("sub/beta.ts-1-const beforeBeta = true;");
    expect(contextMode.content).toContain("sub/beta.ts:2:");
    expect(contextMode.content).toContain("const betaHit = 'ZENSHI_NEEDLE';");
    expect(contextMode.content).toContain("sub/beta.ts-3-const afterBeta = false;");
  });
});

describe("bashTool background delegation & isolated process env scrubbing", () => {
  it("delegates run_in_background=true to ctx.spawnBackgroundTask and returns metadata.taskId", async () => {
    const dir = makeTempDir("zenshi-bash-bg-");
    const spawnBackgroundTask = vi.fn(
      async (_opts: { readonly command: string; readonly cwd: string }) => ({
        taskId: "bg-task-42",
        status: "running",
      }),
    );

    const ctx: ToolExecutionContext = {
      cwd: dir,
      spawnBackgroundTask:
        spawnBackgroundTask as unknown as NonNullable<ToolExecutionContext["spawnBackgroundTask"]>,
    };

    const result = await bashTool.execute(
      { command: "echo running-bg", run_in_background: true },
      ctx,
    );

    expect(result.isError).toBe(false);
    expect(spawnBackgroundTask).toHaveBeenCalledTimes(1);
    expect(spawnBackgroundTask).toHaveBeenCalledWith({
      command: "echo running-bg",
      cwd: dir,
    });
    expect(result.metadata?.taskId).toBe("bg-task-42");
    expect(result.metadata?.background).toBe(true);
    expect(result.content).toContain("bg-task-42");
  });

  it("scrubs OPENAI_API_KEY and injects ZENSHI_SANDBOX_MARKER in an isolated cold shell", async () => {
    const dir = makeTempDir("zenshi-bash-iso-");
    const prevOpenAiKey = process.env.OPENAI_API_KEY;
    const prevMarker = process.env.ZENSHI_SANDBOX_MARKER;
    process.env.OPENAI_API_KEY = "sk-parent-secret-must-be-scrubbed";
    delete process.env.ZENSHI_SANDBOX_MARKER;

    try {
      const cmd =
        process.platform === "win32"
          ? 'Write-Output "KEY=$($env:OPENAI_API_KEY)|MARKER=$($env:ZENSHI_SANDBOX_MARKER)"'
          : 'printf "KEY=%s|MARKER=%s\\n" "$OPENAI_API_KEY" "$ZENSHI_SANDBOX_MARKER"';

      const result = await bashTool.execute(
        { command: cmd, timeoutMs: 15_000 },
        {
          cwd: dir,
          isolateProcess: true,
          envOverrides: {
            OPENAI_API_KEY: undefined,
            ZENSHI_SANDBOX_MARKER: "isolated_ok",
          },
        },
      );

      expect(result.isError).toBe(false);
      expect(result.content).toContain("KEY=|MARKER=isolated_ok");
      expect(result.content).not.toContain("sk-parent-secret-must-be-scrubbed");
    } finally {
      if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAiKey;
      if (prevMarker === undefined) delete process.env.ZENSHI_SANDBOX_MARKER;
      else process.env.ZENSHI_SANDBOX_MARKER = prevMarker;
    }
  });
});
