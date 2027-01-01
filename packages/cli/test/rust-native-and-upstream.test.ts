import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectStreamResponse,
  createTokenUsage,
  geminiTranslator,
  openaiChatTranslator,
  sanitizeRequestForDialect,
  type GenerationRequest,
  type SseEvent,
} from "@zenshi/ai";
import {
  bashTool,
  editTool,
  getNativeEngineStatus,
  readTool,
  type StreamGeneratorFn,
} from "@zenshi/core";
import { globTool, grepTool } from "../../../bundles/search/src/index.js";
import { normalizeBrowserTargetUrl } from "../../desktop/src/main/browser-controller.js";
import { createAgentSession } from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "zenshi-native-up-"): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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

describe("Rust zenshi-native OS Kernel Sandbox, Zero-Spawn Search & Symbol Outline", () => {
  it("reports active zenshi-native Rust engine and executes glob, grep, and code_symbols via warm JSON-RPC worker", async () => {
    const status = await getNativeEngineStatus();
    if (!status.available) {
      // Optional native Rust binary is not built in this CI environment.
      return;
    }
    expect(status.available).toBe(true);
    expect(status.capabilities).toEqual([
      "glob",
      "grep",
      "symbols",
      "sandbox.exec",
      "sandbox.repair",
    ]);

    const cwd = makeTempDir("zenshi-rust-search-");
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, "src", "engine.ts"),
      "export async function runFastKernel(limit: number): Promise<number> {\n  return limit + 7;\n}\n",
      "utf8",
    );

    const globRes = await globTool.execute({ pattern: "**/*.ts" }, { cwd });
    expect(globRes.isError).toBe(false);
    expect(globRes.content).toContain("src/engine.ts");
    expect(globRes.metadata?.["engine"]).toBe("zenshi-native");

    const grepRes = await grepTool.execute({ pattern: "limit \\+ 7" }, { cwd });
    expect(grepRes.isError).toBe(false);
    expect(grepRes.content).toContain("src/engine.ts:2:");

    const mockStream: StreamGeneratorFn = async function* (req) {
      const hasTool = req.messages.some((m) => m.role === "tool");
      if (!hasTool) {
        yield makeToolCallEnd("tc_sym", "code_symbols", { query: "runFast" });
        yield {
          type: "done",
          stopReason: "tool_use",
          usage: createTokenUsage({ input: 40, output: 12 }),
        };
        return;
      }
      const last = req.messages[req.messages.length - 1];
      yield {
        type: "text_delta",
        text: typeof last?.content === "string" ? last.content : JSON.stringify(last?.content),
      };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 60, output: 10 }),
      };
    };

    const handle = await createAgentSession({
      cwd,
      homeDir: makeTempDir("zenshi-home-"),
      streamFn: mockStream,
      enableKnowledgeTools: true,
    });

    const doctor = await handle.prompt("/doctor");
    expect(doctor.finalText).toContain("Native Rust Engine: active");

    const symTurn = await handle.prompt("Inspect symbols");
    expect(symTurn.finalText).toContain("runFastKernel");

    await handle.close();
  });

  it("enforces Win32 Restricted Token + Low-IL + Capability SID kernel write confinement in proceed-in-sandbox mode", async () => {
    if (process.platform !== "win32") return;
    const status = await getNativeEngineStatus();
    if (!status.available) {
      // Optional native Rust binary is not built in this CI environment.
      return;
    }

    const base = makeTempDir("zenshi-kernel-sbx-");
    const ws = path.join(base, "workspace");
    const outside = path.join(base, "outside-vault");
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    const insideFile = path.join(ws, "inside-ok.txt");
    const outsideFile = path.join(outside, "outside-pwned.txt");

    // 1. Inside workspace write is permitted under workspace-write capability SID
    const allowed = await bashTool.execute(
      {
        command: `Set-Content -LiteralPath '${insideFile}' -Value 'kernel-ok' -ErrorAction Stop`,
      },
      {
        cwd: ws,
        kernelSandbox: { mode: "workspace-write", workspaceDir: ws },
      },
    );
    expect(allowed.isError).toBe(false);
    expect(String(allowed.metadata?.["sandboxEnforcement"] ?? "")).toContain(
      "win32-restricted-token-low-il",
    );
    expect(fs.readFileSync(insideFile, "utf8").trim()).toBe("kernel-ok");

    // 2. Outside workspace write is physically blocked by the Windows kernel!
    const denied = await bashTool.execute(
      {
        command: `Set-Content -LiteralPath '${outsideFile}' -Value 'escaped' -ErrorAction Stop`,
      },
      {
        cwd: ws,
        kernelSandbox: { mode: "workspace-write", workspaceDir: ws },
      },
    );
    expect(denied.isError).toBe(true);
    expect(fs.existsSync(outsideFile)).toBe(false);

    // 3. After sandboxed execution finishes, neither the workspace root nor created file
    //    retains Low Mandatory Level!
    const wsAcl = execFileSync("icacls", [ws], { encoding: "utf8" });
    const fileAcl = execFileSync("icacls", [insideFile], { encoding: "utf8" });
    expect(wsAcl).not.toContain("Low Mandatory Level");
    expect(fileAcl).not.toContain("Low Mandatory Level");
  });
});

describe("Core & Multi-Provider Protocol Upgrades", () => {
  it("preserves mixed CRLF/LF line endings byte-for-byte, normalizes Unicode spaces, and coerces single-object edits", async () => {
    const cwd = makeTempDir("zenshi-mixed-eol-");
    const target = path.join(cwd, "mixed.ts");
    // Line 1 uses CRLF, Line 2 uses LF, Line 3 uses CRLF
    const rawOriginal = 'const a = "keep-crlf";\r\nconst b = "old-val";\nconst c = "tail-crlf";\r\n';
    fs.writeFileSync(target, rawOriginal, "utf8");

    const res = await editTool.execute(
      {
        path: "mixed.ts",
        // Pass single-object `edits` (not wrapped in array) + NBSP \u00A0 + curly quotes
        edits: {
          oldText: "const\u00a0b = \u201cold-val\u201d;",
          newText: 'const b = "new-val";',
        } as unknown as never,
      },
      { cwd },
    );

    expect(res.isError).toBe(false);
    expect(res.metadata?.["firstChangedLine"]).toBe(2);
    const rawAfter = fs.readFileSync(target, "utf8");
    expect(rawAfter).toBe(
      'const a = "keep-crlf";\r\nconst b = "new-val";\nconst c = "tail-crlf";\r\n',
    );
  });

  it("caps giant single-line minified files in readTool without OOM and resolves file:// URIs", async () => {
    const cwd = makeTempDir("zenshi-giant-line-");
    const minPath = path.join(cwd, "bundle.min.js");
    fs.writeFileSync(minPath, `var x="${"A".repeat(260_000)}";\nvar y=2;\n`, "utf8");

    const fileUri = pathToFileURL(minPath).href;
    const res = await readTool.execute({ path: fileUri, offset: 1, limit: 2 }, { cwd });
    expect(res.isError).toBe(false);
    expect(res.content).toContain("single line exceeded 128 KB");
    expect(res.content).toContain("2| var y=2;");
  });

  it("sanitizes >64-char tool IDs, unsigned thinking blocks, Gemini thoughtSignatures/billing, and strict gateway prompt_cache_key", async () => {
    const longId = `call_${"x".repeat(120)}`;
    const req: GenerationRequest = {
      model: "target-model",
      messages: [
        { role: "user", content: [{ type: "text", text: "Hi" }] },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Unsigned foreign thought" },
            { type: "tool_call", id: longId, name: "read", argumentsJson: "{}" },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: longId,
              isError: true,
              content: [
                { type: "text", text: "Failed screenshot" },
                {
                  type: "image",
                  source: { type: "base64", mediaType: "image/png", data: "AAAA" },
                },
              ],
            },
          ],
        },
      ],
    };

    const sanitized = sanitizeRequestForDialect(req, "anthropic-messages");
    const astMsg = sanitized.messages[1]!;
    expect(astMsg.content[0]?.type).toBe("text"); // Unsigned thinking downgraded to text
    const mappedTc = astMsg.content[1];
    expect(mappedTc?.type === "tool_call" && mappedTc.id.length).toBeLessThanOrEqual(64);
    const toolMsg = sanitized.messages[2]!;
    const trPart = toolMsg.content[0];
    expect(
      trPart?.type === "tool_result" &&
        mappedTc?.type === "tool_call" &&
        trPart.toolCallId === mappedTc.id,
    ).toBe(true);
    // Error tool image split into trailing user block for Anthropic
    expect(sanitized.messages[3]?.role).toBe("user");

    // Strict Groq/Mistral host suppresses prompt_cache_key
    const groqOutbound = openaiChatTranslator.encodeRequest(req, {
      baseUrl: "https://api.groq.com/openai/v1",
      model: "llama-test",
    });
    expect(groqOutbound.body["prompt_cache_key"]).toBeUndefined();

    // Gemini functionCall thoughtSignature retention & thoughtsTokenCount billing
    const sse: SseEvent[] = [
      {
        data: JSON.stringify({
          candidates: [
            {
              index: 0,
              content: {
                role: "model",
                parts: [
                  {
                    functionCall: { id: "g1", name: "read", args: { path: "a.ts" } },
                    thoughtSignature: "gem_fc_sig_99",
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 1000,
            candidatesTokenCount: 100,
            thoughtsTokenCount: 400,
          },
        }),
      },
    ];
    const gemCollected = await collectStreamResponse(
      geminiTranslator.decodeStream(
        (async function* () {
          for (const f of sse) yield f;
        })(),
        { pricing: { inputPerMillionUsd: 2, outputPerMillionUsd: 10 } },
      ),
    );
    expect(gemCollected.toolCalls[0]?.thoughtSignature).toBe("gem_fc_sig_99");
    // Cost bills 1000 input ($0.002) + (100 + 400) output ($0.005) = $0.007
    expect(gemCollected.usage.estimatedCostUsd).toBeCloseTo(0.007, 6);
  });

  it("recovers automatically from upstream context_length_exceeded via emergency compaction and expands .zenshi/prompts/*.md templates", async () => {
    const cwd = makeTempDir("zenshi-overflow-tpl-");
    const promptsDir = path.join(cwd, ".zenshi", "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(
      path.join(promptsDir, "auditmod.md"),
      "Audit module $1 with focus on $2 (all: $ARGUMENTS)",
      "utf8",
    );

    let callNum = 0;
    const seenPrompts: string[] = [];
    const mockStream: StreamGeneratorFn = async function* (req) {
      callNum += 1;
      seenPrompts.push(JSON.stringify(req.messages));
      if (callNum === 3) {
        yield {
          type: "error",
          error: {
            code: "context_length_exceeded",
            message: "This model's maximum context length was exceeded.",
            retryable: false,
          },
        };
        return;
      }
      yield { type: "text_delta", text: `Reply #${callNum} (${ "data ".repeat(80) })` };
      yield {
        type: "done",
        stopReason: "end_turn",
        usage: createTokenUsage({ input: 200, output: 80 }),
      };
    };

    const handle = await createAgentSession({
      cwd,
      homeDir: makeTempDir("zenshi-home-ovf-"),
      streamFn: mockStream,
      keepRecentTokens: 10,
      compactionSummarizer: () => "Compacted summary handoff",
    });

    await handle.prompt("Turn 1 history");
    await handle.prompt("Turn 2 history");
    // Turn 3 uses `/auditmod auth security` -> triggers simulated overflow on call #3 -> auto-compacts -> succeeds on call #4!
    const recovered = await handle.prompt("/auditmod auth security");
    expect(recovered.stopReason).toBe("end_turn");
    expect(recovered.finalText).toContain("Reply #4");
    expect(seenPrompts.some((p) => p.includes("Audit module auth with focus on security"))).toBe(
      true,
    );

    await handle.close();
  });

  it("blocks cloud instance metadata SSRF hosts in normalizeBrowserTargetUrl", () => {
    expect(() => normalizeBrowserTargetUrl("http://169.254.169.254/latest/meta-data/")).toThrow(
      /Blocked cloud instance metadata SSRF/,
    );
    expect(() => normalizeBrowserTargetUrl("http://metadata.google.internal/computeMetadata/v1/")).toThrow(
      /Blocked cloud instance metadata SSRF/,
    );
    expect(normalizeBrowserTargetUrl("localhost:5173")).toBe("http://localhost:5173/");
  });
});
