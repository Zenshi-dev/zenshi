import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Composer, resolveSubmissionAction, type ComposerProps, type MidTurnMode } from "../src/renderer/components/composer/Composer.js";
import { sendSessionTurn } from "../src/renderer/lib/chat-submission.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

const noop = () => {};
const attachments = [{ id: "note", kind: "file" as const, name: "note.txt", textContent: "notes" }];

type Controls = {
  children?: React.ReactNode;
  title?: string;
  "data-testid"?: string;
  onClick?: (event: { shiftKey: boolean }) => void;
  onKeyDown?: (event: { key: string; shiftKey: boolean; ctrlKey: boolean; preventDefault: () => void }) => void;
};

// Capture the actual button and textarea handlers during a DOM-free render.
function composer(midTurnMode: MidTurnMode, locale: "zh-CN" | "en-US", extra: Partial<ComposerProps> = {}) {
  const invoke = vi.fn().mockResolvedValue({ ok: true, queuedTurns: [] });
  const changeMode = vi.fn();
  const submit = vi.fn<ComposerProps["onSubmit"]>((text, files, override) => {
    const action = resolveSubmissionAction({
      isStreaming: extra.isStreaming ?? true, midTurnMode: override ?? midTurnMode, text, attachmentsCount: files.length,
    });
    if (action === "noop") return;
    void sendSessionTurn({ client: { invoke }, action, sessionId: "thread", text, attachments: files, setActiveSession: noop });
  });
  let send: Controls | undefined;
  let input: Controls | undefined;
  function visit(nodes: React.ReactNode) {
    React.Children.forEach(nodes, (node) => {
      if (!React.isValidElement<Controls>(node)) return;
      const props = node.props;
      const id = props["data-testid"];
      if (id === "composer-mid-turn-send-button" || id === "composer-send-button") send = props;
      if (props["data-testid"] === "agent-input-box") input = props;
      visit(props.children);
    });
  }
  function Probe() {
    const view = Composer({
      session: null, sessions: [], terminals: [], conversationWidth: "full", draftText: "  next  ", attachments,
      slashCommands: [], contextCandidates: [], routingGroups: [], activeGroupId: "group", reasoningEffort: "medium",
      isStreaming: true, midTurnMode, onDraftChange: noop, onAttachmentsChange: noop, onQueryMentions: noop,
      onSubmit: submit, onMidTurnModeChange: changeMode, onAbort: noop, onChangeGroup: noop,
      onChangeReasoningEffort: noop, onOpenRoutingSettings: noop, ...extra,
    });
    visit(view);
    return view;
  }
  renderToStaticMarkup(<I18nProvider mode={locale}><Probe /></I18nProvider>);
  return { send, input, invoke, changeMode, submit };
}

describe("#178 one-message Shift-click delivery", () => {
  it.each([
    ["steer", "followUp", "queue this message", "加入队列"],
    ["followUp", "steer", "send this message now", "立即发送"],
  ] as const)("flips %s on Shift-click only and describes the action in both locales", (mode, alternate, en, zh) => {
    const { send, invoke, changeMode } = composer(mode, "en-US");
    expect(send?.title).toBe(`Shift-click to ${en}`);
    expect(composer(mode, "zh-CN").send?.title).toContain(zh);
    send!.onClick!({ shiftKey: true });
    send!.onClick!({ shiftKey: false });
    const payload = { sessionId: "thread", instruction: "next", attachments };
    expect(invoke.mock.calls).toEqual([[`session.${alternate}`, payload], [`session.${mode}`, payload]]);
    expect(changeMode).not.toHaveBeenCalled();
  });

  it("keeps Enter, Shift+Enter and the configured modifier shortcut unchanged", () => {
    const { input, invoke } = composer("followUp", "en-US");
    const key = { key: "Enter", shiftKey: true, ctrlKey: false, preventDefault: vi.fn() };
    input!.onKeyDown!(key);
    expect(invoke).not.toHaveBeenCalled();
    expect(key.preventDefault).not.toHaveBeenCalled();
    input!.onKeyDown!({ ...key, shiftKey: false });
    expect(invoke.mock.calls[0]?.[0]).toBe("session.followUp");
    const modified = composer("steer", "en-US", { sendKey: "ctrl-enter" });
    modified.input!.onKeyDown!({ ...key, ctrlKey: true });
    expect(modified.invoke.mock.calls[0]?.[0]).toBe("session.steer");
  });

  it("preserves attachment-only sends, idle prompts and held turns", () => {
    const files = composer("followUp", "en-US", { draftText: "" });
    files.send!.onClick!({ shiftKey: true });
    expect(files.invoke).toHaveBeenCalledWith("session.steer", { sessionId: "thread", instruction: "", attachments });
    const idle = composer("steer", "en-US", { isStreaming: false });
    idle.send!.onClick!({ shiftKey: true });
    expect(idle.invoke).toHaveBeenCalledWith("session.prompt", { sessionId: "thread", prompt: "next", attachments });
    expect(idle.submit).toHaveBeenCalledWith("next", attachments);
    expect(composer("steer", "en-US", { peerTurnActive: true }).send).toBeUndefined();
    expect(composer("steer", "en-US", { draftText: " ", attachments: [] }).send).toBeUndefined();
  });
});
