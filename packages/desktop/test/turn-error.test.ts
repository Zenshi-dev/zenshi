import { describe, expect, it } from "vitest";
import { formatToolCallHeading } from "../src/renderer/components/chat/ChatCanvas.js";
import { classifyTurnError } from "../src/shared/turn-error.js";

describe("classifyTurnError", () => {
  it("keeps repeated MCP failures separate from provider errors even for network tools", () => {
    expect(classifyTurnError({
      code: "MCP_REPEATED_FAILURE", message: "Stopped after mcp_network_check returned the same error.",
    })).toMatchObject({ category: "execution", retryable: false, continuable: false, modelSwitchHelps: false });
  });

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

  it("#17: classifies upstream vLLM grammar crashes and generic execution faults with Retry + Switch model actions", () => {
    const grammarErr = classifyTurnError({
      code: "invalid_prompt",
      message: "Invalid grammar specification: 'triggers'",
      retryable: false,
    });
    expect(grammarErr.category).toBe("server_error");
    expect(grammarErr.retryable).toBe(true);
    expect(grammarErr.modelSwitchHelps).toBe(true);

    const genericErr = classifyTurnError({
      code: "invalid_prompt",
      message: "Unexpected upstream validation error",
      retryable: false,
    });
    expect(genericErr.category).toBe("execution");
    expect(genericErr.retryable).toBe(true);
    expect(genericErr.modelSwitchHelps).toBe(true);
  });
});

describe("formatToolCallHeading Windows shell boilerplate denoising", () => {
  it("strips leading chcp 65001 and Console encoding setup from single-line Bash headings", () => {
    const heading = formatToolCallHeading({
      id: "tc-1",
      name: "bash",
      argsSummary: "",
      argsJson: JSON.stringify({
        command:
          "chcp 65001 > $null; [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Content ~/.zenshi/mcp.json",
      }),
      status: "done",
    });
    expect(heading.verb).toBe("Bash");
    expect(heading.target).toBe("Get-Content ~/.zenshi/mcp.json");
  });

  it("extracts toolSummary and strips leading $ErrorActionPreference boilerplate", () => {
    const heading = formatToolCallHeading({
      id: "tc-2",
      name: "bash",
      argsSummary: "",
      argsJson: JSON.stringify({
        command: "$ErrorActionPreference='SilentlyContinue' Get-CimInstance Win32_ComputerSystem",
        toolSummary: "Inspect system services",
      }),
      status: "done",
    });
    expect(heading.verb).toBe("Bash");
    expect(heading.summary).toBe("Inspect system services");
    expect(heading.target).toBe("Get-CimInstance Win32_ComputerSystem");
  });
});
