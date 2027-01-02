import type {
  JsonRpcErrorResponse,
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcSuccessResponse,
  McpNotificationHandler,
  McpTimeouts,
  McpTransport,
} from "./types.js";
import { McpTimeoutError, mcpRequestTimeout } from "./timeouts.js";

export interface HttpTransportOptions extends McpTimeouts {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly requestTimeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrorResponse(msg: JsonRpcResponse): msg is JsonRpcErrorResponse {
  return "error" in msg;
}

/**
 * Streamable HTTP MCP transport (MCP 2025-03-26 specification).
 * Sends JSON-RPC 2.0 POST messages, tracks `Mcp-Session-Id`, and handles both
 * direct `application/json` and streaming `text/event-stream` (SSE) responses.
 */
export class StreamableHttpMcpTransport implements McpTransport {
  public readonly kind = "http" as const;

  private readonly url: string;
  private readonly customHeaders: Readonly<Record<string, string>>;
  private readonly timeouts: McpTimeouts & { requestTimeoutMs?: number };
  private protocolVersion?: string;
  private listening = false;
  private readonly notificationHandlers = new Set<McpNotificationHandler>();
  private readonly inFlightControllers = new Set<AbortController>();
  private nextId = 1;
  private sessionId: string | undefined;
  private disposed = false;

  constructor(options: HttpTransportOptions) {
    // Validate URL eagerly
    const parsedUrl = new URL(options.url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`Unsupported MCP HTTP transport protocol: ${parsedUrl.protocol}`);
    }
    this.url = parsedUrl.toString();
    this.customHeaders = Object.fromEntries(Object.entries(options.headers ?? {}).filter(
      ([key]) => !/^(?:accept|content-type|mcp-session-id|mcp-protocol-version)$/i.test(key.trim()),
    ));
    this.timeouts = options;
  }

  /**
   * Current `Mcp-Session-Id` negotiated with the remote MCP server, if any.
   */
  public get currentSessionId(): string | undefined {
    return this.sessionId;
  }

  public onNotification(handler: McpNotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  public async sendRequest(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.disposed) {
      throw new Error("MCP HTTP transport has been disposed.");
    }
    if (signal?.aborted) {
      throw new Error(`MCP HTTP request "${method}" aborted before send.`);
    }

    const id = this.nextId;
    this.nextId += 1;

    const payload: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const controller = new AbortController();
    this.inFlightControllers.add(controller);

    const timeoutMs = mcpRequestTimeout(method, this.timeouts);
    const timer = setTimeout(() => controller.abort(new McpTimeoutError(method, timeoutMs)), timeoutMs);
    timer.unref?.();

    const onExternalAbort = (): void => {
      controller.abort(new Error(`MCP HTTP request "${method}" aborted.`));
    };
    signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const headers = this.buildHeaders();
      const response = await fetch(this.url, {
        method: "POST",
        redirect: "error",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const returnedSession = response.headers.get("mcp-session-id");
      if (response.ok && returnedSession) {
        this.sessionId = returnedSession;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`MCP HTTP request "${method}" failed with status ${response.status}.`);
      }

      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      const result = contentType.includes("text/event-stream")
        ? await this.consumeSseResponse(response, id, method)
        : this.unwrapRpcResponse(await response.json(), id, method);
      if (method === "initialize" && isRecord(result) && typeof result["protocolVersion"] === "string") {
        this.protocolVersion = result["protocolVersion"];
      }
      return result;
    } catch (err) {
      throw controller.signal.aborted ? controller.signal.reason : err;
    } finally {
      clearTimeout(timer);
      this.inFlightControllers.delete(controller);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  public async sendNotification(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    if (this.disposed) {
      throw new Error("MCP HTTP transport has been disposed.");
    }

    const payload: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const controller = new AbortController();
    this.inFlightControllers.add(controller);
    const timeoutMs = mcpRequestTimeout(method, this.timeouts);
    const abort = () => controller.abort(new Error("MCP notification aborted."));
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new McpTimeoutError(method, timeoutMs)), timeoutMs);
    timer.unref?.();

    try {
      const response = await fetch(this.url, {
        method: "POST",
        redirect: "error",
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const returnedSession = response.headers.get("mcp-session-id");
      if (response.ok && returnedSession) {
        this.sessionId = returnedSession;
      }

      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) {
        throw new Error(`MCP HTTP notification "${method}" failed with status ${response.status}.`);
      }
    } catch (err) {
      throw controller.signal.aborted ? controller.signal.reason : err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      this.inFlightControllers.delete(controller);
    }
  }

  /** Optional receive-only stream for servers advertising tool list changes. A 405 is normal. */
  public startNotifications(): void {
    if (this.disposed || this.listening) return;
    this.listening = true;
    const controller = new AbortController();
    this.inFlightControllers.add(controller);
    void fetch(this.url, {
      method: "GET",
      redirect: "error",
      headers: { ...this.buildHeaders(), Accept: "text/event-stream" },
      signal: controller.signal,
    }).then(async (response) => {
      if (response.ok && response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
        await this.consumeSseResponse(response, undefined, "notifications");
      } else {
        await response.body?.cancel();
      }
    }).catch(() => undefined).finally(() => {
      this.listening = false;
      this.inFlightControllers.delete(controller);
    });
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    for (const controller of this.inFlightControllers) {
      controller.abort(new Error("MCP HTTP transport disposed."));
    }
    this.inFlightControllers.clear();
    this.notificationHandlers.clear();

    // Best-effort MCP Streamable HTTP session termination (DELETE with Mcp-Session-Id)
    if (this.sessionId) {
      const sid = this.sessionId;
      this.sessionId = undefined;
      try {
        const deleteCtrl = new AbortController();
        const timer = setTimeout(() => deleteCtrl.abort(), 1500);
        timer.unref?.();
        try {
          const headers: Record<string, string> = {
            ...this.buildHeaders(),
            "Mcp-Session-Id": sid,
          };
          const response = await fetch(this.url, {
            method: "DELETE",
            redirect: "error",
            headers,
            signal: deleteCtrl.signal,
          });
          await response.body?.cancel();
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // best-effort teardown
      }
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.customHeaders,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (this.protocolVersion) headers["MCP-Protocol-Version"] = this.protocolVersion;
    if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }
    return headers;
  }

  private unwrapRpcResponse(parsed: unknown, expectedId: number, method: string): unknown {
    if (Array.isArray(parsed)) {
      const found = parsed.find(
        (item) => isRecord(item) && Number(item["id"]) === expectedId,
      );
      if (!found) {
        throw new Error(`MCP HTTP batch response did not contain id=${expectedId} for "${method}".`);
      }
      return this.unwrapRpcResponse(found, expectedId, method);
    }

    if (!isRecord(parsed) || Number(parsed["id"]) !== expectedId || (!("result" in parsed) && !("error" in parsed))) {
      throw new Error(`Invalid JSON-RPC response payload for MCP method "${method}".`);
    }

    const rpc = parsed as unknown as JsonRpcResponse;
    if (isErrorResponse(rpc)) {
      throw new Error(`MCP JSON-RPC error (${rpc.error.code}): ${rpc.error.message}`);
    }
    return (rpc as JsonRpcSuccessResponse).result;
  }

  private async consumeSseResponse(
    response: Response,
    expectedId: number | undefined,
    method: string,
  ): Promise<unknown> {
    const body = response.body;
    if (!body) {
      throw new Error(`MCP SSE stream for "${method}" had an empty body.`);
    }

    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let dataLines: string[] = [];

    const processEvent = (): { matched: boolean; value?: unknown } => {
      if (dataLines.length === 0) return { matched: false };
      const rawData = dataLines.join("\n").trim();
      dataLines = [];
      if (!rawData || rawData === "[DONE]") return { matched: false };

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        return { matched: false };
      }
      if (!isRecord(parsed)) return { matched: false };

      // Dispatch server notifications emitted along the SSE stream
      if (typeof parsed["method"] === "string" && !("id" in parsed)) {
        const notification: JsonRpcNotification = {
          jsonrpc: "2.0",
          method: parsed["method"],
          ...(isRecord(parsed["params"]) ? { params: parsed["params"] } : {}),
        };
        for (const handler of this.notificationHandlers) {
          try {
            handler(notification);
          } catch {
            // isolate observer errors
          }
        }
        return { matched: false };
      }

      if (expectedId !== undefined && "id" in parsed && Number(parsed["id"]) === expectedId) {
        return { matched: true, value: this.unwrapRpcResponse(parsed, expectedId, method) };
      }

      return { matched: false };
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
          buffer = buffer.slice(newlineIdx + 1);

          if (line === "") {
            const eventOutcome = processEvent();
            if (eventOutcome.matched) {
              return eventOutcome.value;
            }
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }

      // Flush final buffered event if stream closed without trailing blank line
      if (buffer.startsWith("data:")) {
        dataLines.push(buffer.slice(5).trimStart());
      }
      const trailing = processEvent();
      if (trailing.matched) {
        return trailing.value;
      }

      if (expectedId === undefined) return;
      throw new Error(`MCP SSE stream for "${method}" closed before returning response id=${expectedId}.`);
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}
