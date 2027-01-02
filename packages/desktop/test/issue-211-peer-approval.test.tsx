import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PendingApprovalBanner } from "../src/renderer/components/chat/ChatCanvas.js";
import { approvalLocation } from "../src/renderer/lib/peer-messages.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { PendingToolApprovalItem } from "../src/shared/contracts.js";

const approval: PendingToolApprovalItem = {
  requestId: "operation-1", sessionId: "recipient", toolCallId: "op", toolName: "edit", argsSummary: "edit notes",
  cwd: "project", argsJson: JSON.stringify({ path: "a.md" }), reason: "review", createdAt: 1, oneTimeOnly: true,
  peerTask: { messageId: "bound-task", senderId: "sender", recipientTitle: "Documentation" },
};

describe("one review for a confirmed task (#211)", () => {
  it("routes to a single visible pane and never to an unrelated conversation", () => {
    expect(approvalLocation(approval, "sender")).toBe("main");
    expect(approvalLocation(approval, "sender", "recipient")).toBe("main");
    expect(approvalLocation(approval, "recipient", "sender")).toBe("main");
    expect(approvalLocation(approval, "unrelated", "recipient")).toBe("split");
    expect(approvalLocation(approval, "sender", "recipient", "sender")).toBe("inbox");
    expect(approvalLocation(approval, "unrelated", "third", "fourth")).toBeUndefined();
    expect(approvalLocation(approval, null)).toBeUndefined();
    expect(approvalLocation({ ...approval, peerTask: undefined }, "sender")).toBeUndefined();
  });
  it.each(["zh-CN", "en-US"] as const)("identifies the actual recipient and offers only one-time decisions in %s", (lang) => {
    const html = renderToStaticMarkup(<I18nProvider mode={lang}><PendingApprovalBanner item={approval} onRespond={vi.fn()} /></I18nProvider>);
    expect(html).toContain("Documentation");
    expect(html).toContain("a.md");
    expect(html).toContain(lang === "zh-CN" ? "允许一次" : "Allow once");
    expect(html.match(/<button/g)).toHaveLength(2);
  });
});
