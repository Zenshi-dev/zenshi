import { describe, expect, it } from "vitest";
import { resolveSubmissionAction } from "../src/renderer/components/composer/Composer.js";

describe("Shift-click follow-up override", () => {
  const base = { isStreaming: true, text: "Summarize this in the next turn.", attachmentsCount: 0 } as const;

  it("sends a queued follow-up when Send Immediately is selected", () => {
    expect(resolveSubmissionAction({ ...base, midTurnMode: "steer", shiftKey: true })).toBe("followUp");
  });

  it("sends immediately when Queue is selected", () => {
    expect(resolveSubmissionAction({ ...base, midTurnMode: "followUp", shiftKey: true })).toBe("steer");
  });

  it("keeps the saved preference for a normal click", () => {
    expect(resolveSubmissionAction({ ...base, midTurnMode: "steer" })).toBe("steer");
    expect(resolveSubmissionAction({ ...base, midTurnMode: "followUp" })).toBe("followUp");
  });
});
