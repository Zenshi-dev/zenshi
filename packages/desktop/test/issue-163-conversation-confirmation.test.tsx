import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { ArchiveDialog } from "../src/renderer/components/sidebar/ArchiveManager.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { SessionSummary } from "../src/shared/contracts.js";

// The desktop unit suite runs in Node. Retain hook state across server renders and drive
// the actual event handlers, substituting just the native dialog and focus methods.
const surface = vi.hoisted(() => ({
  cursor: 0, state: new Map<number, unknown>(), elements: [] as { type: string; props: Record<string, any> }[],
  effects: [] as (() => void)[],
}));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return { ...react,
    useState(initial: unknown) {
      const index = surface.cursor++;
      const [value] = react.useState(initial);
      const current = surface.state.has(index) ? surface.state.get(index) : value;
      return [current, (next: unknown) => surface.state.set(index, typeof next === "function" ? next(current) : next)];
    },
    useLayoutEffect(effect: () => void) { surface.effects.push(effect); },
  };
});
vi.mock("react/jsx-dev-runtime", async (load) => {
  const dev = await load<typeof import("react/jsx-dev-runtime")>();
  return { ...dev, jsxDEV(...args: Parameters<typeof dev.jsxDEV>) {
    const [type, props] = args;
    if (typeof type === "string") surface.elements.push({ type, props });
    return dev.jsxDEV(...args);
  } };
});
vi.mock("react/jsx-runtime", async (load) => {
  const jsx = await load<typeof import("react/jsx-runtime")>();
  const listen = (create: typeof jsx.jsx) => (type: Parameters<typeof jsx.jsx>[0], props: any, key?: string) => {
    if (typeof type === "string") surface.elements.push({ type, props });
    return create(type, props, key);
  };
  return { ...jsx, jsx: listen(jsx.jsx), jsxs: listen(jsx.jsxs) };
});
const noop = () => {};
const click = { clientX: 85, clientY: 130, timeStamp: 500, detail: 1 };
function render(content: React.ReactElement) {
  surface.cursor = 0;
  surface.elements = [];
  surface.effects = [];
  return renderToStaticMarkup(<I18nProvider mode="en-US">{content}</I18nProvider>);
}
function control(testId: string) {
  const match = surface.elements.find(({ props }) => props["data-testid"] === testId);
  if (!match) throw new Error(`Missing ${testId}`);
  return match.props;
}
function button(label: string) {
  const match = surface.elements.find(({ type, props }) => type === "button" && [props.children].flat().includes(label));
  if (!match) throw new Error(`Missing ${label}`);
  return match.props;
}
function session(archived: boolean): SessionSummary {
  return { id: "s", projectId: "p", cwd: "/work", title: "Plan <notes>", status: "idle", messageCount: 5,
    unreadCount: 0, updatedAt: 3, archived } as SessionSummary;
}
afterEach(() => { surface.state.clear(); vi.unstubAllGlobals(); });

describe("#163 separate conversation deletion confirmation", () => {
  it.each([false, true])("closes the menu, focuses Cancel, handles Escape and rejects a second click (archived %s)", async (archived) => {
    vi.stubGlobal("window", { innerWidth: 960, innerHeight: 740, localStorage: { getItem: () => JSON.stringify({ archivedOnly: archived }) } });
    const onDelete = vi.fn();
    const item = session(archived);
    const draw = () => render(<Sidebar open widthPx={240} projects={[]} activeSessionId={null} activeProjectId="p"
      activeSection="chat" activeRoutingGroupLabel="" scheduledTasksCount={0} enabledPluginsCount={0} threadDraftIds={new Set()}
      onNewConversation={noop} onSelectProject={noop} onOpenProjectPath={noop} onSelectSession={noop} onSelectSection={noop}
      onOpenSettingsTab={noop} onDeleteSession={onDelete} sessions={[item]} />);
    const review = () => {
      draw();
      control("conversation-kebab").onClick({ stopPropagation: noop, currentTarget: { getBoundingClientRect: () => ({ left: 70, bottom: 100 }) } });
      expect(draw()).toContain('data-testid="conversation-context-menu"');
      control("conversation-delete-menu-item").onClick(click);
      const html = draw();
      expect(html).not.toContain('data-testid="conversation-context-menu"');
      expect(html).toContain("Plan &lt;notes&gt;");
      expect(html).toContain("all its messages");
      expect(html).toContain("Confirm deletion");
      if (archived) expect(html).toContain("Permanently delete archived conversation?");
    };
    review();
    const dialog = control("conversation-confirmation");
    const showModal = vi.fn();
    const focus = vi.fn();
    dialog.ref.current = { showModal, close: noop };
    button("Cancel").ref.current = { focus };
    surface.effects.at(-1)!();
    expect(showModal).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    await button("Confirm deletion").onClick({ ...click, timeStamp: 650 });
    await button("Confirm deletion").onClick({ ...click, timeStamp: 650, detail: 2 });
    expect(onDelete).not.toHaveBeenCalled();
    const preventDefault = vi.fn();
    dialog.onCancel({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(draw()).not.toContain("Confirm deletion");
    review();
    button("Cancel").onClick();
    expect(draw()).not.toContain("Confirm deletion");
    expect(onDelete).not.toHaveBeenCalled();
    review();
    await button("Confirm deletion").onClick({ ...click, clientX: 600 });
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(item.id, item);
    expect(draw()).not.toContain("Confirm deletion");
  });

  it("shows the exact batch titles, cancels without writing, and blocks a newly protected selection", () => {
    const onDelete = vi.fn();
    const drafts = new Set<string>();
    const draw = () => render(<ArchiveDialog isZh={false} initialArchived={false} activeProjectId="p" projects={[]}
      activeSessionId={null} sessions={[session(false), { ...session(false), id: "other", title: "Second" }]}
      close={noop} onDelete={onDelete} draftIds={drafts} />);
    draw();
    surface.elements.find(({ type }) => type === "input")!.props.onChange();
    const html = draw();
    expect(html.match(/2 selected/g)).toHaveLength(1);
    expect(html).not.toMatch(/zenshi-danger|Delete \(2\)|Archive \(2\)/);
    expect(control("conversation-bulk-delete")["aria-label"]).toBe("Delete");
    expect(control("conversation-bulk-archive")["aria-label"]).toBe("Archive");
    expect(control("conversation-bulk-archive").className).toBe(control("conversation-bulk-delete").className);
    control("conversation-bulk-delete").onClick(click);
    expect(draw()).toContain("Permanently delete 2 conversations?");
    expect(surface.elements.filter(({ type }) => type === "li").map(({ props }) => props.children)).toEqual(["Plan <notes>", "Second"]);
    control("conversation-confirmation").onCancel({ preventDefault: noop });
    expect(draw()).not.toContain("Confirm deletion");
    control("conversation-bulk-delete").onClick(click);
    drafts.add("s");
    expect(draw()).toContain("Review your selection");
    expect(button("Confirm deletion").disabled).toBe(true);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("rejects a preview chat renamed or queued after confirmation, even without a timestamp change", async () => {
    const client = createDesktopClient();
    try {
      const { summary } = await client.invoke("session.create", { title: "Plan" });
      const sessionId = summary.id;
      const renamed = await client.invoke("session.rename", { sessionId, title: "Updated" });
      expect((await client.invoke("session.delete", { sessionId, expected: summary })).ok).toBe(false);
      await client.invoke("session.followUp", { sessionId, instruction: "Keep this task" });
      const queued = await client.invoke("session.get", { sessionId });
      expect(queued.summary.title).toBe(renamed.title);
      expect((await client.invoke("session.delete", { sessionId, expected: queued.summary })).ok).toBe(false);
      expect((await client.invoke("session.get", { sessionId })).queuedTurns).toHaveLength(1);
    } finally { client.dispose(); }
  });
});
