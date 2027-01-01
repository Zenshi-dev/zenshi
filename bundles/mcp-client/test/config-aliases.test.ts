import { describe, expect, it } from "vitest";
import { parseMcpConfigJson } from "../src/config.js";

describe("MCP config serverUrl alias and benign type metadata (Issue #60)", () => {
  it("accepts serverUrl as a fallback alias for url on HTTP entries", () => {
    const raw = JSON.stringify({
      mcpServers: {
        hub: {
          serverUrl: "http://127.0.0.1:3425/mcp/router/hub",
          headers: {
            Authorization: "Bearer ${HUB_TOKEN}",
          },
        },
      },
    });

    const cfg = parseMcpConfigJson(raw, { HUB_TOKEN: "secret-123" });
    expect(cfg.mcpServers["hub"]).toEqual({
      transport: "http",
      url: "http://127.0.0.1:3425/mcp/router/hub",
      headers: {
        Authorization: "Bearer secret-123",
      },
    });
  });

  it("ignores benign type metadata values on HTTP and stdio entries", () => {
    const raw = JSON.stringify({
      mcpServers: {
        httpEntry: {
          type: "http",
          serverUrl: "http://127.0.0.1:3425/mcp/a",
        },
        streamableEntry: {
          type: "streamable-http",
          url: "https://example.com/mcp",
        },
        sseEntry: {
          type: "sse",
          serverUrl: "https://example.com/sse",
        },
        stdioEntry: {
          type: "stdio",
          command: "node",
          args: ["server.js"],
        },
      },
    });

    const cfg = parseMcpConfigJson(raw, {});
    expect(cfg.mcpServers["httpEntry"]).toEqual({
      transport: "http",
      url: "http://127.0.0.1:3425/mcp/a",
    });
    expect(cfg.mcpServers["streamableEntry"]).toEqual({
      transport: "http",
      url: "https://example.com/mcp",
    });
    expect(cfg.mcpServers["sseEntry"]).toEqual({
      transport: "http",
      url: "https://example.com/sse",
    });
    expect(cfg.mcpServers["stdioEntry"]).toEqual({
      transport: "stdio",
      command: "node",
      args: ["server.js"],
    });
  });

  it("prefers url when both url and serverUrl are provided", () => {
    const raw = JSON.stringify({
      mcpServers: {
        dual: {
          url: "https://primary.example.com/mcp",
          serverUrl: "https://fallback.example.com/mcp",
        },
      },
    });

    const cfg = parseMcpConfigJson(raw, {});
    expect(cfg.mcpServers["dual"]).toEqual({
      transport: "http",
      url: "https://primary.example.com/mcp",
    });
  });

  it("rejects entries declaring both command and serverUrl", () => {
    const raw = JSON.stringify({
      mcpServers: {
        invalid: {
          command: "node",
          serverUrl: "http://127.0.0.1:3425/mcp",
        },
      },
    });

    expect(() => parseMcpConfigJson(raw, {})).toThrow(/cannot declare both/i);
  });
});
