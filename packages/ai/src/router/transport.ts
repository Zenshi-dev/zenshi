/**
 * Proxy-safe HTTP transport for `@zenshi/ai`.
 *
 * Supports:
 *   1. Automatic direct local socket bypass for loopback, RFC 1918, link-local,
 *      RFC 2544 (`198.18.0.0/15`), and RFC 6598 (`100.64.0.0/10`) hosts when
 *      an environment proxy is active.
 *   2. Per-endpoint `proxyUrl` routing (`"direct"` to bypass environment proxies
 *      for public hosts, or an explicit `http://` / `https://` proxy URL using
 *      HTTP proxy forwarding and HTTPS `CONNECT` TLS tunneling).
 */

import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import tls from "node:tls";
import type { ModelEndpoint } from "./types.js";

const directHttpAgent = new http.Agent({ keepAlive: true });
const directHttpsAgent = new https.Agent({ keepAlive: true });

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * Return `true` when `hostname` belongs to an IANA loopback, private RFC 1918,
 * link-local RFC 3927, virtual-NIC/benchmark RFC 2544 (`198.18.0.0/15`),
 * CGNAT/mesh RFC 6598 (`100.64.0.0/10`), or `.local` / `localhost` address.
 */
export function isSpecialLocalOrVirtualHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:1"
  ) {
    return true;
  }

  // IPv6 link-local (fe80::/10) and unique-local (fc00::/7 -> fc.. / fd..)
  if (host.includes(":")) {
    if (
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb")
    ) {
      return true;
    }
    if (host.startsWith("fc") || host.startsWith("fd")) {
      return true;
    }
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4Match) {
    return false;
  }

  const a = Number(ipv4Match[1]);
  const b = Number(ipv4Match[2]);
  const c = Number(ipv4Match[3]);
  const d = Number(ipv4Match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) {
    return false;
  }

  if (a === 0 || a === 127 || a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  // RFC 2544 (198.18.0.0/15) — virtual TUN adapter / local benchmark gateway subnet
  if (a === 198 && (b === 18 || b === 19)) return true;
  // RFC 6598 (100.64.0.0/10) — shared mesh / CGNAT subnet
  if (a === 100 && b >= 64 && b <= 127) return true;

  return false;
}

export function hasActiveEnvProxy(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env["HTTP_PROXY"] ||
      env["HTTPS_PROXY"] ||
      env["ALL_PROXY"] ||
      env["http_proxy"] ||
      env["https_proxy"] ||
      env["all_proxy"],
  );
}

function serializeRequestBody(body: RequestInit["body"]): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  return Buffer.from(String(body), "utf8");
}

function createAbortError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === "string" ? reason : "The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function buildWebResponseFromIncoming(res: http.IncomingMessage): Response {
  const responseHeaders = new Headers();
  for (const [key, val] of Object.entries(res.headers)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (const item of val) responseHeaders.append(key, item);
    } else {
      responseHeaders.set(key, val);
    }
  }

  const status = res.statusCode ?? 200;
  const webStream = NULL_BODY_STATUSES.has(status)
    ? null
    : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);

  return new Response(webStream, {
    status,
    statusText: res.statusMessage ?? "",
    headers: responseHeaders,
  });
}

function buildNormalizedHeaders(
  initHeaders: RequestInit["headers"],
  bodyBuf: Buffer | undefined,
): Record<string, string> {
  const outHeaders: Record<string, string> = {};
  if (initHeaders) {
    const normalized = new Headers(initHeaders);
    normalized.forEach((value, key) => {
      outHeaders[key] = value;
    });
  }
  if (bodyBuf && outHeaders["content-length"] === undefined) {
    outHeaders["content-length"] = String(bodyBuf.byteLength);
  }
  return outHeaders;
}

/**
 * Execute an HTTP(S) request directly via `node:http` / `node:https` using a dedicated
 * keep-alive agent (never routed through `NODE_USE_ENV_PROXY`), returning a streaming
 * Web `Response` compatible with `parseSseStream`.
 */
export function directNodeFetch(url: URL, init?: RequestInit): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) {
      reject(createAbortError(signal.reason));
      return;
    }

    const isHttps = url.protocol === "https:";
    const mod = isHttps ? https : http;
    const agent = isHttps ? directHttpsAgent : directHttpAgent;
    const method = (init?.method ?? "GET").toUpperCase();
    const bodyBuf = serializeRequestBody(init?.body);
    const outHeaders = buildNormalizedHeaders(init?.headers, bodyBuf);

    let settled = false;
    let activeRes: http.IncomingMessage | undefined;

    const onAbort = (): void => {
      const abortErr = createAbortError(signal?.reason);
      req.destroy(abortErr);
      activeRes?.destroy(abortErr);
      if (!settled) {
        settled = true;
        reject(abortErr);
      }
    };

    const cleanupAbort = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };

    const req = mod.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        headers: outHeaders,
        agent,
      },
      (res) => {
        activeRes = res;
        res.once("close", cleanupAbort);
        res.once("end", cleanupAbort);

        if (!settled) {
          settled = true;
          resolve(buildWebResponseFromIncoming(res));
        }
      },
    );

    signal?.addEventListener("abort", onAbort, { once: true });

    req.once("error", (err) => {
      cleanupAbort();
      if (!settled) {
        settled = true;
        reject(signal?.aborted ? createAbortError(signal.reason) : err);
      }
    });

    if (bodyBuf && bodyBuf.byteLength > 0) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

function buildProxyAuthHeader(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) {
    return undefined;
  }
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;
}

/**
 * Execute an HTTP(S) request through an explicit per-endpoint HTTP/HTTPS proxy URL,
 * using standard HTTP proxy forwarding for `http:` targets and `CONNECT` TLS
 * tunneling for `https:` targets.
 */
export function proxyNodeFetch(
  targetUrl: URL,
  rawProxyUrl: string,
  init?: RequestInit,
): Promise<Response> {
  if (rawProxyUrl.trim().toLowerCase() === "direct") {
    return directNodeFetch(targetUrl, init);
  }

  const proxyUrl = new URL(rawProxyUrl);
  const proxyIsHttps = proxyUrl.protocol === "https:";
  const proxyMod = proxyIsHttps ? https : http;
  const proxyHost = proxyUrl.hostname.replace(/^\[|\]$/g, "");
  const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : proxyIsHttps ? 443 : 80;
  const proxyAuth = buildProxyAuthHeader(proxyUrl);

  const signal = init?.signal ?? undefined;
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason));
  }

  const method = (init?.method ?? "GET").toUpperCase();
  const bodyBuf = serializeRequestBody(init?.body);
  const outHeaders = buildNormalizedHeaders(init?.headers, bodyBuf);
  const targetIsHttps = targetUrl.protocol === "https:";

  // Plain HTTP target via HTTP(S) proxy: forward absolute request URI directly.
  if (!targetIsHttps) {
    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let activeRes: http.IncomingMessage | undefined;

      if (proxyAuth && outHeaders["proxy-authorization"] === undefined) {
        outHeaders["proxy-authorization"] = proxyAuth;
      }
      outHeaders["host"] = targetUrl.host;

      const onAbort = (): void => {
        const abortErr = createAbortError(signal?.reason);
        req.destroy(abortErr);
        activeRes?.destroy(abortErr);
        if (!settled) {
          settled = true;
          reject(abortErr);
        }
      };

      const cleanupAbort = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };

      const req = proxyMod.request(
        {
          protocol: proxyUrl.protocol,
          hostname: proxyHost,
          port: proxyPort,
          method,
          path: targetUrl.href,
          headers: outHeaders,
          agent: false,
        },
        (res) => {
          activeRes = res;
          res.once("close", cleanupAbort);
          res.once("end", cleanupAbort);
          if (!settled) {
            settled = true;
            resolve(buildWebResponseFromIncoming(res));
          }
        },
      );

      signal?.addEventListener("abort", onAbort, { once: true });
      req.once("error", (err) => {
        cleanupAbort();
        if (!settled) {
          settled = true;
          reject(signal?.aborted ? createAbortError(signal.reason) : err);
        }
      });

      if (bodyBuf && bodyBuf.byteLength > 0) {
        req.write(bodyBuf);
      }
      req.end();
    });
  }

  // HTTPS target via HTTP(S) proxy: establish CONNECT tunnel then TLS handshake.
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let activeSocket: Socket | undefined;
    let innerReq: http.ClientRequest | undefined;
    let activeRes: http.IncomingMessage | undefined;

    const targetHost = targetUrl.hostname.replace(/^\[|\]$/g, "");
    const targetPort = targetUrl.port ? Number(targetUrl.port) : 443;
    const connectAuthority = `${targetUrl.hostname}:${targetPort}`;

    const connectHeaders: Record<string, string> = {
      Host: connectAuthority,
    };
    if (proxyAuth) {
      connectHeaders["Proxy-Authorization"] = proxyAuth;
    }

    const onAbort = (): void => {
      const abortErr = createAbortError(signal?.reason);
      connectReq.destroy(abortErr);
      innerReq?.destroy(abortErr);
      activeRes?.destroy(abortErr);
      activeSocket?.destroy(abortErr);
      if (!settled) {
        settled = true;
        reject(abortErr);
      }
    };

    const cleanupAbort = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };

    const connectReq = proxyMod.request({
      protocol: proxyUrl.protocol,
      hostname: proxyHost,
      port: proxyPort,
      method: "CONNECT",
      path: connectAuthority,
      headers: connectHeaders,
      agent: false,
    });

    signal?.addEventListener("abort", onAbort, { once: true });

    connectReq.once("error", (err) => {
      cleanupAbort();
      if (!settled) {
        settled = true;
        reject(signal?.aborted ? createAbortError(signal.reason) : err);
      }
    });

    connectReq.once("connect", (connectRes, tunnelSocket: Socket, head: Buffer) => {
      activeSocket = tunnelSocket;
      if ((connectRes.statusCode ?? 500) !== 200) {
        tunnelSocket.destroy();
        cleanupAbort();
        if (!settled) {
          settled = true;
          reject(
            new Error(
              `Proxy CONNECT rejected with HTTP ${connectRes.statusCode ?? 502}`,
            ),
          );
        }
        return;
      }

      if (head.byteLength > 0) {
        tunnelSocket.unshift(head);
      }

      const tlsSocket = tls.connect({
        socket: tunnelSocket,
        servername: targetHost,
      });

      const tunnelAgent = new https.Agent({ keepAlive: false });
      (
        tunnelAgent as unknown as {
          createConnection: () => tls.TLSSocket;
        }
      ).createConnection = () => tlsSocket;

      innerReq = https.request(
        {
          protocol: "https:",
          hostname: targetHost,
          port: targetPort,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method,
          headers: outHeaders,
          agent: tunnelAgent,
        },
        (res) => {
          activeRes = res;
          res.once("close", cleanupAbort);
          res.once("end", cleanupAbort);
          if (!settled) {
            settled = true;
            resolve(buildWebResponseFromIncoming(res));
          }
        },
      );

      innerReq.once("error", (err) => {
        cleanupAbort();
        if (!settled) {
          settled = true;
          reject(signal?.aborted ? createAbortError(signal.reason) : err);
        }
      });

      if (bodyBuf && bodyBuf.byteLength > 0) {
        innerReq.write(bodyBuf);
      }
      innerReq.end();
    });

    connectReq.end();
  });
}

function extractRequestUrl(input: string | URL | Request): URL | undefined {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return input;
    if (typeof input === "object" && input !== null && typeof input.url === "string") {
      return new URL(input.url);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Resolve the effective `fetch` function for an endpoint, honoring per-endpoint
 * `endpoint.proxyUrl` (`"direct"` or `"http(s)://..."`) while preserving explicit
 * caller/test `fetch` overrides.
 */
export function resolveEndpointFetch(
  endpoint: Pick<ModelEndpoint, "proxyUrl">,
  baseFetch: typeof globalThis.fetch,
  hasCustomFetch = false,
): typeof globalThis.fetch {
  const proxySetting = endpoint.proxyUrl?.trim();
  if (!proxySetting || hasCustomFetch) {
    return baseFetch;
  }
  // Respect globalThis.fetch vitest mocks when active.
  if (typeof globalThis.fetch === "function" && "mock" in globalThis.fetch) {
    return baseFetch;
  }

  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const parsedUrl = extractRequestUrl(input);
    if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
      return baseFetch(input, init);
    }
    if (proxySetting.toLowerCase() === "direct") {
      return directNodeFetch(parsedUrl, init);
    }
    return proxyNodeFetch(parsedUrl, proxySetting, init);
  }) as typeof globalThis.fetch;
}

/**
 * Create a `fetch`-compatible transport that automatically uses direct local sockets
 * for non-public / virtual-NIC / mesh endpoints when an environment proxy is active,
 * while preserving `globalThis.fetch` (and test mocks) everywhere else.
 */
export function createLocalAwareFetch(): typeof globalThis.fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const currentGlobalFetch = globalThis.fetch;
    // Respect unit-test spies/stubs installed on globalThis.fetch.
    if (typeof currentGlobalFetch === "function" && "mock" in currentGlobalFetch) {
      return currentGlobalFetch(input, init);
    }

    const parsedUrl = extractRequestUrl(input);
    if (
      parsedUrl &&
      (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") &&
      hasActiveEnvProxy() &&
      isSpecialLocalOrVirtualHost(parsedUrl.hostname)
    ) {
      return directNodeFetch(parsedUrl, init);
    }

    return currentGlobalFetch.call(globalThis, input, init);
  }) as typeof globalThis.fetch;
}
