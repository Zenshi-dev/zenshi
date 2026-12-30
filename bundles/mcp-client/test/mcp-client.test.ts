import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MCP_PROTOCOL_VERSION,
  McpClient,
  McpClientManager,
  StdioMcpTransport,
  StreamableHttpMcpTransport,
  formatNamespacedToolName,
  loadMcpConfigFile,
  parseMcpConfigJson,
  type JsonRpcNotification,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Write a real standalone Node.js loopback mock MCP stdio server to a temp file.
 * Supports `initialize`, `notifications/initialized`, `ping`, paginated `tools/list`,
 * `tools/call`, `resources/list`, `resources/read`, and server notifications.
 */
function writeMockStdioMcpServer(dir: string): string {
  const scriptPath = path.join(dir, "mock-mcp-stdio-server.mjs");
  const source = `
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  // Notifications carry no id
  if (msg.id === undefined) {
    return;
  }

  const { id, method, params = {} } = msg;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "${MCP_PROTOCOL_VERSION}",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "mock-stdio-mcp", version: "1.0.0" },
      },
    });
    return;
  }

  if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "tools/list") {
    if (!params.cursor) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "echo-text",
              description: "Echo input text back",
              inputSchema: {
                type: "object",
                properties: { text: { type: "string", description: "Message to echo" } },
                required: ["text"],
              },
            },
          ],
          nextCursor: "page-2",
        },
      });
    } else {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "sum_numbers",
              description: "Add two numbers",
              inputSchema: {
                type: "object",
                properties: {
                  a: { type: "number" },
                  b: { type: "number" },
                },
                required: ["a", "b"],
              },
            },
          ],
        },
      });
    }
    return;
  }

  if (method === "tools/call") {
    const toolName = params.name;
    const args = params.arguments ?? {};
    if (toolName === "echo-text") {
      send({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progress: 1, total: 1 },
      });
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: "echo:" + String(args.text ?? "") }],
        },
      });
      return;
    }
    if (toolName === "sum_numbers") {
      const total = Number(args.a ?? 0) + Number(args.b ?? 0);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: String(total) }],
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Unknown tool: " + String(toolName) },
    });
    return;
  }

  if (method === "resources/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        resources: [
          {
            uri: "mem://status",
            name: "System Status",
            mimeType: "text/plain",
          },
        ],
      },
    });
    return;
  }

  if (method === "resources/read") {
    if (params.uri === "mem://status") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: "mem://status",
              mimeType: "text/plain",
              text: "stdio-server-healthy",
            },
          ],
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32002, message: "Resource not found" },
    });
    return;
  }

  send({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "Method not found: " + String(method) },
  });
});
`;
  fs.writeFileSync(scriptPath, source, "utf8");
  return scriptPath;
}

interface MockHttpServerHandle {
  readonly url: string;
  readonly sessionDeleted: () => boolean;
  readonly lastAuthHeader: () => string | undefined;
  readonly close: () => Promise<void>;
}

/**
 * Start a real loopback Streamable HTTP MCP server supporting JSON responses,
 * SSE streaming responses (`text/event-stream`), `Mcp-Session-Id`, and `DELETE` teardown.
 */
async function startMockHttpMcpServer(): Promise<MockHttpServerHandle> {
  const SESSION_ID = "zenshi-test-session-42";
  let deleted = false;
  let capturedAuth: string | undefined;

  const server = http.createServer((req, res) => {
    capturedAuth = typeof req.headers["authorization"] === "string"
      ? req.headers["authorization"]
      : capturedAuth;

    if (req.method === "DELETE") {
      if (req.headers["mcp-session-id"] === SESSION_ID) {
        deleted = true;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const msg = JSON.parse(bodyStr) as {
        id?: number;
        method: string;
        params?: Record<string, unknown>;
      };

      // Notification -> 202 Accepted
      if (msg.id === undefined) {
        res.writeHead(202, { "Mcp-Session-Id": SESSION_ID });
        res.end();
        return;
      }

      const id = msg.id;
      const params = msg.params ?? {};

      if (msg.method === "initialize") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": SESSION_ID,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: "mock-http-mcp", version: "2.0.0" },
            },
          }),
        );
        return;
      }

      if (msg.method === "tools/list") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": SESSION_ID,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              tools: [
                {
                  name: "lookup_doc",
                  description: "Fetch a document over Streamable HTTP SSE",
                  inputSchema: {
                    type: "object",
                    properties: { key: { type: "string" } },
                    required: ["key"],
                  },
                },
              ],
            },
          }),
        );
        return;
      }

      if (msg.method === "tools/call") {
        // Respond via Streamable HTTP SSE with an intermediate notification + final result
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Mcp-Session-Id": SESSION_ID,
        });

        const notif = JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/message",
          params: { level: "info", data: "streaming-doc" },
        });
        const args = (params["arguments"] ?? {}) as Record<string, unknown>;
        const reply = JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: `doc:${String(args["key"] ?? "")}` }],
          },
        });

        res.write(`event: message\ndata: ${notif}\n\n`);
        res.write(`event: message\ndata: ${reply}\n\n`);
        res.end();
        return;
      }

      if (msg.method === "resources/list") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": SESSION_ID,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              resources: [
                { uri: "http-mem://readme", name: "Readme", mimeType: "text/markdown" },
              ],
            },
          }),
        );
        return;
      }

      if (msg.method === "resources/read") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": SESSION_ID,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              contents: [
                {
                  uri: String(params["uri"] ?? ""),
                  mimeType: "text/markdown",
                  text: "# Streamable HTTP Resource",
                },
              ],
            },
          }),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown method ${msg.method}` },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/mcp`,
    sessionDeleted: () => deleted,
    lastAuthHeader: () => capturedAuth,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("@zenshi/bundle-mcp-client — Stdio & Streamable HTTP", () => {
  it("formats deterministic namespaced tool identifiers mcp_<server>_<tool>", () => {
    expect(formatNamespacedToolName("Repo-Tools", "search.files")).toBe(
      "mcp_repo_tools_search_files",
    );
  });

  it("completes full Stdio MCP lifecycle: initialize -> tools/list -> tools/call -> resources/read -> dispose", async () => {
    const dir = makeTempDir("zenshi-mcp-stdio-");
    const scriptPath = writeMockStdioMcpServer(dir);

    const transport = new StdioMcpTransport({
      command: process.execPath,
      args: [scriptPath],
    });
    const client = new McpClient({ serverName: "local-dev", transport });

    const notifications: JsonRpcNotification[] = [];
    client.onNotification((n) => notifications.push(n));

    try {
      const init = await client.initialize();
      expect(init.serverInfo.name).toBe("mock-stdio-mcp");
      expect(init.protocolVersion).toBe(MCP_PROTOCOL_VERSION);

      await client.ping();

      // Paginated tools/list merges page 1 + page 2
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["echo-text", "sum_numbers"]);

      const callRes = await client.callTool("echo-text", { text: "hello-mcp" });
      expect(callRes.isError).toBe(false);
      expect(callRes.content).toEqual([{ type: "text", text: "echo:hello-mcp" }]);
      expect(notifications.some((n) => n.method === "notifications/progress")).toBe(true);

      // Core tool wrapper prefixes mcp_<server>_<tool>
      const coreTools = await client.toCoreTools();
      expect(coreTools.map((t) => t.schema.name)).toEqual([
        "mcp_local_dev_echo_text",
        "mcp_local_dev_sum_numbers",
      ]);

      const sumTool = coreTools.find((t) => t.schema.name === "mcp_local_dev_sum_numbers")!;
      const sumOut = await sumTool.execute({ a: 17, b: 25 }, { cwd: dir });
      expect(sumOut.isError).toBe(false);
      expect(sumOut.content).toBe("42");

      // Resources list & read
      const resources = await client.listResources();
      expect(resources).toHaveLength(1);
      expect(resources[0]?.uri).toBe("mem://status");

      const readRes = await client.readResource("mem://status");
      expect(readRes.contents[0]?.text).toBe("stdio-server-healthy");
    } finally {
      await client.dispose();
    }

    // Subsequent calls after dispose must reject cleanly
    await expect(client.listTools()).rejects.toThrow("disposed");
  });

  it("completes full Streamable HTTP MCP lifecycle including SSE streaming and DELETE session teardown", async () => {
    const mockHttp = await startMockHttpMcpServer();
    const transport = new StreamableHttpMcpTransport({
      url: mockHttp.url,
      headers: { Authorization: "Bearer test-token" },
    });
    const client = new McpClient({ serverName: "remote-docs", transport });
    const notifications: JsonRpcNotification[] = [];
    client.onNotification((n) => notifications.push(n));

    try {
      const init = await client.initialize();
      expect(init.serverInfo.name).toBe("mock-http-mcp");
      expect(transport.currentSessionId).toBe("zenshi-test-session-42");
      expect(mockHttp.lastAuthHeader()).toBe("Bearer test-token");

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["lookup_doc"]);

      // tools/call streams over text/event-stream SSE
      const callRes = await client.callTool("lookup_doc", { key: "architecture" });
      expect(callRes.content).toEqual([{ type: "text", text: "doc:architecture" }]);
      expect(notifications.some((n) => n.method === "notifications/message")).toBe(true);

      const resources = await client.listResources();
      expect(resources[0]?.uri).toBe("http-mem://readme");

      const doc = await client.readResource("http-mem://readme");
      expect(doc.contents[0]?.text).toBe("# Streamable HTTP Resource");

      await client.dispose();
      expect(mockHttp.sessionDeleted()).toBe(true);
    } finally {
      await client.dispose();
      await mockHttp.close();
    }
  });

  it("parses mcp_config.json with env interpolation and coordinates both transports via McpClientManager", async () => {
    const dir = makeTempDir("zenshi-mcp-cfg-");
    const scriptPath = writeMockStdioMcpServer(dir);
    const mockHttp = await startMockHttpMcpServer();

    const configPath = path.join(dir, "mcp_config.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          mcpServers: {
            stdioSrv: {
              command: process.execPath,
              args: [scriptPath],
            },
            httpSrv: {
              url: mockHttp.url,
              headers: {
                Authorization: "Bearer ${API_SECRET}",
              },
            },
            ignoredSrv: {
              command: "nonexistent-binary",
              disabled: true,
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const parsed = loadMcpConfigFile(configPath, { API_SECRET: "secret-xyz" });
    expect(Object.keys(parsed.mcpServers)).toEqual(["stdioSrv", "httpSrv", "ignoredSrv"]);

    const manager = new McpClientManager();
    try {
      await manager.connectAll(parsed);
      expect(manager.listServerNames()).toEqual(["stdioSrv", "httpSrv"]);

      const allTools = await manager.toCoreTools();
      expect(allTools.map((t) => t.schema.name)).toEqual([
        "mcp_stdiosrv_echo_text",
        "mcp_stdiosrv_sum_numbers",
        "mcp_httpsrv_lookup_doc",
      ]);

      const httpTool = allTools.find((t) => t.schema.name === "mcp_httpsrv_lookup_doc")!;
      const httpOut = await httpTool.execute({ key: "spec" }, { cwd: dir });
      expect(httpOut.content).toBe("doc:spec");
      expect(mockHttp.lastAuthHeader()).toBe("Bearer secret-xyz");
    } finally {
      await manager.dispose();
      await mockHttp.close();
    }

    // Invalid configs fail deterministically
    expect(() => parseMcpConfigJson("{}")).toThrow("mcpServers");
    expect(() =>
      parseMcpConfigJson(JSON.stringify({ mcpServers: { bad: { command: "x", url: "http://localhost" } } })),
    ).toThrow("cannot declare both");
    expect(() =>
      parseMcpConfigJson(JSON.stringify({ mcpServers: { bad: {} } })),
    ).toThrow("must declare either");
  });
});
