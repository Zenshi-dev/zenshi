import { describe, expect, it } from "vitest";
import { classifyTurnError } from "../src/shared/turn-error.js";

describe("classifyTurnError", () => {
  it("maps MAX_TURNS_EXCEEDED to continuable non-retryable max_turns notice", () => {
    const notice = classifyTurnError({
      code: "MAX_TURNS_EXCEEDED",
      message: "Stopped after reaching maximum turn limit (100 turns).",
      retryable: false,
    });
    expect(notice.category).toBe("max_turns");
    expect(notice.continuable).toBe(true);
    expect(notice.retryable).toBe(false);
  });

  it("maps MAX_TOKENS_TRUNCATED to continuable max_tokens notice", () => {
    const notice = classifyTurnError({
      code: "MAX_TOKENS_TRUNCATED",
      message: "Output reached max_tokens limit and was truncated.",
    });
    expect(notice.category).toBe("max_tokens");
    expect(notice.continuable).toBe(true);
    expect(notice.retryable).toBe(false);
  });

  it("extracts HTTP status codes and recommends model switching on 429/529/5xx", () => {
    const rateLimited = classifyTurnError({ message: "Upstream returned HTTP 429 Too Many Requests" });
    expect(rateLimited.category).toBe("rate_limit");
    expect(rateLimited.httpStatus).toBe(429);
    expect(rateLimited.retryable).toBe(true);
    expect(rateLimited.modelSwitchHelps).toBe(true);

    const overloaded = classifyTurnError({ message: "HTTP 529 overloaded_error" });
    expect(overloaded.category).toBe("overloaded");
    expect(overloaded.httpStatus).toBe(529);
    expect(overloaded.retryable).toBe(true);
    expect(overloaded.modelSwitchHelps).toBe(true);

    const gatewayErr = classifyTurnError({ message: "HTTP 502 Bad Gateway" });
    expect(gatewayErr.category).toBe("server_error");
    expect(gatewayErr.httpStatus).toBe(502);
    expect(gatewayErr.retryable).toBe(true);
    expect(gatewayErr.modelSwitchHelps).toBe(true);
  });

  it("maps auth, context_length, and network errors cleanly", () => {
    expect(classifyTurnError({ message: "HTTP 401 invalid_api_key" }).category).toBe("auth");
    expect(classifyTurnError({ message: "HTTP 413 prompt is too long (context_length_exceeded)" }).category).toBe(
      "context_length",
    );
    expect(classifyTurnError({ message: "TypeError: fetch failed (ECONNRESET)" }).category).toBe("network");
  });
});
