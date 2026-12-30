import { describe, expect, it } from "vitest";
import { collectStreamResponse, userMessage, type StreamEvent } from "../src/ir.js";
import { restoreStreamEvents, SecretMasker } from "../src/privacy/secret-masker.js";

describe("SecretMasker outbound masking & stream-safe restoration", () => {
  it("masks built-in secret families + custom regexes deterministically within a session", () => {
    const masker = new SecretMasker({
      customPatterns: [/\bCUSTOM_SECRET_[A-Z0-9]{10}\b/g],
    });

    const openAiKey = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456";
    const ghToken = "ghp_1234567890abcdefghijklmnopqrstuvwx";
    const googleKey = "AIzaSyD-ExampleKeyValue1234567890abcdef";
    const bearer = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig";
    const custom = "CUSTOM_SECRET_9876543210";

    const input = [
      `OPENAI=${openAiKey}`,
      `AGAIN=${openAiKey}`,
      `GH=${ghToken}`,
      `GOOGLE=${googleKey}`,
      `Authorization: Bearer ${bearer}`,
      `CUSTOM=${custom}`,
    ].join("\n");

    const { maskedText, replacements } = masker.maskWithStats(input);

    expect(replacements).toBe(6);
    expect(maskedText).not.toContain(openAiKey);
    expect(maskedText).not.toContain(ghToken);
    expect(maskedText).not.toContain(googleKey);
    expect(maskedText).not.toContain(bearer);
    expect(maskedText).not.toContain(custom);

    // Deterministic reuse of __ZENSHI_SECRET_1__ for duplicate secret.
    expect(maskedText).toContain("OPENAI=__ZENSHI_SECRET_1__");
    expect(maskedText).toContain("AGAIN=__ZENSHI_SECRET_1__");
    expect(maskedText).toContain("Authorization: Bearer __ZENSHI_SECRET_");

    // Idempotent when masking already-masked text.
    expect(masker.mask(maskedText)).toBe(maskedText);

    // Exact full-string restoration.
    expect(masker.restore(maskedText)).toBe(input);
  });

  it("restores placeholders split arbitrarily across 3 chunks and 1-char chunks without corruption", () => {
    const masker = new SecretMasker();
    const secretA = "sk-live-AlphaSecretTokenValue1234567890";
    const secretB = "ghp_BetaSecretTokenValue0987654321abcd";

    const maskedA = masker.mask(secretA);
    const maskedB = masker.mask(secretB);
    expect(maskedA).toBe("__ZENSHI_SECRET_1__");
    expect(maskedB).toBe("__ZENSHI_SECRET_2__");

    // 1. Placeholder split across 3 chunks.
    const restorer3 = masker.createStreamRestorer();
    const out3 = [
      restorer3.push("Export key __ZEN"),
      restorer3.push("SHI_SEC"),
      restorer3.push("RET_1__ done!"),
      restorer3.flush(),
    ].join("");
    expect(out3).toBe(`Export key ${secretA} done!`);

    // 2. Character-by-character stress test with adjacent placeholders, extra underscores,
    //    false-alarm prefixes, unknown placeholder, and trailing partial prefix.
    const complexMasked =
      `prefix ___ZENSHI_SECRET_1__ middle __ZEN_OTHER and __ZENSHI_SECRET_FOO ` +
      `pair ${maskedA}${maskedB} unknown __ZENSHI_SECRET_99__ tail __ZEN`;

    const restorerChar = masker.createStreamRestorer();
    let outChar = "";
    for (const ch of complexMasked) {
      outChar += restorerChar.push(ch);
    }
    outChar += restorerChar.flush();

    expect(outChar).toBe(
      `prefix _${secretA} middle __ZEN_OTHER and __ZENSHI_SECRET_FOO ` +
        `pair ${secretA}${secretB} unknown __ZENSHI_SECRET_99__ tail __ZEN`,
    );
  });

  it("masks GenerationRequest non-destructively and restores across StreamEvent text, thinking, and tool calls", async () => {
    const masker = new SecretMasker();
    const secret = "sk-proj-StreamToolSecretKey9876543210xyz";

    const originalReq = {
      model: "group/coding",
      system: `Never expose ${secret}`,
      messages: [userMessage(`Write ${secret} into .env`)],
    };

    const maskedReq = masker.maskRequest(originalReq);
    expect(originalReq.system).toContain(secret); // Original untouched.
    expect(maskedReq.system).toBe("Never expose __ZENSHI_SECRET_1__");

    async function* mockSplitStream(): AsyncIterable<StreamEvent> {
      yield { type: "thinking_delta", thinking: "Using __ZEN" };
      yield { type: "thinking_delta", thinking: "SHI_SECRET_1__ safely." };
      yield { type: "text_delta", text: "Saved __ZENS" };
      yield { type: "text_delta", text: "HI_SEC" };
      yield { type: "text_delta", text: "RET_1__." };
      yield { type: "tool_call_start", id: "tc_1", name: "write", index: 0 };
      yield { type: "tool_call_delta", id: "tc_1", argumentsDelta: '{"value":"__ZEN', index: 0 };
      yield { type: "tool_call_delta", id: "tc_1", argumentsDelta: 'SHI_SECRET_1__"}', index: 0 };
      yield {
        type: "tool_call_end",
        id: "tc_1",
        name: "write",
        argumentsJson: '{"value":"__ZENSHI_SECRET_1__"}',
        arguments: { value: "__ZENSHI_SECRET_1__" },
        index: 0,
      };
      yield { type: "done", stopReason: "tool_use" };
    }

    const collected = await collectStreamResponse(
      restoreStreamEvents(mockSplitStream(), masker),
    );

    expect(collected.thinking).toBe(`Using ${secret} safely.`);
    expect(collected.text).toBe(`Saved ${secret}.`);
    expect(collected.toolCalls[0]?.arguments).toEqual({ value: secret });
  });

  it("redacts multi-line PEM private keys while skipping low-entropy Bearer placeholders", () => {
    const masker = new SecretMasker();
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEpAIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhgw...",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const text = `Key:\n${pem}\nHeader: Bearer aaaaaaaaaaaaaaaaaaaaaaaaaa`;
    const masked = masker.mask(text);

    expect(masked).toContain("__ZENSHI_SECRET_1__");
    expect(masked).not.toContain("BEGIN RSA PRIVATE KEY");
    // Low-entropy dummy string should NOT be falsely redacted.
    expect(masked).toContain("Bearer aaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(masker.restore(masked)).toBe(text);
  });

  it("preserves valid JSON when masking and restoring multi-line PEM keys & quoted secrets inside tool_call arguments", async () => {
    const pem = [
      "-----BEGIN PRIVATE KEY-----",
      'LINE_WITH_"QUOTES"_AND_\\SLASH',
      "-----END PRIVATE KEY-----",
    ].join("\n");

    const masker = new SecretMasker();

    // Mask outbound request containing the PEM key in BOTH a user text message and a tool_call.
    const maskedReq = masker.maskRequest({
      model: "group/coding",
      messages: [
        userMessage(`Here is the key:\n${pem}`),
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "tc_pem",
              name: "write",
              argumentsJson: JSON.stringify({ path: "key.pem", content: pem }),
              arguments: { path: "key.pem", content: pem },
            },
          ],
        },
      ],
    });

    const assistantPart = maskedReq.messages[1]?.content[0];
    expect(assistantPart?.type).toBe("tool_call");
    if (assistantPart?.type === "tool_call") {
      // Uses the EXACT same deterministic placeholder as the plain-text user message.
      expect(assistantPart.arguments).toEqual({
        path: "key.pem",
        content: "__ZENSHI_SECRET_1__",
      });
      expect(JSON.parse(assistantPart.argumentsJson)).toEqual({
        path: "key.pem",
        content: "__ZENSHI_SECRET_1__",
      });
    }

    // Stream back a tool call whose placeholder is split across chunks, restoring the multi-line PEM.
    async function* mockPemToolStream(): AsyncIterable<StreamEvent> {
      yield { type: "tool_call_start", id: "tc_pem_2", name: "write", index: 0 };
      yield {
        type: "tool_call_delta",
        id: "tc_pem_2",
        argumentsDelta: '{"path":"key.pem","content":"__ZEN',
        index: 0,
      };
      yield {
        type: "tool_call_delta",
        id: "tc_pem_2",
        argumentsDelta: 'SHI_SECRET_1__"}',
        index: 0,
      };
      yield {
        type: "tool_call_end",
        id: "tc_pem_2",
        name: "write",
        argumentsJson: '{"path":"key.pem","content":"__ZENSHI_SECRET_1__"}',
        arguments: { path: "key.pem", content: "__ZENSHI_SECRET_1__" },
        index: 0,
      };
      yield { type: "done", stopReason: "tool_use" };
    }

    const deltas: string[] = [];
    let endEvent: Extract<StreamEvent, { type: "tool_call_end" }> | undefined;
    for await (const ev of restoreStreamEvents(mockPemToolStream(), masker)) {
      if (ev.type === "tool_call_delta") {
        deltas.push(ev.argumentsDelta);
      } else if (ev.type === "tool_call_end") {
        endEvent = ev;
      }
    }

    // Streamed JSON deltas concatenate to valid JSON with escaped newlines/quotes/backslashes!
    expect(JSON.parse(deltas.join(""))).toEqual({ path: "key.pem", content: pem });

    // Final tool_call_end has exact restored multi-line PEM and ZERO parseError!
    expect(endEvent).toBeDefined();
    expect(endEvent?.parseError).toBeUndefined();
    expect(endEvent?.arguments).toEqual({ path: "key.pem", content: pem });
    expect(JSON.parse(endEvent!.argumentsJson)).toEqual({ path: "key.pem", content: pem });
  });
});
