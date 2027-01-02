import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";
import type { StopReason } from "@zenshi/ai";
import {
  CLI_VERSION,
  createAgentSession,
  type AgentSessionHandle,
  type CreateAgentSessionOptions,
} from "./sdk.js";

/**
 * Standard Agent Client Protocol (ACP) version supported by Zenshi.
 */
export const ACP_PROTOCOL_VERSION = 1;

export interface AcpServerOptions {
  readonly input?: Readable;
  readonly output?: Writable;
  readonly defaultSessionOptions?: CreateAgentSessionOptions;
  readonly sessionFactory?: (opts: CreateAgentSessionOptions) => Promise<AgentSessionHandle>;
}

export interface AcpServerHandle {
  readonly closed: Promise<void>;
  stop(): Promise<void>;
}

const ERR_PARSE = -32700;
const ERR_INVALID_REQUEST = -32600;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_INTERNAL = -32603;

function mapToolKind(toolName: string): "read" | "edit" | "execute" | "other" {
  switch (toolName) {
    case "read":
      return "read";
    case "write":
    case "edit":
      return "edit";
    case "bash":
      return "execute";
    default:
      return "other";
  }
}

function mapStopReasonToAcp(stopReason: StopReason): string {
  switch (stopReason) {
    case "end_turn":
    case "stop_sequence":
    case "tool_use":
      return "end_turn";
    case "max_tokens":
      return "max_tokens";
    case "cancelled":
      return "cancelled";
    case "content_filter":
      return "refusal";
    case "error":
      return "end_turn";
  }
}

function extractPromptText(rawPrompt: unknown): string {
  if (typeof rawPrompt === "string") {
    return rawPrompt.trim();
  }
  if (!Array.isArray(rawPrompt)) {
    return "";
  }
  const parts: string[] = [];
  for (const item of rawPrompt) {
    if (typeof item === "string") {
      parts.push(item);
      continue;
    }
    if (typeof item !== "object" || item === null) continue;
    const block = item as Record<string, unknown>;
    if (block["type"] === "text" && typeof block["text"] === "string") {
      parts.push(block["text"]);
    } else if (block["type"] === "resource" && typeof block["resource"] === "object" && block["resource"] !== null) {
      const resource = block["resource"] as Record<string, unknown>;
      if (typeof resource["text"] === "string") {
        const uri = typeof resource["uri"] === "string" ? resource["uri"] : "resource";
        parts.push(`[${uri}]\n${resource["text"]}`);
      }
    }
  }
  return parts.join("\n").trim();
}

/**
 * Start a standard Agent Client Protocol (ACP) JSON-RPC 2.0 stdio adapter
 * (`zenshi --mode acp`).
 *
 * Implements:
 * - `initialize`
 * - `session/new`
 * - `session/prompt` (streams `session/update` notifications: `agent_message_chunk`,
 *   `agent_thought_chunk`, `tool_call`, `tool_call_update`)
 * - `session/cancel` (request or notification)
 */
export function startAcpServer(options: AcpServerOptions = {}): AcpServerHandle {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const createSession = options.sessionFactory ?? createAgentSession;

  const sessions = new Map<string, AgentSessionHandle>();
  const inFlight = new Set<Promise<void>>();
  let stopped = false;

  const sendFrame = (frame: Record<string, unknown>): void => {
    if (!output.writableEnded) {
      output.write(`${JSON.stringify(frame)}\n`);
    }
  };

  const sendResult = (id: string | number | null, result: unknown): void => {
    sendFrame({ jsonrpc: "2.0", id, result });
  };

  const sendError = (id: string | number | null, code: number, message: string): void => {
    sendFrame({ jsonrpc: "2.0", id, error: { code, message } });
  };

  const sendUpdate = (sessionId: string, update: Record<string, unknown>): void => {
    sendFrame({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update },
    });
  };

  const dispatchMethod = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    switch (method) {
      case "initialize": {
        const clientVersion =
          typeof params["protocolVersion"] === "number"
            ? params["protocolVersion"]
            : ACP_PROTOCOL_VERSION;
        return {
          protocolVersion: Math.min(clientVersion, ACP_PROTOCOL_VERSION),
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: {
              image: true,
              audio: false,
              embeddedContext: true,
            },
            mcpCapabilities: {
              http: false,
              sse: false,
            },
          },
          agentInfo: {
            name: "zenshi",
            title: "Zenshi",
            version: CLI_VERSION,
          },
          authMethods: [],
        };
      }

      case "session/new": {
        const cwd =
          typeof params["cwd"] === "string" && params["cwd"].trim().length > 0
            ? params["cwd"]
            : options.defaultSessionOptions?.cwd;

        const handle = await createSession({
          ...options.defaultSessionOptions,
          ...(cwd !== undefined ? { cwd } : {}),
        });
        sessions.set(handle.sessionId, handle);
        return {
          sessionId: handle.sessionId,
          models: {
            currentModelId: handle.agent.model,
            availableModels: handle.listGroups().map((g) => ({
              modelId: g.id,
              name: g.id,
              description: g.description ?? `Strategy: ${g.strategy}`,
            })),
          },
        };
      }

      case "session/prompt": {
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : "";
        const handle = sessions.get(sessionId);
        if (!handle) {
          throw Object.assign(new Error(`Unknown ACP sessionId "${sessionId}".`), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }

        const promptText = extractPromptText(params["prompt"]);
        if (promptText.length === 0) {
          throw Object.assign(new Error("session/prompt requires non-empty prompt content."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }

        let capturedError: { readonly code: string; readonly message: string } | undefined;

        const unsub = handle.subscribe((event) => {
          switch (event.type) {
            case "error":
              capturedError = { code: event.error.code, message: event.error.message };
              break;
            case "text_delta":
              sendUpdate(sessionId, {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: event.text },
              });
              break;
            case "thinking_delta":
              sendUpdate(sessionId, {
                sessionUpdate: "agent_thought_chunk",
                content: { type: "text", text: event.thinking },
              });
              break;
            case "tool_execution_start":
              sendUpdate(sessionId, {
                sessionUpdate: "tool_call",
                toolCallId: event.id,
                title: `${event.name}`,
                kind: mapToolKind(event.name),
                status: "in_progress",
                rawInput: event.args,
              });
              break;
            case "tool_execution_end":
              sendUpdate(sessionId, {
                sessionUpdate: "tool_call_update",
                toolCallId: event.id,
                status: event.result.isError ? "failed" : "completed",
                content: [
                  {
                    type: "content",
                    content: { type: "text", text: event.result.content },
                  },
                ],
                rawOutput: {
                  isError: event.result.isError,
                  durationMs: event.durationMs,
                  truncated: event.result.truncated ?? false,
                  ...(event.result.spillPath !== undefined
                    ? { spillPath: event.result.spillPath }
                    : {}),
                },
              });
              break;
            case "tool_skipped":
              sendUpdate(sessionId, {
                sessionUpdate: "tool_call_update",
                toolCallId: event.id,
                status: "failed",
                content: [
                  {
                    type: "content",
                    content: { type: "text", text: event.reason },
                  },
                ],
              });
              break;
            default:
              break;
          }
        });

        try {
          const summary = await handle.prompt(promptText);
          if (summary.stopReason === "error" || capturedError !== undefined) {
            const detail = capturedError
              ? `[${capturedError.code}] ${capturedError.message}`
              : "Upstream model request failed.";
            throw Object.assign(new Error(detail), { rpcCode: ERR_INTERNAL });
          }
          return {
            stopReason: mapStopReasonToAcp(summary.stopReason),
          };
        } finally {
          unsub();
        }
      }

      case "session/cancel": {
        const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : "";
        const handle = sessions.get(sessionId);
        if (handle) {
          handle.abort();
        }
        return { cancelled: handle !== undefined };
      }

      default:
        throw Object.assign(new Error(`Unsupported ACP method: ${method}`), {
          rpcCode: ERR_METHOD_NOT_FOUND,
        });
    }
  };

  const handleLine = (rawLine: string): void => {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendError(null, ERR_PARSE, `Invalid JSON: ${msg}`);
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      sendError(null, ERR_INVALID_REQUEST, "ACP message must be a JSON object.");
      return;
    }

    const msg = parsed as {
      jsonrpc?: unknown;
      id?: string | number | null;
      method?: unknown;
      params?: unknown;
    };
    const hasId = msg.id !== undefined;
    const id = msg.id ?? null;

    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      if (hasId) sendError(id, ERR_INVALID_REQUEST, "Invalid JSON-RPC 2.0 ACP frame.");
      return;
    }

    if (
      Object.prototype.hasOwnProperty.call(msg, "params") &&
      (typeof msg.params !== "object" || msg.params === null || Array.isArray(msg.params))
    ) {
      if (hasId) sendError(id, ERR_INVALID_PARAMS, "ACP params must be an object.");
      return;
    }

    const params: Record<string, unknown> =
      typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};

    const task = (async () => {
      try {
        const result = await dispatchMethod(msg.method as string, params);
        if (hasId) sendResult(id, result);
      } catch (err) {
        const rpcCode =
          typeof (err as { rpcCode?: unknown }).rpcCode === "number"
            ? (err as { rpcCode: number }).rpcCode
            : ERR_INTERNAL;
        const text = err instanceof Error ? err.message : String(err);
        if (hasId) sendError(id, rpcCode, text);
      }
    })();

    inFlight.add(task);
    void task.finally(() => {
      inFlight.delete(task);
    });
  };

  const decoder = new StringDecoder("utf8");
  let buffer = "";

  const cleanup = async (): Promise<void> => {
    for (const handle of sessions.values()) {
      handle.abort();
      await handle.close();
    }
    sessions.clear();
  };

  const closed = new Promise<void>((resolve) => {
    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
        nl = buffer.indexOf("\n");
      }
    };

    const onEnd = (): void => {
      buffer += decoder.end();
      if (buffer.trim().length > 0) {
        handleLine(buffer);
        buffer = "";
      }
      void Promise.allSettled([...inFlight])
        .then(() => cleanup())
        .finally(resolve);
    };

    input.on("data", onData);
    input.once("end", onEnd);
    input.once("close", onEnd);
  });

  return {
    closed,
    async stop() {
      if (stopped) return;
      stopped = true;
      await Promise.allSettled([...inFlight]);
      await cleanup();
    },
  };
}
