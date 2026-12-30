import {
  DESKTOP_IPC_CHANNELS,
  PLUGIN_VIEW_PROTOCOL,
  type DesktopEvent,
  type DesktopRpcEnvelope,
  type DesktopRpcMap,
  type DesktopRpcMethod,
  type DesktopRpcResultEnvelope,
  type WindowControlRequest,
  type WindowControlResponse,
} from "../shared/contracts.js";

export type RpcHandlerFn<M extends DesktopRpcMethod> = (
  params: DesktopRpcMap[M]["params"],
) => Promise<DesktopRpcMap[M]["result"]> | DesktopRpcMap[M]["result"];

export type RpcHandlerRegistry = {
  readonly [M in DesktopRpcMethod]?: RpcHandlerFn<M>;
};

export interface SenderValidationResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

/**
 * Strict `senderFrame` origin validator for Main-process IPC handlers.
 *
 * Allows ONLY:
 * - Packaged local renderer `file://` URLs
 * - Local loopback Vite dev server (`http://127.0.0.1:<port>` or `http://localhost:<port>`)
 * - Explicitly allowlisted dev origin
 *
 * Explicitly blocks third-party web origins, `data:`, `javascript:`, and
 * isolated `zenshi-view://` plugin frames from reaching the Main RPC bus.
 */
export function validateSenderFrameUrl(
  frameUrl: string | null | undefined,
  extraAllowedOrigins: readonly string[] = [],
): SenderValidationResult {
  if (!frameUrl || typeof frameUrl !== "string") {
    return { allowed: false, reason: "Missing sender frame URL." };
  }

  let parsed: URL;
  try {
    parsed = new URL(frameUrl);
  } catch {
    return { allowed: false, reason: "Malformed sender frame URL." };
  }

  if (parsed.protocol === `${PLUGIN_VIEW_PROTOCOL}:`) {
    return {
      allowed: false,
      reason: "Isolated plugin views cannot invoke main desktop RPC channels.",
    };
  }

  if (parsed.protocol === "file:") {
    return { allowed: true };
  }

  if (
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
  ) {
    return { allowed: true };
  }

  if (extraAllowedOrigins.includes(parsed.origin)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: `Disallowed sender origin "${parsed.origin}" (${parsed.protocol}).`,
  };
}

export interface EventTargetSink {
  send(channel: string, event: DesktopEvent): void;
  isDestroyed?(): boolean;
}

export interface SingleBusOptions {
  readonly handlers: RpcHandlerRegistry;
  readonly windowHandler: (request: WindowControlRequest) => Promise<WindowControlResponse> | WindowControlResponse;
  readonly allowedOrigins?: readonly string[];
}

/**
 * Minimal typed single-bus IPC router (`zenshi:rpc`, `zenshi:window`,
 * `zenshi:event`) with strict `senderFrame` origin validation.
 */
export class DesktopIpcBus {
  private readonly handlers: RpcHandlerRegistry;
  private readonly windowHandler: (
    request: WindowControlRequest,
  ) => Promise<WindowControlResponse> | WindowControlResponse;
  private readonly allowedOrigins: readonly string[];
  private readonly sinks = new Set<EventTargetSink>();

  constructor(options: SingleBusOptions) {
    this.handlers = options.handlers;
    this.windowHandler = options.windowHandler;
    this.allowedOrigins = options.allowedOrigins ?? [];
  }

  attachSink(sink: EventTargetSink): () => void {
    this.sinks.add(sink);
    return () => {
      this.sinks.delete(sink);
    };
  }

  broadcast(event: DesktopEvent): void {
    for (const sink of [...this.sinks]) {
      if (sink.isDestroyed?.()) {
        this.sinks.delete(sink);
        continue;
      }
      try {
        sink.send(DESKTOP_IPC_CHANNELS.EVENT, event);
      } catch {
        this.sinks.delete(sink);
      }
    }
  }

  async handleRpcInvoke(
    senderFrameUrl: string | null | undefined,
    envelope: unknown,
  ): Promise<DesktopRpcResultEnvelope> {
    const originCheck = validateSenderFrameUrl(senderFrameUrl, this.allowedOrigins);
    if (!originCheck.allowed) {
      return {
        ok: false,
        code: "FORBIDDEN_ORIGIN",
        message: originCheck.reason ?? "Forbidden sender origin.",
      };
    }

    if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
      return {
        ok: false,
        code: "INVALID_ENVELOPE",
        message: "RPC payload must be an object containing 'method' and 'params'.",
      };
    }

    const req = envelope as Partial<DesktopRpcEnvelope>;
    if (typeof req.method !== "string" || req.method.length === 0) {
      return {
        ok: false,
        code: "INVALID_METHOD",
        message: "Missing RPC method name.",
      };
    }

    const handler = this.handlers[req.method as DesktopRpcMethod] as
      | ((params: unknown) => Promise<unknown> | unknown)
      | undefined;

    if (!handler) {
      return {
        ok: false,
        code: "METHOD_NOT_FOUND",
        message: `Unknown desktop RPC method "${req.method}".`,
      };
    }

    try {
      const data = await handler(req.params ?? {});
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        code: "RPC_ERROR",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async handleWindowInvoke(
    senderFrameUrl: string | null | undefined,
    request: unknown,
  ): Promise<WindowControlResponse> {
    const originCheck = validateSenderFrameUrl(senderFrameUrl, this.allowedOrigins);
    if (!originCheck.allowed) {
      return { ok: false };
    }
    if (typeof request !== "object" || request === null || !("action" in request)) {
      return { ok: false };
    }
    return this.windowHandler(request as WindowControlRequest);
  }
}
