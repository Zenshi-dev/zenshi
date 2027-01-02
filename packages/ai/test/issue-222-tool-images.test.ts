import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ZenshiAgent, type StreamGeneratorFn } from "@zenshi/core";
import { SessionStore } from "@zenshi/session";
import {
  anthropicMessagesTranslator as anthropic,
  geminiTranslator as gemini,
  openaiChatTranslator as chat,
  openaiResponsesTranslator as responses,
  sanitizeRequestForDialect,
  type GenerationRequest,
  type ImagePart,
  type ProtocolTranslator,
  type ToolResultPart,
} from "../src/index.js";

// Two 1x1 RGB PNGs of identical length. MIME type and size alone cannot distinguish them.
const red = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const blue = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC";
const png = (data: string): ImagePart => ({ type: "image", source: { type: "base64", mediaType: "image/png", data } });
const dataUrl = (data: string) => `data:image/png;base64,${data}`;
const text = (value: string) => ({ type: "text" as const, text: value });
const model = "gemini-helium";
const calls = [
  { functionCall: { id: "first", name: "read", args: { path: "a.png" } }, thoughtSignature: "opaque+/==" },
  { functionCall: { id: "second", name: "read", args: { path: "b.png" } } },
];

function wire(translator: ProtocolTranslator, request: GenerationRequest, target = model) {
  const sanitized = sanitizeRequestForDialect(request, translator.dialect);
  const { body } = translator.encodeRequest(sanitized, { baseUrl: "https://fixture.invalid", model: target });
  return JSON.parse(JSON.stringify(body));
}

function checkReads(request: GenerationRequest) {
  const g = wire(gemini, request).contents;
  const r = wire(responses, request, "gpt-5").input.filter((item: { type: string }) => item.type === "function_call_output");
  const c = wire(chat, request, "gpt-5").messages;
  const a = wire(anthropic, request, "fixture").messages;
  const modelTurn = g.findIndex((turn: { role: string }) => turn.role === "model");
  const toolStart = c.findIndex((msg: { role: string }) => msg.role === "tool");
  expect(g[modelTurn].parts.filter((part: { functionCall?: unknown }) => part.functionCall)).toEqual(calls);
  expect(c.slice(toolStart, toolStart + 3).map((msg: { role: string }) => msg.role)).toEqual(["tool", "tool", "user"]);
  const images = c[toolStart + 2].content;
  for (const [i, data] of [red, blue].entries()) {
    const { id, args } = calls[i]!.functionCall;
    const result = g[modelTurn + 1].parts[i].functionResponse;
    expect(result).toMatchObject({ id, name: "read", parts: [{ inlineData: { mimeType: "image/png", data } }] });
    expect(JSON.stringify(result.response)).toContain(args.path);
    expect(r[i]).toMatchObject({ call_id: id, output: [
      { type: "input_text", text: expect.stringContaining(args.path) },
      { type: "input_image", image_url: dataUrl(data) },
    ] });
    expect(c[toolStart + i]).toMatchObject({ tool_call_id: id, content: expect.stringContaining(args.path) });
    expect(images[2 * i]).toEqual({ type: "text", text: expect.stringContaining(id) });
    expect(images[2 * i + 1]).toEqual({ type: "image_url", image_url: { url: dataUrl(data) } });
    expect(a[2].content[i]).toMatchObject({ type: "tool_result", tool_use_id: id, content: [
      { type: "text", text: expect.stringContaining(args.path) },
      { type: "image", source: { type: "base64", media_type: "image/png", data } },
    ] });
  }
  for (const payload of [g, r, c, a]) {
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("[image:image/png]");
    for (const data of [red, blue]) expect(serialized.split(data)).toHaveLength(2);
  }
}

describe("image-bearing tool results (#222)", () => {
  it("sends both parallel reads on the next turn and after reopening the session", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "zenshi-tool-images-"));
    const filePath = join(cwd, "session.jsonl");
    const requests: GenerationRequest[] = [];
    const streamFn: StreamGeneratorFn = async function* (request) {
      requests.push(request);
      if (requests.length === 1) {
        yield* gemini.decodeJsonResponse({ candidates: [{ content: { role: "model", parts: calls }, finishReason: "STOP" }] });
      } else {
        yield { type: "text_delta", text: "Done." };
        yield { type: "done", stopReason: "end_turn" };
      }
    };
    let session = await SessionStore.create({ cwd, filePath });
    try {
      writeFileSync(join(cwd, "a.png"), Buffer.from(red, "base64"));
      writeFileSync(join(cwd, "b.png"), Buffer.from(blue, "base64"));
      const agent = new ZenshiAgent({ cwd, model, streamFn, session });
      expect((await agent.prompt("Compare a.png and b.png using read.")).toolCalls).toBe(2);
      expect(requests).toHaveLength(2);
      checkReads(requests[1]!);
      await session.close();
      session = await SessionStore.open(filePath);
      await new ZenshiAgent({ cwd, model, streamFn, session }).prompt("Check again.");
      expect(requests).toHaveLength(3);
      checkReads(requests[2]!);
    } finally {
      await session.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  const mixed: ToolResultPart = {
    type: "tool_result", toolCallId: "first",
    content: [text("before"), png(red), text("between"), { ...png(blue), detail: "high" }, text("after")],
  };
  const request: GenerationRequest = {
    model,
    messages: [
      { role: "user", content: [text("original"), png(blue)] },
      ...gemini.decodeRequest({ contents: [{ role: "model", parts: calls }] }).messages,
      { role: "tool", content: [mixed] },
      { role: "user", content: [{ type: "tool_result", toolCallId: "second", content: "plain result" }, text("continue")] },
    ],
  };

  it("keeps input blocks ordered inside the Responses output and handles inline results", () => {
    const body = wire(responses, request, "gpt-5");
    expect(body.input[0].content[1]).toMatchObject({ type: "input_image", image_url: dataUrl(blue) });
    expect(body.input.slice(3)).toMatchObject([
      { type: "function_call_output", call_id: "first", output: [
        { type: "input_text", text: "before" }, { type: "input_image", image_url: dataUrl(red) },
        { type: "input_text", text: "between" }, { type: "input_image", image_url: dataUrl(blue), detail: "high" },
        { type: "input_text", text: "after" },
      ] },
      { type: "function_call_output", call_id: "second", output: "plain result" },
      { role: "user", content: [{ type: "input_text", text: "continue" }] },
    ]);
    const replay = responses.decodeRequest(body);
    expect(wire(responses, replay, "gpt-5").input).toEqual(body.input);
    expect(wire(chat, replay, "gpt-5").messages[1].tool_calls).toMatchObject([{ id: "first" }, { id: "second" }]);
  });

  it("orders reversed, inline image-only replies by call ID and retains remote URLs without fetching", () => {
    const url = "https://fixture.invalid/b.png";
    const reversed: GenerationRequest = { model, messages: [
      ...request.messages.slice(0, 2),
      { role: "user", content: [
        { ...mixed, toolCallId: "second", content: [{ type: "image", source: { type: "url", url } }] },
        { ...mixed, content: [png(red)] },
      ] },
    ] };
    const native = wire(gemini, reversed);
    expect(native.contents[1].parts).toEqual(calls);
    expect(native.contents[2].parts).toMatchObject([
      { functionResponse: { id: "first", parts: [{ inlineData: { data: red } }] } },
      { functionResponse: { id: "second", parts: [{ fileData: { fileUri: url } }] } },
    ]);
    expect(wire(gemini, gemini.decodeRequest(native)).contents).toEqual(native.contents);
    expect(wire(responses, reversed, "gpt-5").input.slice(-2)).toMatchObject([
      { call_id: "first", output: [{ type: "input_image", image_url: dataUrl(red) }] },
      { call_id: "second", output: [{ type: "input_image", image_url: url }] },
    ]);
    const { messages } = wire(chat, reversed, "gpt-5");
    expect(messages.slice(-3)).toMatchObject([
      { role: "tool", tool_call_id: "first", content: expect.any(String) },
      { role: "tool", tool_call_id: "second", content: expect.any(String) },
      { role: "user", content: [
        { text: expect.stringContaining("first") }, { image_url: { url: dataUrl(red) } },
        { text: expect.stringContaining("second") }, { image_url: { url } },
      ] },
    ]);
  });

  it("groups Chat image blocks after the entire batch and before any new user text", () => {
    const body = wire(chat, request, "gpt-5");
    const messages = body.messages;
    expect(messages[0].content[1]).toEqual({ type: "image_url", image_url: { url: dataUrl(blue) } });
    expect(messages.slice(2, 4)).toMatchObject([
      { role: "tool", tool_call_id: "first", content: expect.stringMatching(/before[\s\S]*between[\s\S]*after/) },
      { role: "tool", tool_call_id: "second", content: "plain result" },
    ]);
    expect(messages[4].role).toBe("user");
    const blockText = JSON.stringify(messages.slice(4));
    expect(blockText.indexOf(dataUrl(red))).toBeLessThan(blockText.indexOf(dataUrl(blue)));
    expect(blockText.indexOf(dataUrl(blue))).toBeLessThan(blockText.indexOf("continue"));
    expect(messages[4].content).toContainEqual({ type: "image_url", image_url: { url: dataUrl(blue), detail: "high" } });
    expect(wire(chat, chat.decodeRequest(body), "gpt-5").messages).toEqual(messages);
  });

  it("keeps a text-only tool sibling before a Chat image when the tool ID is on the message", () => {
    const body = wire(chat, { model, messages: [
      ...request.messages.slice(0, 3), { role: "tool", name: "second", content: [text("plain sibling")] },
    ] }, "gpt-5");
    expect(body.messages.slice(-3)).toMatchObject([
      { role: "tool", tool_call_id: "first" },
      { role: "tool", tool_call_id: "second", content: "plain sibling" },
      { role: "user" },
    ]);
  });

  it("preserves Gemini references, mixed error content, signed calls and ordinary attachments on replay", () => {
    const body = wire(gemini, { ...request, messages: [
      ...request.messages.slice(0, 2), { role: "user", content: [{ ...mixed, isError: true }] }, request.messages[3]!,
    ] });
    expect(body.contents[0].parts[1]).toEqual({ inlineData: { mimeType: "image/png", data: blue } });
    expect(body.contents[1].parts).toEqual(calls);
    const [first, second, prompt] = body.contents[2].parts;
    const { parts, response } = first.functionResponse;
    expect(parts).toMatchObject([{ inlineData: { data: red } }, { inlineData: { data: blue } }]);
    expect(parts[0].inlineData.displayName).not.toBe(parts[1].inlineData.displayName);
    expect(response.error).toEqual(["before", { $ref: parts[0].inlineData.displayName }, "between", { $ref: parts[1].inlineData.displayName }, "after"]);
    expect(second).toEqual({ functionResponse: { id: "second", name: "read", response: { result: "plain result" } } });
    expect(prompt).toEqual({ text: "continue" });
    expect(wire(gemini, gemini.decodeRequest(body)).contents).toEqual(body.contents);
  });

  it("correlates native image-only responses by call order when no IDs or references are present", () => {
    const inbound = gemini.decodeRequest({ contents: [
      { role: "model", parts: calls.map(({ functionCall: { name, args } }) => ({ functionCall: { name, args } })) },
      { role: "user", parts: [red, blue].map((data) => ({ functionResponse: {
        name: "read", response: { result: "" }, parts: [{ inlineData: { mimeType: "image/png", data } }],
      } })) },
    ] });
    const [modelTurn, resultTurn] = wire(gemini, inbound).contents;
    for (const [i, data] of [red, blue].entries()) {
      const { functionResponse } = resultTurn.parts[i];
      expect(functionResponse.id).toEqual(modelTurn.parts[i].functionCall.id);
      expect(functionResponse.parts).toMatchObject([{ inlineData: { data } }]);
    }
  });

  it("keeps older Gemini function replies together before labeled user images", () => {
    const body = wire(gemini, request, "models/gemini-2.5-pro");
    const parts = body.contents[2].parts;
    expect(parts.slice(0, 2)).toMatchObject([{ functionResponse: { id: "first" } }, { functionResponse: { id: "second" } }]);
    expect(parts[0].functionResponse.parts).toBeUndefined();
    expect(parts.slice(2)).toMatchObject([
      { text: expect.stringContaining("first") }, { inlineData: { data: red } },
      { text: expect.stringContaining("first") }, { inlineData: { data: blue } }, { text: "continue" },
    ]);
  });

  it("keeps supported images when another output image only has a provider file ID", () => {
    const replay = responses.decodeRequest({ input: [{ type: "function_call_output", call_id: "first", output: [
      { type: "input_image", file_id: "missing_local_data" },
      { type: "input_image", image_url: dataUrl(red) },
    ] }] });
    const [result] = wire(responses, replay, "gpt-5").input;
    expect(result.output).toMatchObject([
      { type: "input_text", text: expect.stringContaining("Image not supplied") },
      { type: "input_image", image_url: dataUrl(red) },
    ]);
  });

  it.each([gemini, chat, responses])("reports an unsupported image explicitly without dropping text for $dialect", (provider) => {
    const bad: ImagePart = { type: "image", source: { type: "base64", mediaType: "image/bmp", data: "Qk0=" } };
    const body = JSON.stringify(wire(provider, { model, messages: [
      { role: "user", content: [{ ...mixed, content: [text("failed preview"), bad] }] },
    ] }));
    expect(body).toContain("failed preview");
    expect(body).toMatch(/image (?:could not be|not) supplied/i);
    expect(body).toContain("image/bmp");
    expect(body).not.toMatch(/Qk0=|\[image:/);
  });
});
