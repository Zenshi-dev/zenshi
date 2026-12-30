import {
  MAX_PLUGIN_VIEW_DOCUMENT_BYTES,
  PLUGIN_VIEW_PARTITION_PREFIX,
  PLUGIN_VIEW_PROTOCOL,
  UNATTACHED_VIEW_TTL_MS,
  type PluginViewBounds,
  type PluginViewInfo,
  type PluginViewMessageEvent,
  type PluginViewOpenInput,
} from "../shared/contracts.js";

export interface PluginViewAdapterHandle {
  readonly viewId: string;
  readonly partition: string;
  attach(bounds: PluginViewBounds): void;
  detach(): void;
  postMessage(payload: unknown): void;
  destroy(): void;
}

export interface PluginViewAdapterFactory {
  createView(params: {
    readonly viewId: string;
    readonly pluginId: string;
    readonly partition: string;
    readonly documentUrl: string;
    readonly bridgeUrl: string;
    readonly onGuestMessage: (payload: unknown) => void;
  }): PluginViewAdapterHandle;
}

export interface PluginViewDocumentEntry {
  readonly viewId: string;
  readonly pluginId: string;
  readonly html: string;
  readonly byteLength: number;
  readonly cspHeader: string;
}

export class PluginViewHostError extends Error {
  readonly code:
    | "INVALID_PLUGIN_ID"
    | "INVALID_VIEW_ID"
    | "DOCUMENT_TOO_LARGE"
    | "VIEW_NOT_FOUND";

  constructor(
    code: PluginViewHostError["code"],
    message: string,
  ) {
    super(message);
    this.name = "PluginViewHostError";
    this.code = code;
  }
}

const SAFE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function sanitizePluginPartition(pluginId: string): string {
  const trimmed = pluginId.trim();
  if (!SAFE_ID_RE.test(trimmed)) {
    throw new PluginViewHostError(
      "INVALID_PLUGIN_ID",
      `Plugin ID "${pluginId}" contains disallowed characters or exceeds 64 characters.`,
    );
  }
  return `${PLUGIN_VIEW_PARTITION_PREFIX}${trimmed.toLowerCase()}`;
}

export function buildPluginViewUrls(viewId: string): {
  readonly documentUrl: string;
  readonly bridgeUrl: string;
  readonly cspHeader: string;
} {
  const trimmed = viewId.trim();
  if (!SAFE_ID_RE.test(trimmed)) {
    throw new PluginViewHostError(
      "INVALID_VIEW_ID",
      `View ID "${viewId}" contains disallowed characters or exceeds 64 characters.`,
    );
  }
  const hostOrigin = `${PLUGIN_VIEW_PROTOCOL}://h-${trimmed}`;
  const appOrigin = `${PLUGIN_VIEW_PROTOCOL}://a-${trimmed}`;
  const cspHeader = [
    "default-src 'self' data: blob:",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    `frame-ancestors ${hostOrigin} ${appOrigin}`,
  ].join("; ");

  return {
    documentUrl: `${appOrigin}/index.html`,
    bridgeUrl: `${hostOrigin}/bridge.html`,
    cspHeader,
  };
}

export function buildBridgeHostHtml(documentUrl: string): string {
  const escaped = documentUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:transparent;}</style>
</head>
<body>
<iframe id="zenshi-plugin-frame" sandbox="allow-scripts" src="${escaped}"></iframe>
<script>
(function () {
  var frame = document.getElementById("zenshi-plugin-frame");
  var bridge = window.zenshiViewHost;
  if (!bridge || !frame) return;
  window.addEventListener("message", function (ev) {
    if (ev.source === frame.contentWindow) {
      bridge.send(ev.data);
    }
  });
  bridge.onMessage(function (payload) {
    if (frame.contentWindow) {
      frame.contentWindow.postMessage(payload, "*");
    }
  });
})();
</script>
</body>
</html>`;
}

interface ManagedPluginView {
  readonly info: PluginViewInfo;
  readonly document: PluginViewDocumentEntry;
  readonly handle: PluginViewAdapterHandle;
  attached: boolean;
  ttlTimer: ReturnType<typeof setTimeout> | null;
}

export interface PluginViewHostOptions {
  readonly adapterFactory: PluginViewAdapterFactory;
  readonly onMessage?: (event: PluginViewMessageEvent) => void;
  readonly onViewDisposed?: (viewId: string, reason: "ttl-expired" | "closed") => void;
  readonly unattachedTtlMs?: number;
  readonly maxDocumentBytes?: number;
}

/**
 * Isolated `WebContentsView` host manager enforcing:
 * - Custom protocol `zenshi-view://`
 * - Per-plugin session partition `persist:zenshi-view-<pluginId>`
 * - Hard 16 MiB UTF-8 document byte cap (`MAX_PLUGIN_VIEW_DOCUMENT_BYTES`)
 * - Hard 60s TTL reclamation for unattached views (`UNATTACHED_VIEW_TTL_MS`)
 * - Minimal `{ send, onMessage }` preload message surface
 */
export class PluginViewHostManager {
  private readonly adapterFactory: PluginViewAdapterFactory;
  private readonly onMessage?: (event: PluginViewMessageEvent) => void;
  private readonly onViewDisposed?: (viewId: string, reason: "ttl-expired" | "closed") => void;
  private readonly unattachedTtlMs: number;
  private readonly maxDocumentBytes: number;

  private readonly views = new Map<string, ManagedPluginView>();

  constructor(options: PluginViewHostOptions) {
    this.adapterFactory = options.adapterFactory;
    this.onMessage = options.onMessage;
    this.onViewDisposed = options.onViewDisposed;
    this.unattachedTtlMs = options.unattachedTtlMs ?? UNATTACHED_VIEW_TTL_MS;
    this.maxDocumentBytes = options.maxDocumentBytes ?? MAX_PLUGIN_VIEW_DOCUMENT_BYTES;
  }

  open(input: PluginViewOpenInput): PluginViewInfo {
    const partition = sanitizePluginPartition(input.pluginId);
    const urls = buildPluginViewUrls(input.viewId);
    const byteLength = Buffer.byteLength(input.html, "utf8");

    if (byteLength > this.maxDocumentBytes) {
      throw new PluginViewHostError(
        "DOCUMENT_TOO_LARGE",
        `Plugin view document (${byteLength} bytes) exceeds hard limit of ${this.maxDocumentBytes} bytes (16 MiB).`,
      );
    }

    // Replace existing view with same ID cleanly.
    if (this.views.has(input.viewId)) {
      this.close(input.viewId);
    }

    const handle = this.adapterFactory.createView({
      viewId: input.viewId,
      pluginId: input.pluginId,
      partition,
      documentUrl: urls.documentUrl,
      bridgeUrl: urls.bridgeUrl,
      onGuestMessage: (payload) => {
        this.onMessage?.({
          viewId: input.viewId,
          pluginId: input.pluginId,
          payload,
          timestamp: Date.now(),
        });
      },
    });

    const info: PluginViewInfo = {
      viewId: input.viewId,
      pluginId: input.pluginId,
      title: input.title,
      partition,
      attached: Boolean(input.bounds),
      byteLength,
      createdAt: Date.now(),
    };

    const managed: ManagedPluginView = {
      info,
      document: {
        viewId: input.viewId,
        pluginId: input.pluginId,
        html: input.html,
        byteLength,
        cspHeader: urls.cspHeader,
      },
      handle,
      attached: Boolean(input.bounds),
      ttlTimer: null,
    };

    this.views.set(input.viewId, managed);

    if (input.bounds) {
      handle.attach(input.bounds);
    } else {
      this.armUnattachedTtl(managed);
    }

    return info;
  }

  attach(viewId: string, bounds: PluginViewBounds): PluginViewInfo {
    const managed = this.views.get(viewId);
    if (!managed) {
      throw new PluginViewHostError("VIEW_NOT_FOUND", `Plugin view "${viewId}" does not exist.`);
    }
    this.clearTtl(managed);
    managed.attached = true;
    managed.handle.attach(bounds);
    return { ...managed.info, attached: true };
  }

  detach(viewId: string): boolean {
    const managed = this.views.get(viewId);
    if (!managed) return false;
    managed.attached = false;
    managed.handle.detach();
    this.armUnattachedTtl(managed);
    return true;
  }

  send(viewId: string, payload: unknown): boolean {
    const managed = this.views.get(viewId);
    if (!managed) return false;
    managed.handle.postMessage(payload);
    return true;
  }

  close(viewId: string): boolean {
    const managed = this.views.get(viewId);
    if (!managed) return false;
    this.clearTtl(managed);
    this.views.delete(viewId);
    managed.handle.destroy();
    this.onViewDisposed?.(viewId, "closed");
    return true;
  }

  list(): readonly PluginViewInfo[] {
    return [...this.views.values()].map((m) => ({ ...m.info, attached: m.attached }));
  }

  resolveProtocolDocument(requestUrl: string): {
    readonly status: number;
    readonly contentType: string;
    readonly body: string;
    readonly headers: Readonly<Record<string, string>>;
  } {
    let parsed: URL;
    try {
      parsed = new URL(requestUrl);
    } catch {
      return { status: 400, contentType: "text/plain", body: "Invalid URL", headers: {} };
    }

    if (parsed.protocol !== `${PLUGIN_VIEW_PROTOCOL}:`) {
      return { status: 403, contentType: "text/plain", body: "Forbidden protocol", headers: {} };
    }

    const host = parsed.hostname;
    if (host.startsWith("a-")) {
      const viewId = host.slice(2);
      const managed = this.views.get(viewId);
      if (!managed) {
        return { status: 404, contentType: "text/plain", body: "View not found", headers: {} };
      }
      return {
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: managed.document.html,
        headers: {
          "Content-Security-Policy": managed.document.cspHeader,
          "X-Content-Type-Options": "nosniff",
        },
      };
    }

    if (host.startsWith("h-")) {
      const viewId = host.slice(2);
      const managed = this.views.get(viewId);
      if (!managed) {
        return { status: 404, contentType: "text/plain", body: "Bridge not found", headers: {} };
      }
      const urls = buildPluginViewUrls(viewId);
      return {
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: buildBridgeHostHtml(urls.documentUrl),
        headers: {
          "Content-Security-Policy":
            `default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src ${PLUGIN_VIEW_PROTOCOL}://a-${viewId};`,
          "X-Content-Type-Options": "nosniff",
        },
      };
    }

    return { status: 404, contentType: "text/plain", body: "Unknown host", headers: {} };
  }

  disposeAll(): void {
    for (const viewId of [...this.views.keys()]) {
      this.close(viewId);
    }
  }

  private armUnattachedTtl(managed: ManagedPluginView): void {
    this.clearTtl(managed);
    managed.ttlTimer = setTimeout(() => {
      managed.ttlTimer = null;
      if (!managed.attached && this.views.has(managed.info.viewId)) {
        this.views.delete(managed.info.viewId);
        managed.handle.destroy();
        this.onViewDisposed?.(managed.info.viewId, "ttl-expired");
      }
    }, this.unattachedTtlMs);
  }

  private clearTtl(managed: ManagedPluginView): void {
    if (managed.ttlTimer !== null) {
      clearTimeout(managed.ttlTimer);
      managed.ttlTimer = null;
    }
  }
}
