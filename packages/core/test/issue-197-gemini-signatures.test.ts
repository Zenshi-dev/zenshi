import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  collectStreamResponse,
  geminiTranslator as gemini,
  getTranslator,
  sanitizeRequestForDialect,
  type GenerationRequest,
} from "@zenshi/ai";
import { buildSessionContext, SessionStore, validateSessionEntry } from "@zenshi/session";
import { contextMessageToAiMessage, ZenshiAgent, type StreamGeneratorFn } from "../src/index.js";

const endpoint = { model: "gemini-helium", baseUrl: "https://fixture.invalid" };
const calls = [
  { functionCall: { id: "a", name: "read", args: { path: "a.txt" } }, thoughtSignature: " A+/== " },
  { functionCall: { id: "b", name: "read", args: { path: "b.txt" } } },
  { functionCall: { id: "c", name: "read", args: { path: "c.txt" } }, thoughtSignature: "opaque:C" },
];
const response = {
  candidates: [{ content: { role: "model", parts: calls }, finishReason: "STOP" }],
};

async function* events<T>(items: readonly T[]): AsyncIterable<T> {
  yield* items;
}

function wireParts(request: GenerationRequest) {
  const { contents } = gemini.encodeRequest(request, endpoint).body;
  return (contents as { parts: Record<string, unknown>[] }[]).flatMap((turn) => turn.parts);
}

describe("Gemini function-call signatures (#197)", () => {
  it.each(["SSE", "JSON"])("replays parallel %s calls after read and JSONL reload", async (format) => {
    const cwd = mkdtempSync(join(tmpdir(), "zenshi-signature-"));
    const filePath = join(cwd, "history.jsonl");
    const requests: GenerationRequest[] = [];
    const streamFn: StreamGeneratorFn = async function* (request) {
      requests.push(request);
      if (requests.length === 1) {
        yield* format === "SSE"
          ? gemini.decodeStream(events([{ data: JSON.stringify(response) }]))
          : gemini.decodeJsonResponse(response);
        return;
      }
      yield { type: "text_delta", text: "Read complete." };
      yield { type: "done", stopReason: "end_turn" };
    };
    let session = await SessionStore.create({ cwd, filePath });
    try {
      for (const { functionCall } of calls) {
        writeFileSync(join(cwd, functionCall.args.path), `fixture-${functionCall.id}`);
      }
      const agent = new ZenshiAgent({ cwd, model: endpoint.model, session, streamFn });
      const result = await agent.prompt("Read the three files.");
      expect(result.toolCalls).toBe(3);
      expect(result.finalText).toBe("Read complete.");
      await session.close();
      session = await SessionStore.open(filePath);
      expect(session.getRecoveryWarnings()).toEqual([]);
      const saved = session.getBranch().find((e) => e.kind === "message" && e.toolCalls);
      expect(saved?.kind === "message" && saved.toolCalls).toStrictEqual(
        calls.map(({ functionCall: { id, name, args }, ...metadata }) => ({
          id, name, arguments: args, ...metadata,
        })),
      );
      const resumed = new ZenshiAgent({ cwd, model: endpoint.model, session, streamFn });
      await resumed.prompt("Confirm the result.");
      expect(requests).toHaveLength(3);
      for (const request of requests.slice(1)) {
        const parts = wireParts(sanitizeRequestForDialect(request, "gemini"));
        expect(parts.filter((p) => p.functionCall)).toStrictEqual(calls);
        const results = parts.filter((p) => p.functionResponse);
        expect(results).toHaveLength(calls.length);
        for (const [index, { functionCall }] of calls.entries()) {
          expect(results[index]).toEqual({
            functionResponse: {
              id: functionCall.id, name: "read",
              response: { result: expect.stringContaining(`fixture-${functionCall.id}`) },
            },
          });
        }
      }
      for (const dialect of ["openai-chat", "openai-responses", "anthropic-messages"] as const) {
        const request = sanitizeRequestForDialect(requests[2]!, dialect);
        expect(JSON.stringify(request.messages)).not.toContain("thoughtSignature");
        const body = getTranslator(dialect).encodeRequest(requests[2]!, endpoint).body;
        expect(JSON.stringify(body)).not.toMatch(/thoughtSignature|A\+\/==|opaque:C/);
      }
      expect(wireParts(requests[2]!).filter((p) => p.functionCall)).toStrictEqual(calls);
    } finally {
      await session.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("round-trips gateway request, JSON response and SSE response parts", async () => {
    const meta = { model: endpoint.model, responseId: "fixture" };
    const request = gemini.decodeRequest({ contents: [response.candidates[0]!.content] }, meta);
    expect(wireParts(request)).toStrictEqual(calls);
    const decoded = gemini.decodeJsonResponse(response);
    const collected = await collectStreamResponse(events(decoded));
    expect(gemini.encodeJsonResponse(collected, meta)).toMatchObject(response);
    const streamed = await collectStreamResponse(
      gemini.decodeStream(gemini.encodeStream(events(decoded), meta)),
    );
    expect(streamed.toolCalls).toStrictEqual(collected.toolCalls);
  });

  it("preserves inline calls independently of thinking and validates optional metadata", async () => {
    const session = SessionStore.inMemory({ cwd: "/fixture" });
    const call = { type: "tool_call" as const, id: "a", name: "read", arguments: '{"path":"a.txt"}', thoughtSignature: " A+/== " };
    const entry = await session.appendMessage({ role: "assistant", content: [call] });
    const context = buildSessionContext(session, undefined, { includeThinking: false });
    const messages = context.messages.map(contextMessageToAiMessage);
    expect(wireParts({ model: endpoint.model, messages })[0]).toStrictEqual(calls[0]);
    expect(() => validateSessionEntry({ ...entry, content: [{ ...call, thoughtSignature: 1 }] })).toThrow();
    expect(() => validateSessionEntry({ ...entry, toolCalls: [{ ...call, thoughtSignature: null }] })).toThrow();
  });
});
