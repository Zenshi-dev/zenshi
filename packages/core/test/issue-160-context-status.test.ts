import { expect, it } from "vitest";
import { inferModelCapabilities, lookupCatalogContextWindow } from "@zenshi/ai";
import { contextStatusTool, measureBasePromptBudget } from "../src/index.js";

async function snapshot(totalTokens: number, windowTokens: number | undefined) {
  const result = await contextStatusTool.execute({}, { cwd: ".", contextStatus: { totalTokens, windowTokens } });
  expect(result.isError).toBe(false);
  return JSON.parse(result.content);
}

it("#160 exposes a zero-argument estimate before output reserve without expanding the four core schemas", async () => {
  expect(contextStatusTool.isReadOnly).toBe(true);
  expect(contextStatusTool.schema.parameters).toEqual({ type: "object", properties: {}, additionalProperties: false });
  expect(measureBasePromptBudget()).toMatchObject({ toolCount: 4, withinBudget: true });
  expect(await snapshot(96_000, 128_000)).toEqual({
    estimated: true, totalTokens: 96_000, windowTokens: 128_000, remainingTokens: 32_000, percentUsed: 75,
  });
  expect(await snapshot(130_000, 128_000)).toMatchObject({ totalTokens: 130_000, remainingTokens: 0 });
});

it("#160 distinguishes unknown limits from valid catalog entries and keeps policy fallback unchanged", async () => {
  expect(lookupCatalogContextWindow("mock-local")).toBeUndefined();
  expect(lookupCatalogContextWindow("mock-1m")).toBe(1_000_000);
  expect(inferModelCapabilities("mock-local").contextWindow).toBe(200_000);
  for (const limit of [undefined, 0, -1, NaN, Infinity]) {
    expect(await snapshot(123, limit)).toEqual({
      estimated: true, totalTokens: 123, windowTokens: null, remainingTokens: null, percentUsed: null,
    });
  }
});
