import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  createLocalAwareFetch,
  directNodeFetch,
  hasActiveEnvProxy,
  isSpecialLocalOrVirtualHost,
} from "../src/index.js";

describe("local-aware proxy-safe transport", () => {
  const savedHttpProxy = process.env["HTTP_PROXY"];
  const savedHttpsProxy = process.env["HTTPS_PROXY"];

  afterEach(() => {
    if (savedHttpProxy === undefined) delete process.env["HTTP_PROXY"];
    else process.env["HTTP_PROXY"] = savedHttpProxy;
    if (savedHttpsProxy === undefined) delete process.env["HTTPS_PROXY"];
    else process.env["HTTPS_PROXY"] = savedHttpsProxy;
  });

  it("classifies loopback, RFC1918, RFC2544 (198.18.0.0/15), and RFC6598 (100.64.0.0/10) hosts", () => {
    expect(isSpecialLocalOrVirtualHost("localhost")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("127.0.0.1")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("[::1]")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("10.0.1.5")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("172.16.0.1")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("172.31.255.254")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("192.168.1.20")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("198.18.0.1")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("198.19.255.255")).toBe(true);
    expect(isSpecialLocalOrVirtualHost("100.64.12.3")).toBe(true);

    expect(isSpecialLocalOrVirtualHost("198.20.0.1")).toBe(false);
    expect(isSpecialLocalOrVirtualHost("172.32.0.1")).toBe(false);
    expect(isSpecialLocalOrVirtualHost("8.8.8.8")).toBe(false);
    expect(isSpecialLocalOrVirtualHost("api.openai.com")).toBe(false);
  });

  it("detects active proxy environment variables", () => {
    delete process.env["HTTP_PROXY"];
    delete process.env["HTTPS_PROXY"];
    expect(hasActiveEnvProxy({})).toBe(false);
    expect(hasActiveEnvProxy({ HTTP_PROXY: "http://127.0.0.1:7897" })).toBe(true);
  });

  it("streams SSE and JSON directly via directNodeFetch even when a broken HTTP_PROXY is set", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"id":"1","choices":[{"index":0,"delta":{"content":"OK"}}]}\n\n');
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      // Point HTTP_PROXY at an unreachable dead port; local-aware fetch must still succeed directly.
      process.env["HTTP_PROXY"] = "http://127.0.0.1:1";
      const smartFetch = createLocalAwareFetch();
      const res = await smartFetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stream: true }),
      });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain('"content":"OK"');

      const directRes = await directNodeFetch(new URL(`http://127.0.0.1:${port}/health`));
      expect(await directRes.json()).toEqual({ ok: true });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
