import { describe, expect, it } from "vitest";
import {
  BASE_PROMPT_TOKEN_LIMIT,
  BASE_SYSTEM_PROMPT,
  buildStablePromptPrefix,
  measureBasePromptBudget,
} from "../src/prompt.js";
import { CORE_TOOL_NAMES, CORE_TOOL_SCHEMAS } from "../src/tools/index.js";

describe("prompt budget and prefix-stability invariant", () => {
  it("locks strictly 4 core primitives (read, write, edit, bash)", () => {
    expect(CORE_TOOL_NAMES).toEqual(["read", "write", "edit", "bash"]);
    expect(CORE_TOOL_SCHEMAS.map((s) => s.name)).toEqual(["read", "write", "edit", "bash"]);
  });

  it("keeps base system prompt + all 4 core tool schemas strictly under 1,000 tokens", () => {
    const report = measureBasePromptBudget();

    expect(report.toolCount).toBe(4);
    expect(report.limitTokens).toBe(BASE_PROMPT_TOKEN_LIMIT);
    expect(report.withinBudget).toBe(true);
    expect(report.totalTokens).toBeGreaterThan(50);
    expect(report.totalTokens).toBeLessThan(1000);
    // Verify with an even stricter 3.2 chars/token check to guarantee headroom
    const rawLen = BASE_SYSTEM_PROMPT.length + JSON.stringify(CORE_TOOL_SCHEMAS).length;
    expect(Math.ceil(rawLen / 3.2)).toBeLessThan(1000);
  });

  it("produces byte-identical prefix bytes and SHA-256 hash across consecutive turns", async () => {
    const snapshots = [];
    for (let turn = 0; turn < 5; turn += 1) {
      if (turn === 2) {
        await new Promise((r) => setTimeout(r, 15));
      }
      snapshots.push(
        buildStablePromptPrefix({
          cwd: "/workspace/zenshi",
          platform: "win32",
          staticInstructions: "Follow repository coding conventions.",
        }),
      );
    }

    const first = snapshots[0]!;
    expect(first.cacheControl).toEqual({ type: "ephemeral" });
    for (const snap of snapshots.slice(1)) {
      expect(snap.prefixHash).toBe(first.prefixHash);
      expect(Buffer.compare(snap.canonicalBytes, first.canonicalBytes)).toBe(0);
      expect(snap.systemPrompt).toBe(first.systemPrompt);
    }
  });
});
