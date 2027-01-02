import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Composer, clearThreadDraftText, createThreadDraftMap, getThreadDraft, updateThreadDraft,
  type ComposerLiveDraftSnapshot, type ComposerProps, type ThreadDraftMap,
} from "../src/renderer/components/composer/Composer.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { SessionSummary } from "../src/shared/contracts.js";

const noop = () => {};
const sessions: SessionSummary[] = ["a", "b"].map((id) => ({
  id, title: id, projectId: "p", cwd: "", status: "idle", model: "model", groupId: "group",
  reasoningEffort: "medium", updatedAt: 1, unreadCount: 0, messageCount: id === "a" ? 1 : 0,
  leafId: null, branchCount: 1, contextUsedTokens: 0, contextWindowTokens: 0, cacheHitRatePct: 0,
  estimatedCostUsd: 0,
}));

type Input = {
  value: string;
  onChange(event: { target: { value: string } }): void;
  onBlur(event: { currentTarget: { selectionStart: number; selectionEnd: number } }): void;
  onPaste(event: { clipboardData: { getData: () => string }; preventDefault: () => void }): void;
  onKeyDown(event: { key: string; preventDefault: () => void }): void;
};

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(initial: ThreadDraftMap = createThreadDraftMap()) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const ownerDocument = new EventTarget();
  vi.stubGlobal("window", { document: ownerDocument, HTMLIFrameElement: class {} });
  // Run React's real state and effect lifecycles, but stop before rendering any host nodes.
  root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: "DIV", ownerDocument }) as unknown as HTMLElement);
  let input: Input;
  let drafts = initial;
  let live: ComposerLiveDraftSnapshot | undefined;
  const submitted = vi.fn();
  const commits = vi.fn();
  const snapshot = (next: ComposerLiveDraftSnapshot) => { live = next; };

  function Probe(props: ComposerProps) {
    function visit(nodes: React.ReactNode) {
      React.Children.forEach(nodes, (node) => {
        if (!React.isValidElement<{ children?: React.ReactNode; "data-testid"?: string } & Input>(node)) return;
        if (node.props["data-testid"] === "agent-input-box") input = node.props;
        else visit(node.props.children);
      });
    }
    visit(Composer(props));
    return null;
  }

  function Host({ id }: { id: string | null }) {
    const [store, setStore] = useState(initial);
    drafts = store;
    const current = getThreadDraft(store, id);
    const change = useCallback((text: string, version?: number) => {
      if (!id) return;
      commits(id, text, version);
      setStore((prev) => updateThreadDraft(prev, id, text, undefined, version));
    }, [id]);
    if (!id) return null;
    return <Probe session={sessions.find((session) => session.id === id)!} sessions={sessions} terminals={[]}
      conversationWidth="full" draftText={current.text} draftVersion={current.version} attachments={current.attachments}
      onDraftChange={change} onDraftSnapshotChange={snapshot}
      onAttachmentsChange={(files) => setStore((prev) => updateThreadDraft(prev, id, getThreadDraft(prev, id).text, files))}
      onSubmit={(text, files) => {
        submitted(id, text, files);
        setStore((prev) => clearThreadDraftText(prev, id, live?.version));
      }}
      slashCommands={[]} contextCandidates={[]} routingGroups={[]} activeGroupId="group" reasoningEffort="medium"
      isStreaming={false} midTurnMode="steer" onQueryMentions={noop} onMidTurnModeChange={noop} onAbort={noop}
      onChangeGroup={noop} onChangeReasoningEffort={noop} onOpenRoutingSettings={noop} />;
  }

  const open = (id: string | null) => act(() => {
    root!.render(<I18nProvider mode="en-US"><Host id={id} /></I18nProvider>);
  });
  open("a");
  return {
    open, commits, submitted,
    draft: (id: string) => getThreadDraft(drafts, id),
    text: () => input.value,
    type: (value: string) => act(() => input.onChange({ target: { value } })),
    attach: (text: string) => act(() => input.onPaste({ clipboardData: { getData: () => text }, preventDefault: noop })),
    blur: () => act(() => input.onBlur({ currentTarget: { selectionStart: 0, selectionEnd: 0 } })),
    submit: () => act(() => input.onKeyDown({ key: "Enter", preventDefault: noop })),
    advance: (ms: number) => act(() => { vi.advanceTimersByTime(ms); }),
  };
}

describe("#213 unsent drafts on conversation changes", () => {
  it("keeps the last characters and pasted attachment when Ctrl+N switches sessions without blur", () => {
    const editor = mount();
    editor.type("prior");
    editor.advance(180);
    const paste = "line\n".repeat(25);
    editor.attach(paste);
    editor.type("prior + final");
    editor.type("prior + final paragraph");
    expect(editor.draft("a").text).toBe("prior");
    expect(editor.commits).toHaveBeenCalledTimes(1);
    editor.open("b");
    expect(editor.text()).toBe("");
    expect(editor.draft("b").attachments).toEqual([]);
    editor.open("a");
    expect(editor.text()).toBe("prior + final paragraph");
    expect(editor.draft("a")).toMatchObject({ version: 4, attachments: [{ textContent: paste }] });
    editor.advance(500);
    expect(editor.commits).toHaveBeenCalledTimes(2);
  });

  it("saves each session's own edit, including deleting all the text, across rapid switches", () => {
    const editor = mount(updateThreadDraft(createThreadDraftMap(), "b", "existing"));
    editor.type("first");
    editor.advance(179);
    expect(editor.commits).not.toHaveBeenCalled();
    editor.open("b");
    expect(editor.text()).toBe("existing");
    editor.type("");
    editor.open("a");
    expect(editor.text()).toBe("first");
    editor.type("second");
    editor.open("b");
    editor.advance(500);
    expect(editor.text()).toBe("");
    expect(editor.draft("a").text).toBe("second");
    expect(editor.commits.mock.calls).toEqual([["a", "first", 1], ["b", "", 2], ["a", "second", 2]]);
  });

  it("merges a pending edit with an attachment added before the composer unmounts", () => {
    const editor = mount();
    const paste = "notes\n".repeat(25);
    editor.type("edited before pasting");
    editor.attach(paste);
    expect(editor.commits).not.toHaveBeenCalled();
    editor.open(null);
    editor.open("a");
    editor.advance(500);
    expect(editor.text()).toBe("edited before pasting");
    expect(editor.draft("a").attachments).toMatchObject([{ textContent: paste }]);
    expect(editor.commits).toHaveBeenCalledTimes(1);
  });

  it("does not resurrect a submitted draft or write twice after a blur", () => {
    const editor = mount();
    editor.type("send now");
    editor.attach("attachment\n".repeat(25));
    editor.submit();
    expect(editor.submitted).toHaveBeenCalledWith("a", "send now", [expect.objectContaining({ chipKind: "paste" })]);
    editor.open("b");
    editor.type("keep this");
    editor.blur();
    editor.open("a");
    editor.advance(500);
    expect(editor.text()).toBe("");
    expect(editor.draft("a").attachments).toEqual([]);
    expect(editor.commits.mock.calls).toEqual([["b", "keep this", 1]]);
  });
});
