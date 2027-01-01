import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AccountPool, RouteTelemetryBus, executeWithFailover, type StreamEvent } from "@zenshi/ai";
import { ZenshiAgent } from "@zenshi/core";

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "..");

describe("Issue #71: agent.waitForIdle and pool.resetTransientCooldowns", () => {
  it("waitForIdle returns false on timeout while running and true after abort settles", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-issue71-"));
    let signalAborted = false;
    try {
      const agent = new ZenshiAgent({
        cwd: tmpDir,
        model: "mock-model",
        streamFn: async function* (_req, opts): AsyncGenerator<StreamEvent> {
          await new Promise<void>((resolve) => {
            if (opts?.signal?.aborted) {
              signalAborted = true;
              resolve();
              return;
            }
            opts?.signal?.addEventListener(
              "abort",
              () => {
                signalAborted = true;
                resolve();
              },
              { once: true },
            );
          });
          yield {
            type: "done",
            stopReason: "end_turn",
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              reasoningTokens: 0,
              estimatedCostUsd: 0,
            },
          };
        },
      });

      expect(await agent.waitForIdle(50)).toBe(true);
      const runPromise = agent.prompt("hang");
      await new Promise((r) => setTimeout(r, 20));
      expect(await agent.waitForIdle(40)).toBe(false);

      agent.abort();
      expect(await agent.waitForIdle(1000)).toBe(true);
      expect(signalAborted).toBe(true);
      await runPromise;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("resetTransientCooldowns clears 429/5xx cooldowns while preserving 401/403 auth failures", () => {
    let now = 1_000_000;
    const pool = new AccountPool({
      now: () => now,
      endpoints: [
        {
          id: "ep-rate",
          label: "Rate Limited",
          dialect: "openai-chat",
          baseUrl: "https://example.com/v1",
          model: "m1",
          apiKey: "k1",
        },
        {
          id: "ep-auth-401",
          label: "Auth 401",
          dialect: "openai-chat",
          baseUrl: "https://example.com/v1",
          model: "m2",
          apiKey: "k2",
        },
        {
          id: "ep-auth-403",
          label: "Auth 403",
          dialect: "openai-chat",
          baseUrl: "https://example.com/v1",
          model: "m3",
          apiKey: "k3",
        },
        {
          id: "ep-multi",
          label: "Multi Key",
          dialect: "openai-chat",
          baseUrl: "https://example.com/v1",
          model: "m4",
          apiKeys: ["mk-1", "mk-2"],
        },
      ],
    });

    pool.recordFailure("ep-rate", { statusCode: 429, code: "RATE_LIMITED", reason: "rate limit" });
    pool.recordFailure("ep-auth-401", { statusCode: 401, code: "AUTH_ERROR", reason: "bad key" });
    pool.recordFailure("ep-auth-403", { statusCode: 403, code: "AUTH_ERROR", reason: "forbidden" });
    pool.recordFailure("ep-multi", { statusCode: 429, code: "RATE_LIMITED", reason: "rate limit", apiKey: "mk-1" });
    pool.recordFailure("ep-multi", { statusCode: 401, code: "AUTH_ERROR", reason: "bad key", apiKey: "mk-2" });

    expect(pool.getHealth("ep-rate", now)?.status).toBe("cooldown");
    expect(pool.getHealth("ep-auth-401", now)?.status).toBe("cooldown");
    expect(pool.getHealth("ep-auth-403", now)?.status).toBe("cooldown");
    expect(pool.getHealth("ep-multi", now)?.status).toBe("cooldown");

    const cleared = pool.resetTransientCooldowns();
    expect(cleared).toBeGreaterThanOrEqual(2);

    expect(pool.getHealth("ep-rate", now)?.status).toBe("healthy");
    expect(pool.getHealth("ep-rate", now)?.errorStreak).toBe(0);
    expect(pool.getHealth("ep-rate", now)?.cooldownUntil).toBe(0);
    expect(pool.getHealth("ep-auth-401", now)?.status).toBe("cooldown");
    expect(pool.getHealth("ep-auth-403", now)?.status).toBe("cooldown");
    expect(pool.getHealth("ep-multi", now)?.status).toBe("healthy");
    expect(pool.getHealth("ep-multi", now)?.healthyKeyCount).toBe(1);
  });
});

describe("Issue #68: retry hop telemetry includes structured errorCode and concise reason", () => {
  it("emits route:hop with errorCode and concise HTTP status reason on retry", async () => {
    const telemetry = new RouteTelemetryBus();
    const hops: Array<Record<string, unknown>> = [];
    telemetry.on("route:hop", (ev) => {
      hops.push(ev as unknown as Record<string, unknown>);
    });

    let calls = 0;
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-1",
          label: "Primary",
          dialect: "openai-chat",
          baseUrl: "https://example.com/v1",
          model: "gpt-test",
          apiKey: "test-key",
        },
      ],
    });

    const events: StreamEvent[] = [];
    const fetchMock: typeof globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "too many requests" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          id: "resp_1",
          model: "gpt-test",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    for await (const ev of executeWithFailover({
      reqId: "req-retry-hop",
      groupId: "default",
      strategy: "priority",
      selectionReason: "primary",
      candidates: pool.listEndpoints(),
      request: { model: "gpt-test", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] },
      pool,
      telemetry,
      fetchImpl: fetchMock,
      hasCustomFetch: true,
      defaultTtftTimeoutMs: 5000,
      retryPolicy: { mode: "limited", maxRetries: 2, baseDelayMs: 100, maxDelayMs: 200 },
    })) {
      events.push(ev);
    }

    const retryHop = hops.find(
      (h) => typeof h["reason"] === "string" && (h["reason"] as string).startsWith("transient_retry_"),
    );
    expect(retryHop).toBeDefined();
    expect(retryHop?.["errorCode"]).toBe("RATE_LIMITED");
    expect(retryHop?.["reason"]).toBe("transient_retry_1:HTTP 429 rate_limited");
  });
});

describe("Issue #77: desktop app.asar bloat reduction", () => {
  it("moves pure-frontend bundled dependencies to devDependencies", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const moved = [
      "@fontsource-variable/inter",
      "@fontsource-variable/jetbrains-mono",
      "lucide-react",
      "react",
      "react-dom",
    ];
    for (const dep of moved) {
      expect(pkg.dependencies?.[dep]).toBeUndefined();
      expect(pkg.devDependencies?.[dep]).toBeTruthy();
    }
  });

  it("excludes source maps, type declarations, dev bundles, and TS sources in electron-builder.yml", () => {
    const yml = fs.readFileSync(path.join(DESKTOP_ROOT, "electron-builder.yml"), "utf8");
    for (const pattern of [
      '"!**/*.map"',
      '"!**/*.d.ts"',
      '"!**/*.development.js"',
      '"!**/*.ts"',
      '"!**/*.tsx"',
    ]) {
      expect(yml).toContain(pattern);
    }
  });
});
