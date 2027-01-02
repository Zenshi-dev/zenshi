import {
  MCP_PROTOCOL_VERSION,
  type JsonSchemaProperty,
  type McpClientCapabilities,
  type McpContentBlock,
  type McpImplementation,
  type McpInitializeResult,
  type McpNotificationHandler,
  type McpResourceDescriptor,
  type McpResourceReadResult,
  type McpServerConfig,
  type McpToolCallResult,
  type McpToolDescriptor,
  type McpTransport,
  type NamespacedMcpTool,
  type ToolImageAttachment,
  type ToolParameterSchema,
  type ToolResult,
} from "./types.js";
import { StreamableHttpMcpTransport } from "./transport-http.js";
import { StdioMcpTransport } from "./transport-stdio.js";

const DEFAULT_CLIENT_INFO: McpImplementation = {
  name: "zenshi",
  version: "0.1.0",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Sanitize an identifier segment for safe deterministic tool naming.
 */
function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : "unnamed";
}

/**
 * Format a deterministic namespaced MCP tool name: `mcp_<server>_<tool>`.
 */
export function formatNamespacedToolName(serverName: string, toolName: string): string {
  return `mcp_${sanitizeSegment(serverName)}_${sanitizeSegment(toolName)}`;
}

const MCP_SCHEMA_META_KEYS = new Set([
  "$schema",
  "$id",
  "$vocabulary",
  "$comment",
  "examples",
]);

function cleanMcpPropSchema(propVal: Record<string, unknown>): JsonSchemaProperty {
  let effective: Record<string, unknown> = propVal;
  // Flatten simple nullable unions `{ anyOf: [{ type: "string" }, { type: "null" }] }`
  const unionKey = Array.isArray(propVal["anyOf"])
    ? "anyOf"
    : Array.isArray(propVal["oneOf"])
      ? "oneOf"
      : null;
  if (unionKey) {
    const variants = (propVal[unionKey] as unknown[]).filter(isRecord);
    const nonNull = variants.filter((v) => v["type"] !== "null");
    if (
      nonNull.length === 1 &&
      variants.length === (propVal[unionKey] as unknown[]).length &&
      typeof nonNull[0]?.["type"] === "string"
    ) {
      const merged = { ...propVal, ...nonNull[0] };
      delete merged[unionKey];
      effective = merged;
    }
  }

  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(effective)) {
    if (MCP_SCHEMA_META_KEYS.has(k)) continue;
    if (k === "maximum" && v === Number.MAX_SAFE_INTEGER) continue;
    if (k === "minimum" && v === Number.MIN_SAFE_INTEGER) continue;
    cleaned[k] = v;
  }

  const t = cleaned["type"];
  const normalizedType: JsonSchemaProperty["type"] =
    t === "string" ||
    t === "number" ||
    t === "integer" ||
    t === "boolean" ||
    t === "array" ||
    t === "object"
      ? t
      : "string";
  return {
    ...cleaned,
    type: normalizedType,
  };
}

/**
 * Normalize an MCP tool's JSON Schema into a `@zenshi/core`-compatible {@link ToolParameterSchema}.
 */
function normalizeParameterSchema(
  raw: McpToolDescriptor["inputSchema"],
): ToolParameterSchema {
  const props: Record<string, JsonSchemaProperty> = {};
  if (raw && isRecord(raw.properties)) {
    for (const [key, propVal] of Object.entries(raw.properties)) {
      if (!isRecord(propVal)) continue;
      props[key] = cleanMcpPropSchema(propVal);
    }
  }

  // Keep root constraints such as oneOf branches with their own required keys.
  const constraints = Object.fromEntries(
    Object.entries(raw).filter(([key]) => !MCP_SCHEMA_META_KEYS.has(key)),
  );
  return { ...constraints, type: "object", properties: props };
}

/** Consult the original server schema, before nullable unions are flattened for providers. */
function omitOptionalNulls(args: Record<string, unknown>, schema: McpToolDescriptor["inputSchema"]) {
  // Conditional requirements and references need a full validator. Leave them to the server.
  const conditional = [
    "$ref", "$dynamicRef", "if", "not", "allOf", "oneOf", "anyOf", "minProperties",
    "dependentRequired", "dependentSchemas", "dependencies",
  ];
  if (conditional.some(key => key in schema)) return args;
  let cleaned: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(args)) {
    if (value !== null || schema.required?.includes(key)) continue;
    const prop = schema.properties?.[key];
    if (!isRecord(prop) || prop["nullable"] === true || prop["default"] === null) continue;
    const type = prop["type"];
    if (typeof type !== "string" || !["string", "number", "integer", "boolean", "object", "array"].includes(type)) continue;
    cleaned ??= { ...args };
    delete cleaned[key];
  }
  return cleaned ?? args;
}

/**
 * Convert MCP {@link McpToolCallResult} content blocks into a `@zenshi/core`-compatible {@link ToolResult}.
 */
export function formatMcpCallResult(
  serverName: string,
  toolName: string,
  result: McpToolCallResult,
): ToolResult {
  const textParts: string[] = [];
  const images: ToolImageAttachment[] = [];

  for (const block of result.content) {
    if (block.type === "text") {
      textParts.push(block.text);
    } else if (block.type === "image") {
      const bytes = Math.floor((block.data.length * 3) / 4);
      images.push({
        mimeType: block.mimeType,
        base64: block.data,
        bytes,
      });
    } else if (block.type === "resource") {
      if (typeof block.resource.text === "string") {
        textParts.push(`[resource:${block.resource.uri}]\n${block.resource.text}`);
      } else if (typeof block.resource.blob === "string") {
        textParts.push(
          `[resource:${block.resource.uri} binary ${block.resource.mimeType ?? "application/octet-stream"}]`,
        );
      }
    }
  }

  return {
    content: textParts.join("\n"),
    isError: result.isError === true,
    ...(images.length > 0 ? { images } : {}),
    metadata: {
      mcpServer: serverName,
      mcpTool: toolName,
      contentBlocks: result.content.length,
    },
  };
}

export interface McpClientOptions {
  readonly serverName: string;
  readonly transport: McpTransport;
  readonly clientInfo?: McpImplementation;
  readonly capabilities?: McpClientCapabilities;
}

/**
 * Construct a {@link McpTransport} from a parsed {@link McpServerConfig}.
 */
export function createMcpTransport(config: McpServerConfig): McpTransport {
  if (config.transport === "stdio") {
    return new StdioMcpTransport({
      command: config.command,
      args: config.args,
      env: config.env,
      cwd: config.cwd,
      timeoutMs: config.timeoutMs,
      startupTimeoutMs: config.startupTimeoutMs,
      toolTimeoutMs: config.toolTimeoutMs,
    });
  }
  return new StreamableHttpMcpTransport({
    url: config.url,
    headers: config.headers,
    timeoutMs: config.timeoutMs,
    startupTimeoutMs: config.startupTimeoutMs,
    toolTimeoutMs: config.toolTimeoutMs,
  });
}

/**
 * Production-grade Model Context Protocol (MCP) client supporting `initialize`,
 * `tools/list`, `tools/call`, `resources/list`, `resources/read`, `ping`,
 * namespaced `mcp_<server>_<tool>` core tool adapters, and clean `dispose()`.
 */
export class McpClient {
  public readonly serverName: string;
  public readonly transport: McpTransport;
  private readonly clientInfo: McpImplementation;
  private readonly capabilities: McpClientCapabilities;
  private initResult: McpInitializeResult | null = null;
  private disposed = false;

  constructor(options: McpClientOptions) {
    this.serverName = options.serverName;
    this.transport = options.transport;
    this.clientInfo = options.clientInfo ?? DEFAULT_CLIENT_INFO;
    this.capabilities = options.capabilities ?? {};
  }

  /**
   * Create an {@link McpClient} directly from a {@link McpServerConfig}.
   */
  public static fromConfig(
    serverName: string,
    config: McpServerConfig,
    clientInfo?: McpImplementation,
  ): McpClient {
    return new McpClient({
      serverName,
      transport: createMcpTransport(config),
      clientInfo,
    });
  }

  public get serverInfo(): McpInitializeResult | null {
    return this.initResult;
  }

  public get isInitialized(): boolean {
    return this.initResult !== null;
  }

  public onNotification(handler: McpNotificationHandler): () => void {
    return this.transport.onNotification(handler);
  }

  /**
   * Execute the MCP `initialize` handshake followed by `notifications/initialized`.
   */
  public async initialize(signal?: AbortSignal): Promise<McpInitializeResult> {
    if (this.disposed) {
      throw new Error(`MCP client "${this.serverName}" has been disposed.`);
    }

    const raw = await this.transport.sendRequest(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: this.capabilities,
        clientInfo: this.clientInfo,
      },
      signal,
    );

    if (!isRecord(raw) || typeof raw["protocolVersion"] !== "string") {
      throw new Error(`MCP server "${this.serverName}" returned invalid initialize payload.`);
    }

    const serverInfoRaw = isRecord(raw["serverInfo"]) ? raw["serverInfo"] : {};
    const capabilitiesRaw = isRecord(raw["capabilities"]) ? raw["capabilities"] : {};

    const result: McpInitializeResult = {
      protocolVersion: raw["protocolVersion"],
      capabilities: capabilitiesRaw as McpInitializeResult["capabilities"],
      serverInfo: {
        name:
          typeof serverInfoRaw["name"] === "string"
            ? serverInfoRaw["name"]
            : this.serverName,
        version:
          typeof serverInfoRaw["version"] === "string" ? serverInfoRaw["version"] : "0.0.0",
      },
      ...(typeof raw["instructions"] === "string"
        ? { instructions: raw["instructions"] }
        : {}),
    };

    await this.transport.sendNotification("notifications/initialized", undefined, signal);
    this.initResult = result;
    return result;
  }

  /**
   * Send a lightweight `ping` health check.
   */
  public async ping(signal?: AbortSignal): Promise<void> {
    this.ensureInitialized();
    await this.transport.sendRequest("ping", {}, signal);
  }

  /**
   * Retrieve all tools exposed by this MCP server (automatically following `nextCursor`).
   */
  public async listTools(signal?: AbortSignal): Promise<readonly McpToolDescriptor[]> {
    this.ensureInitialized();
    const all: McpToolDescriptor[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < 50; page += 1) {
      const raw = await this.transport.sendRequest(
        "tools/list",
        cursor ? { cursor } : {},
        signal,
      );
      if (!isRecord(raw) || !Array.isArray(raw["tools"])) {
        throw new Error(`MCP server "${this.serverName}" returned invalid tools/list result.`);
      }

      for (const entry of raw["tools"]) {
        if (!isRecord(entry) || typeof entry["name"] !== "string") continue;
        const inputSchemaRaw: Record<string, unknown> = isRecord(entry["inputSchema"])
          ? entry["inputSchema"]
          : { type: "object", properties: {} };
        const { required, properties, ...constraints } = inputSchemaRaw;
        all.push({
          name: entry["name"],
          ...(typeof entry["description"] === "string"
            ? { description: entry["description"] }
            : {}),
          inputSchema: {
            ...constraints,
            type: "object",
            properties: isRecord(properties) ? properties as Record<string, Record<string, unknown>> : {},
            ...(Array.isArray(required)
              ? { required: required.filter((s): s is string => typeof s === "string") }
              : {}),
          },
        });
      }

      cursor = typeof raw["nextCursor"] === "string" && raw["nextCursor"].length > 0
        ? raw["nextCursor"]
        : undefined;
      if (!cursor) break;
    }

    return all;
  }

  /**
   * Invoke a remote MCP tool via `tools/call`.
   */
  public async callTool(
    toolName: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<McpToolCallResult> {
    this.ensureInitialized();
    const raw = await this.transport.sendRequest(
      "tools/call",
      {
        name: toolName,
        arguments: args,
      },
      signal,
    );

    if (!isRecord(raw) || !Array.isArray(raw["content"])) {
      throw new Error(
        `MCP server "${this.serverName}" returned invalid tools/call result for "${toolName}".`,
      );
    }

    const content: McpContentBlock[] = [];
    for (const block of raw["content"]) {
      if (!isRecord(block) || typeof block["type"] !== "string") continue;
      if (block["type"] === "text" && typeof block["text"] === "string") {
        content.push({ type: "text", text: block["text"] });
      } else if (
        block["type"] === "image" &&
        typeof block["data"] === "string" &&
        typeof block["mimeType"] === "string"
      ) {
        content.push({
          type: "image",
          data: block["data"],
          mimeType: block["mimeType"],
        });
      } else if (block["type"] === "resource" && isRecord(block["resource"])) {
        const res = block["resource"];
        if (typeof res["uri"] === "string") {
          content.push({
            type: "resource",
            resource: {
              uri: res["uri"],
              ...(typeof res["mimeType"] === "string" ? { mimeType: res["mimeType"] } : {}),
              ...(typeof res["text"] === "string" ? { text: res["text"] } : {}),
              ...(typeof res["blob"] === "string" ? { blob: res["blob"] } : {}),
            },
          });
        }
      }
    }

    return {
      content,
      isError: raw["isError"] === true,
    };
  }

  /**
   * Retrieve all resources exposed by this MCP server (automatically following `nextCursor`).
   */
  public async listResources(signal?: AbortSignal): Promise<readonly McpResourceDescriptor[]> {
    this.ensureInitialized();
    const all: McpResourceDescriptor[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < 50; page += 1) {
      const raw = await this.transport.sendRequest(
        "resources/list",
        cursor ? { cursor } : {},
        signal,
      );
      if (!isRecord(raw) || !Array.isArray(raw["resources"])) {
        throw new Error(`MCP server "${this.serverName}" returned invalid resources/list result.`);
      }

      for (const entry of raw["resources"]) {
        if (!isRecord(entry) || typeof entry["uri"] !== "string") continue;
        all.push({
          uri: entry["uri"],
          name: typeof entry["name"] === "string" ? entry["name"] : entry["uri"],
          ...(typeof entry["description"] === "string"
            ? { description: entry["description"] }
            : {}),
          ...(typeof entry["mimeType"] === "string" ? { mimeType: entry["mimeType"] } : {}),
        });
      }

      cursor = typeof raw["nextCursor"] === "string" && raw["nextCursor"].length > 0
        ? raw["nextCursor"]
        : undefined;
      if (!cursor) break;
    }

    return all;
  }

  /**
   * Read a specific MCP resource URI via `resources/read`.
   */
  public async readResource(uri: string, signal?: AbortSignal): Promise<McpResourceReadResult> {
    this.ensureInitialized();
    const raw = await this.transport.sendRequest("resources/read", { uri }, signal);
    if (!isRecord(raw) || !Array.isArray(raw["contents"])) {
      throw new Error(
        `MCP server "${this.serverName}" returned invalid resources/read result for "${uri}".`,
      );
    }

    const contents = raw["contents"]
      .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item["uri"] === "string")
      .map((item) => ({
        uri: item["uri"] as string,
        ...(typeof item["mimeType"] === "string" ? { mimeType: item["mimeType"] } : {}),
        ...(typeof item["text"] === "string" ? { text: item["text"] } : {}),
        ...(typeof item["blob"] === "string" ? { blob: item["blob"] } : {}),
      }));

    return { contents };
  }

  /**
   * Discover remote tools and wrap each one as a `@zenshi/core`-compatible tool
   * prefixed deterministically as `mcp_<server>_<tool>`.
   */
  public async toCoreTools(signal?: AbortSignal): Promise<readonly NamespacedMcpTool[]> {
    const descriptors = await this.listTools(signal);
    return descriptors.map((desc) => {
      const namespaced = formatNamespacedToolName(this.serverName, desc.name);
      return {
        serverName: this.serverName,
        originalName: desc.name,
        schema: {
          name: namespaced,
          description: desc.description ?? `MCP tool "${desc.name}" from server "${this.serverName}".`,
          parameters: normalizeParameterSchema(desc.inputSchema),
        },
        execute: async (args, ctx) => {
          try {
            const callResult = await this.callTool(desc.name, omitOptionalNulls(args, desc.inputSchema), ctx.signal);
            return formatMcpCallResult(this.serverName, desc.name, callResult);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
              content: `MCP tool "${namespaced}" failed: ${msg}`,
              isError: true,
              metadata: {
                mcpServer: this.serverName,
                mcpTool: desc.name,
              },
            };
          }
        },
      };
    });
  }

  /**
   * Cleanly shut down the underlying transport and terminate any child process or HTTP session.
   */
  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.transport.dispose();
  }

  private ensureInitialized(): void {
    if (this.disposed) {
      throw new Error(`MCP client "${this.serverName}" has been disposed.`);
    }
    if (!this.initResult) {
      throw new Error(`MCP client "${this.serverName}" is not initialized. Call initialize() first.`);
    }
  }
}
