/**
 * Strongly typed JSON-RPC 2.0, MCP protocol, configuration, and `@zenshi/core`-compatible
 * tool adapter contracts for `@zenshi/bundle-mcp-client`.
 */

export const MCP_PROTOCOL_VERSION = "2025-03-26" as const;

export type JsonRpcId = number | string;

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result: unknown;
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId | null;
  readonly error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface McpImplementation {
  readonly name: string;
  readonly version: string;
}

export interface McpServerCapabilities {
  readonly tools?: Readonly<Record<string, unknown>>;
  readonly resources?: Readonly<Record<string, unknown>>;
  readonly prompts?: Readonly<Record<string, unknown>>;
  readonly logging?: Readonly<Record<string, unknown>>;
}

export interface McpClientCapabilities {
  readonly roots?: { readonly listChanged?: boolean };
  readonly sampling?: Readonly<Record<string, unknown>>;
}

export interface McpInitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: McpServerCapabilities;
  readonly serverInfo: McpImplementation;
  readonly instructions?: string;
}

export interface McpToolInputSchema {
  readonly type: "object";
  readonly properties?: Readonly<Record<string, Record<string, unknown>>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly [key: string]: unknown;
}

export interface McpToolDescriptor {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: McpToolInputSchema;
}

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface McpImageContent {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

export interface McpEmbeddedResourceContent {
  readonly type: "resource";
  readonly resource: {
    readonly uri: string;
    readonly mimeType?: string;
    readonly text?: string;
    readonly blob?: string;
  };
}

export type McpContentBlock =
  | McpTextContent
  | McpImageContent
  | McpEmbeddedResourceContent;

export interface McpToolCallResult {
  readonly content: readonly McpContentBlock[];
  readonly isError?: boolean;
}

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface McpResourceContents {
  readonly uri: string;
  readonly mimeType?: string;
  readonly text?: string;
  readonly blob?: string;
}

export interface McpResourceReadResult {
  readonly contents: readonly McpResourceContents[];
}

export type McpNotificationHandler = (notification: JsonRpcNotification) => void;

export interface McpTransport {
  readonly kind: "stdio" | "http";
  sendRequest(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  sendNotification(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<void>;
  startNotifications?(): void;
  onNotification(handler: McpNotificationHandler): () => void;
  dispose(): Promise<void>;
}

export interface McpTimeouts {
  readonly timeoutMs?: number;
  readonly startupTimeoutMs?: number;
  readonly toolTimeoutMs?: number;
}

export interface McpStdioServerConfig extends McpTimeouts {
  readonly transport: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly disabled?: boolean;
}

export interface McpHttpServerConfig extends McpTimeouts {
  readonly transport: "http";
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly disabled?: boolean;
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;

export interface McpConfigFile {
  readonly mcpServers: Readonly<Record<string, McpServerConfig>>;
}

// Structurally compatible tool types aligned with `@zenshi/core`

export interface JsonSchemaProperty {
  readonly type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly items?: JsonSchemaProperty;
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly default?: string | number | boolean | null;
  readonly [key: string]: unknown;
}

export interface ToolParameterSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly [key: string]: unknown;
}

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: ToolParameterSchema;
}

export interface ToolExecutionContext {
  readonly cwd: string;
  readonly signal?: AbortSignal;
}

export interface ToolImageAttachment {
  readonly mimeType: string;
  readonly base64: string;
  readonly bytes: number;
}

export interface ToolResult {
  readonly content: string;
  readonly isError: boolean;
  readonly images?: readonly ToolImageAttachment[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface NamespacedMcpTool {
  readonly serverName: string;
  readonly originalName: string;
  readonly schema: ToolSchema;
  execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolResult>;
}
