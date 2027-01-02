import { expect, it } from "vitest";
import { createTokenUsage, openaiResponsesTranslator } from "@zenshi/ai";
import { ZenshiAgent } from "@zenshi/core";
import { McpClient, MCP_PROTOCOL_VERSION } from "../src/index.js";

const conflict = "Error (INVALID_INPUT): Use name to start a fresh space or space_id to continue an existing one, never both (omit name and device_id when passing space_id).";
const properties = { name: { type: "string" }, space_id: { type: "string" }, device_id: { type: "string" } };
const oneOf = [{ required: ["name"] }, { required: ["space_id"], not: { required: ["device_id"] } }];

async function mockTool(inputSchema: Record<string, unknown>) {
  const calls: Record<string, unknown>[] = [];
  const client = new McpClient({
    serverName: "mock",
    transport: {
      kind: "stdio",
      async sendRequest(method, params) {
        if (method === "initialize") return { protocolVersion: MCP_PROTOCOL_VERSION };
        if (method === "tools/list") return { tools: [{ name: "select", inputSchema }] };
        if (method !== "tools/call") throw new Error(method);
        const args = params!.arguments as Record<string, unknown>;
        calls.push(args);
        const isError = "space_id" in args && ("name" in args || "device_id" in args);
        return { isError, content: [{ type: "text", text: isError ? conflict : "Ready" }] };
      },
      async sendNotification() {},
      onNotification: () => () => {},
      async dispose() {},
    },
  });
  await client.initialize();
  const [tool] = await client.toCoreTools();
  return { tool: tool!, calls };
}

it("preserves exclusive branches and avoids automatic strict normalization on Responses", async () => {
  const { tool } = await mockTool({ type: "object", properties, oneOf, additionalProperties: false });
  const request = {
    model: "mock", messages: [],
    tools: [tool.schema, { ...tool.schema, name: "mcp_mock_explicit", strict: true }, { ...tool.schema, name: "other" }],
  };
  const ctx = { model: "mock", baseUrl: "https://example.invalid" };
  const encoded = openaiResponsesTranslator.encodeRequest(request, ctx).body.tools as Record<string, unknown>[];
  expect(encoded[0]).toMatchObject({ strict: false, parameters: { oneOf, additionalProperties: false } });
  expect(encoded[1]?.strict).toBe(true);
  expect(encoded[2]).not.toHaveProperty("strict");
  const compat = openaiResponsesTranslator.encodeRequest(request, { ...ctx, headers: { "x-zenshi-compat-fallback": "1" } });
  for (const entry of compat.body.tools as unknown[]) expect(entry).not.toHaveProperty("strict");
});

it("leaves explicit conflicts intact, gives the model the exact error and accepts an amended call", async () => {
  const { tool, calls } = await mockTool({ type: "object", properties, oneOf });
  const first = { name: "new", space_id: "existing", device_id: "d" };
  const fixed = { space_id: "existing" };
  const feedback: string[] = [];
  const agent = new ZenshiAgent({
    cwd: process.cwd(), model: "mock", extraTools: [tool], maxTurns: 4,
    streamFn: async function* (req) {
      feedback.push(JSON.stringify(req.messages.at(-1)));
      if (feedback.length <= 2) {
        const args = feedback.length === 1 ? first : fixed;
        yield { type: "tool_call_end", name: tool.schema.name, id: String(feedback.length), arguments: args, argumentsJson: JSON.stringify(args) };
        yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({}) };
      } else {
        yield { type: "text_delta", text: "Done" };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({}) };
      }
    },
  });
  expect(await agent.prompt("Continue existing space")).toMatchObject({ stopReason: "end_turn", toolCalls: 2 });
  expect(calls).toEqual([first, fixed]);
  expect(feedback[1]).toContain(conflict);
  expect(feedback[1]).toContain("omit conflicting keys entirely");
  expect(feedback[2]).toContain("Ready");
});

it("leaves conditional inputs to the server when a field can be required by a branch", async () => {
  const { tool, calls } = await mockTool({ type: "object", properties, oneOf });
  const args = { name: null, device_id: "existing" };
  await tool.execute(args, { cwd: process.cwd() });
  expect(calls).toEqual([args]);
});

it("omits only schema-invalid optional nulls without mutating approved arguments", async () => {
  const { tool, calls } = await mockTool({
    type: "object", required: ["required"],
    properties: {
      ...properties, required: { type: "string" }, nullable: { anyOf: [{ type: "null" }, { type: "string" }] },
      union: { type: ["string", "null"] }, flag: { type: "boolean" }, empty: { type: "string" }, count: { type: "integer" },
    },
  });
  const retained = { space_id: "existing", required: null, unknown: null, nullable: null, union: null, flag: false, empty: "", count: 0 };
  const args = Object.freeze({ ...retained, name: null, device_id: null });
  expect(await tool.execute(args, { cwd: process.cwd() })).toMatchObject({ isError: false });
  expect(calls).toEqual([retained]);
});
