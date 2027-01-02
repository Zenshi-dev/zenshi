import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PeerDialog from "../src/renderer/components/chat/PeerDialog.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { PeerMailbox } from "../src/renderer/lib/peer-messages.js";

function render(projectId: string, zh = false) {
  const mailbox: PeerMailbox = {
    snapshot: {
      sessionId: "a", contacts: [], blocked: [], trusted: [], policy: "ask", paused: false, pendingBySession: { a: 1 },
      messages: [{ id: "draft", kind: "task", from: "a", to: "b", fromTitle: "Source", toTitle: "Target", text: "<img> private",
        createdAt: 1, updatedAt: 1, status: "held", awaitingSender: true }],
    },
    contacts: new Map([["b", { id: "b", online: true, label: "Target", projectId, projectLabel: "Docs", sameProject: false, crossProject: true }]]),
    open: vi.fn(), run: vi.fn(),
  };
  return renderToStaticMarkup(<I18nProvider mode={zh ? "zh-CN" : "en-US"}>
    <PeerDialog ownerLabel="Source" mailbox={mailbox} target={{ sessionId: "a" }} onClose={vi.fn()} onRetry={vi.fn()} onJumpSession={vi.fn()} />
  </I18nProvider>);
}

describe("#158 sender confirmation", () => {
  it("shows scoped sender choices with an escaped preview in both languages", () => {
    const en = render("docs");
    for (const label of ["Allow once", "Always allow this conversation", "Always allow project", "Docs", "Deny", "&lt;img&gt;"]) expect(en).toContain(label);
    expect(en).not.toContain("Accept task");
    const zh = render("docs", true);
    for (const label of ["仅允许本次", "始终允许此会话", "始终允许项目", "拒绝"]) expect(zh).toContain(label);
  });
  it("does not offer persistent project trust for an unscoped target", () => {
    expect(render("")).not.toContain("Always allow project");
  });
});
