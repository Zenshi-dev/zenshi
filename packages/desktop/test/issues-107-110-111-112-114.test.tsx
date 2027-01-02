import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyComposerDraftDirective,
  bumpSessionDraftVersion,
  clearPluginDraftUndoForSession,
  Composer,
  DEFAULT_SLASH_COMMANDS,
  getSessionDraftVersion,
  IME_COMPOSITION_END_GUARD_MS,
  isComposerActionHiddenInMenu,
  isImeCompositionEnterGuardActive,
  normalizeDraftSelection,
  popPluginDraftUndoIfSafe,
  pushPluginDraftUndo,
  readHideMenuWhenPinnedOverrides,
  resolveAssociatedSettingsAction,
  resolvePluginSlotActionId,
  syncSessionExternalDraftVersion,
  writeHideMenuWhenPinnedOverrides,
  type PluginDraftUndoEntry,
} from "../src/renderer/components/composer/Composer.js";
import { normalizePluginDockDraftSnapshot } from "../src/renderer/components/sidebar/PluginSettingsPanel.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const COMPOSER_SRC = readFileSync(
  resolve(REPO_ROOT, "packages/desktop/src/renderer/components/composer/Composer.tsx"),
  "utf8",
);
const APP_SRC = readFileSync(
  resolve(REPO_ROOT, "packages/desktop/src/renderer/App.tsx"),
  "utf8",
);
const PLUGIN_SDK_SRC = readFileSync(
  resolve(REPO_ROOT, "packages/plugin-sdk/src/context.ts"),
  "utf8",
);

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");

function installMockLocalStorage(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { localStorage },
  });
  return { store, localStorage };
}

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

describe("Issue #107: IME composition and popup Enter guard", () => {
  it("blocks Enter during active IME composition, keyCode 229, ref flag, and post-compositionEnd window", () => {
    const base = 10_000;
    expect(
      isImeCompositionEnterGuardActive({
        isComposingEvent: true,
        isComposingRefValue: false,
        lastCompositionEndAt: 0,
        now: base,
      }),
    ).toBe(true);

    expect(
      isImeCompositionEnterGuardActive({
        isComposingEvent: false,
        keyCode: 229,
        isComposingRefValue: false,
        lastCompositionEndAt: 0,
        now: base,
      }),
    ).toBe(true);

    expect(
      isImeCompositionEnterGuardActive({
        isComposingEvent: false,
        isComposingRefValue: true,
        lastCompositionEndAt: 0,
        now: base,
      }),
    ).toBe(true);

    // Windows Electron can emit Enter with isComposing=false right after compositionend
    expect(
      isImeCompositionEnterGuardActive({
        isComposingEvent: false,
        isComposingRefValue: false,
        lastCompositionEndAt: base,
        now: base + IME_COMPOSITION_END_GUARD_MS - 1,
      }),
    ).toBe(true);

    // Outside guard window: Enter is allowed
    expect(
      isImeCompositionEnterGuardActive({
        isComposingEvent: false,
        isComposingRefValue: false,
        lastCompositionEndAt: base,
        now: base + IME_COMPOSITION_END_GUARD_MS,
      }),
    ).toBe(false);
  });

  it("wires onCompositionStart/onCompositionEnd and checks IME guard before popup/send handling", () => {
    expect(COMPOSER_SRC).toContain("onCompositionStart={() => {");
    expect(COMPOSER_SRC).toContain("onCompositionEnd={(e) => {");
    expect(COMPOSER_SRC).toContain("isImeCompositionEnterGuardActive(");
    const guardIdx = COMPOSER_SRC.indexOf("isImeCompositionEnterGuardActive(");
    const popupIdx = COMPOSER_SRC.indexOf("if (activePopoverKind && popoverCount > 0)", guardIdx);
    const submitIdx = COMPOSER_SRC.indexOf('if (event.key === "Enter" && !event.shiftKey)', popupIdx);
    expect(guardIdx).toBeGreaterThan(-1);
    expect(popupIdx).toBeGreaterThan(guardIdx);
    expect(submitIdx).toBeGreaterThan(popupIdx);
  });
});

describe("Issue #110: clear plugin draft undo record on submit and guard manual edits", () => {
  it("clears only the submitted session undo stack while preserving other sessions", () => {
    const stacks: Record<string, PluginDraftUndoEntry[]> = {};
    pushPluginDraftUndo(stacks, "s1", {
      previousText: "draft A",
      appliedText: "draft A polished",
      version: 2,
    });
    pushPluginDraftUndo(stacks, "s2", {
      previousText: "draft B",
      appliedText: "draft B polished",
      version: 1,
    });

    clearPluginDraftUndoForSession(stacks, "s1");

    expect(popPluginDraftUndoIfSafe(stacks, "s1", "draft A polished")).toEqual({
      applied: false,
      reason: "empty",
      remaining: 0,
    });
    expect(popPluginDraftUndoIfSafe(stacks, "s2", "draft B polished")).toEqual({
      applied: true,
      restoredText: "draft B",
      remaining: 0,
    });
  });

  it("refuses to undo when user manually edited the draft after plugin edit", () => {
    const stacks: Record<string, PluginDraftUndoEntry[]> = {};
    pushPluginDraftUndo(stacks, "s1", {
      previousText: "hello",
      appliedText: "hello world",
      version: 3,
    });

    const rejected = popPluginDraftUndoIfSafe(stacks, "s1", "hello world!");
    expect(rejected).toEqual({
      applied: false,
      reason: "draft_modified",
      remaining: 1,
    });

    // Entry remains safe and succeeds only when draft matches appliedText
    const ok = popPluginDraftUndoIfSafe(stacks, "s1", "hello world");
    expect(ok).toEqual({
      applied: true,
      restoredText: "hello",
      remaining: 0,
    });
  });
});

describe("Issue #111: unified draft version counter rejects late async plugin edits", () => {
  it("increments per-session version monotonically and rejects late async directive after send", () => {
    const versions: Record<string, number> = {};
    expect(getSessionDraftVersion(versions, "s1")).toBe(0);

    // User types -> v1
    const vType = bumpSessionDraftVersion(versions, "s1");
    expect(vType).toBe(1);

    // Plugin action starts at v1
    const expectedVersion = getSessionDraftVersion(versions, "s1");
    expect(expectedVersion).toBe(1);

    // User sends/queues/steers before plugin resolves -> draft cleared & v2
    const vAfterSend = bumpSessionDraftVersion(versions, "s1");
    expect(vAfterSend).toBe(2);

    // External sync with stale v1 cannot regress version back below v2
    expect(syncSessionExternalDraftVersion(versions, "s1", 1)).toBe(2);

    // Late async plugin result with expectedVersion=1 is rejected against empty v2 composer
    const outcome = applyComposerDraftDirective(
      {
        text: "",
        selectionStart: 0,
        selectionEnd: 0,
        selectedText: "",
        sessionId: "s1",
        version: getSessionDraftVersion(versions, "s1"),
      },
      {
        action: "replaceAll",
        text: "stale polished draft",
        expectedSessionId: "s1",
        expectedVersion,
      },
    );
    expect(outcome.applied).toBe(false);
    expect(outcome.reason).toBe("stale_version");
    expect(outcome.nextText).toBe("");
  });

  it("uses applyPluginComposerDirectiveRef so async actions always validate against latest session/version", () => {
    expect(COMPOSER_SRC).toContain("applyPluginComposerDirectiveRef.current(directive, start, end)");
  });
});

describe("Issue #112: shared draft snapshot, selection replacement, and version validation", () => {
  it("replaces exact selected substring AA BB CC -> AA X CC", () => {
    const text = "AA BB CC";
    const snapshot = {
      text,
      selectionStart: 3,
      selectionEnd: 5,
      selectedText: text.slice(3, 5),
      sessionId: "s1",
      version: 4,
    };
    expect(snapshot.selectedText).toBe("BB");

    const res = applyComposerDraftDirective(snapshot, {
      action: "replaceSelection",
      text: "X",
      expectedSessionId: "s1",
      expectedVersion: 4,
    });
    expect(res).toEqual({
      applied: true,
      nextText: "AA X CC",
      nextSelectionStart: 4,
      nextSelectionEnd: 4,
    });
  });

  it("never falls back to replaceAll when selection is empty or invalid", () => {
    const collapsed = applyComposerDraftDirective(
      {
        text: "AA BB CC",
        selectionStart: 3,
        selectionEnd: 3,
        selectedText: "",
        sessionId: "s1",
        version: 4,
      },
      {
        action: "replaceSelection",
        text: "X",
        expectedSessionId: "s1",
        expectedVersion: 4,
      },
    );
    expect(collapsed.applied).toBe(false);
    expect(collapsed.reason).toBe("no_selection");
    expect(collapsed.nextText).toBe("AA BB CC");

    const outOfBounds = normalizeDraftSelection(8, 999, 1000);
    expect(outOfBounds).toEqual({ selectionStart: 8, selectionEnd: 8 });
  });

  it("rejects mismatched session or stale version without mutating draft", () => {
    const mismatchSession = applyComposerDraftDirective(
      {
        text: "keep me",
        selectionStart: 0,
        selectionEnd: 4,
        selectedText: "keep",
        sessionId: "s2",
        version: 2,
      },
      {
        action: "replaceAll",
        text: "wrong",
        expectedSessionId: "s1",
        expectedVersion: 2,
      },
    );
    expect(mismatchSession.applied).toBe(false);
    expect(mismatchSession.reason).toBe("session_mismatch");
    expect(mismatchSession.nextText).toBe("keep me");

    const normalized = normalizePluginDockDraftSnapshot(
      {
        text: "AA BB CC",
        selectionStart: 3,
        selectionEnd: 5,
        selectedText: "WRONG",
        version: 7,
      },
      "fallback-session",
    );
    expect(normalized).toEqual({
      text: "AA BB CC",
      selectionStart: 3,
      selectionEnd: 5,
      selectedText: "BB",
      sessionId: "fallback-session",
      version: 7,
    });
  });

  it("wires App.tsx panel bridge to shared getLatestComposerDraftSnapshot and applyComposerDraftDirective", () => {
    expect(APP_SRC).toMatch(/!pluginPanelModal\?\.sidebar\s*\?\s*\{\s*onGetDraft:\s*getLatestComposerDraftSnapshot,\s*onApplyDraft:\s*applyPluginDraft\s*\}\s*:\s*\{\}/);
    expect(APP_SRC).toContain("const outcome = applyComposerDraftDirective(snapshot, directive);");
    expect(APP_SRC).toContain("onDraftSnapshotChange={handleDraftSnapshotChange}");
  });
});

describe("Issue #114: hideMenuWhenPinned and pinned toolbar host context menu", () => {
  it("declares optional settingsActionId and hideMenuWhenPinned in plugin-sdk", () => {
    expect(PLUGIN_SDK_SRC).toContain("readonly settingsActionId?: string;");
    expect(PLUGIN_SDK_SRC).toContain("readonly hideMenuWhenPinned?: boolean;");
  });

  it("hides pinned action from + menu only while pinned and restores it immediately on unpin", () => {
    const action = { id: "demo:enhance", hideMenuWhenPinned: true };
    expect(
      isComposerActionHiddenInMenu({ action, isPinned: true, hideMenuOverrides: {} }),
    ).toBe(true);
    expect(
      isComposerActionHiddenInMenu({ action, isPinned: false, hideMenuOverrides: {} }),
    ).toBe(false);
    expect(
      isComposerActionHiddenInMenu({
        action,
        isPinned: true,
        hideMenuOverrides: { "demo:enhance": false },
      }),
    ).toBe(false);

    const { store } = installMockLocalStorage();
    const forceHide = { "demo:enhance": true };
    expect(isComposerActionHiddenInMenu({
      action: { ...action, hideMenuWhenPinned: false }, isPinned: true, hideMenuOverrides: forceHide,
    })).toBe(true);
    expect(isComposerActionHiddenInMenu({ action, isPinned: false, hideMenuOverrides: forceHide })).toBe(false);
    writeHideMenuWhenPinnedOverrides(forceHide);
    expect(store.size).toBe(1);
    expect(readHideMenuWhenPinnedOverrides()).toEqual({ "demo:enhance": true });
  });

  it("resolves explicit settingsActionId and plugin settings fallback cleanly", () => {
    const actions = [
      { id: "p1:run", pluginId: "p1", label: "Optimize", settingsActionId: "prefs" },
      { id: "p1:prefs", pluginId: "p1", label: "Options" },
      { id: "p2:run", pluginId: "p2", label: "Translate" },
      { id: "p2:settings", pluginId: "p2", label: "插件设置" },
    ];
    expect(resolveAssociatedSettingsAction(actions[0]!, actions)?.id).toBe("p1:prefs");
    expect(resolveAssociatedSettingsAction(actions[2]!, actions)?.id).toBe("p2:settings");
    expect(resolveAssociatedSettingsAction(actions[1]!, actions)).toBeNull();
    const qualified = { ...actions[0]!, settingsActionId: "p1:prefs" };
    expect(resolveAssociatedSettingsAction(qualified, actions)).toBe(actions[1]);
    const other = { ...actions[0]!, settingsActionId: "p2:settings" };
    expect(resolveAssociatedSettingsAction(other, actions)).toBeNull();
    expect(resolveAssociatedSettingsAction({ ...actions[0]!, settingsActionId: "run" }, actions)).toBeNull();
  });

  it("resolves a slot's local or qualified action inside its own plugin", () => {
    expect(resolvePluginSlotActionId({ pluginId: "p1", actionId: "prefs" })).toBe("p1:prefs");
    expect(resolvePluginSlotActionId({ pluginId: "p1", actionId: "p1:prefs" })).toBe("p1:prefs");
    expect(resolvePluginSlotActionId({ pluginId: "p1", actionId: "p2:prefs" })).not.toBe("p2:prefs");
    expect(resolvePluginSlotActionId({ pluginId: "p1" })).toBeUndefined();
  });

  it("wires right-click and Shift+F10 context menu on pinned toolbar buttons and renders cleanly", () => {
    expect(COMPOSER_SRC).toContain('ev.key === "F10" && ev.shiftKey');
    expect(COMPOSER_SRC).toContain('data-testid="composer-pinned-action-context-menu"');
    expect(COMPOSER_SRC).toContain("onContextMenu={(ev) => {");

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(Composer, {
          session: null,
          sessions: [],
          terminals: [],
          conversationWidth: "760px",
          draftText: "",
          draftVersion: 0,
          pluginComposerActions: [
            { id: "p1:run", pluginId: "p1", label: "Run", defaultPinned: true, settingsActionId: "prefs", hideMenuWhenPinned: true },
            { id: "p1:prefs", pluginId: "p1", label: "Options" },
          ],
          onInvokeComposerAction: async () => ({ action: "noop" }),
          attachments: [],
          slashCommands: DEFAULT_SLASH_COMMANDS,
          contextCandidates: [],
          routingGroups: [
            { id: "smart-auto", label: "Smart Auto", strategy: "smart", endpointIds: [] },
          ],
          activeGroupId: "smart-auto",
          reasoningEffort: "medium",
          isStreaming: false,
          midTurnMode: "steer",
          onDraftChange: () => {},
          onAttachmentsChange: () => {},
          onMidTurnModeChange: () => {},
          onQueryMentions: () => {},
          onSubmit: () => {},
          onAbort: () => {},
          onChangeGroup: () => {},
          onChangeReasoningEffort: () => {},
          onOpenRoutingSettings: () => {},
        }),
      ),
    );
    expect(html).toContain('data-testid="agent-input-box"');
    expect(html).toContain('data-testid="composer-pinned-action-p1:run"');
    expect(html).not.toContain('data-testid="composer-pinned-action-p1:prefs"');
  });
});
