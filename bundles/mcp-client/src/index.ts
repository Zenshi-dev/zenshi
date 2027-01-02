/**
 * `@zenshi/bundle-mcp-client` — Zero-dependency Model Context Protocol (MCP) client
 * supporting Stdio (child process JSON-RPC 2.0) and Streamable HTTP transports,
 * `initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`,
 * namespaced `mcp_<server>_<tool>` adapters, `mcp_config.json` parsing, and clean disposal.
 */

export {
  MCP_PROTOCOL_VERSION,
  type JsonRpcErrorObject,
  type JsonRpcErrorResponse,
  type JsonRpcId,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcSuccessResponse,
  type JsonSchemaProperty,
  type McpClientCapabilities,
  type McpConfigFile,
  type McpContentBlock,
  type McpEmbeddedResourceContent,
  type McpHttpServerConfig,
  type McpImageContent,
  type McpImplementation,
  type McpInitializeResult,
  type McpNotificationHandler,
  type McpResourceContents,
  type McpResourceDescriptor,
  type McpResourceReadResult,
  type McpServerCapabilities,
  type McpServerConfig,
  type McpStdioServerConfig,
  type McpTextContent,
  type McpTimeouts,
  type McpToolCallResult,
  type McpToolDescriptor,
  type McpToolInputSchema,
  type McpTransport,
  type NamespacedMcpTool,
  type ToolExecutionContext,
  type ToolImageAttachment,
  type ToolParameterSchema,
  type ToolResult,
  type ToolSchema,
} from "./types.js";

export {
  StdioMcpTransport,
  resolveStdioSpawnSpec,
  type StdioTransportOptions,
} from "./transport-stdio.js";
export {
  StreamableHttpMcpTransport,
  type HttpTransportOptions,
} from "./transport-http.js";
export {
  McpClient,
  createMcpTransport,
  formatMcpCallResult,
  formatNamespacedToolName,
  type McpClientOptions,
} from "./client.js";
export { McpTimeoutError, mcpFailureDetail, mcpRequestTimeout, parseMcpTimeouts } from "./timeouts.js";
export {
  McpClientManager,
  loadMcpConfigFile,
  parseMcpConfigJson,
} from "./config.js";
