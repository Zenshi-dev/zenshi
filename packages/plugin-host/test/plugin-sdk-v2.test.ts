import { describe, expect, it } from "vitest";
import { definePlugin, validatePluginManifest } from "@zenshi/plugin-sdk";
import { MicroSeamKernel } from "../src/kernel.js";

describe("Plugin SDK v2 capabilities (Issue #65)", () => {
  it("Item 1 & 2: exposes pinned composer action metadata, ordering, and loading/concurrency flags", async () => {
    const kernel = new MicroSeamKernel();

    await kernel.mountPlugin(
      definePlugin({
        id: "prompt-helper",
        activate(ctx) {
          ctx.ui?.registerComposerAction({
            id: "format",
            label: "Format",
            icon: "wand",
            placement: "toolbar-right",
            defaultPinned: true,
            shortcut: "Mod+Shift+F",
            order: 20,
            loadingLabel: "Formatting...",
            allowConcurrent: false,
            onTrigger: (draft) => ({
              action: "replaceAll",
              text: draft.text.trim(),
            }),
          });
          ctx.ui?.registerComposerAction({
            id: "enhance",
            label: "Enhance",
            icon: "sparkles",
            placement: "toolbar-left",
            defaultPinned: true,
            shortcut: "Mod+Shift+E",
            order: 10,
            loadingLabel: "Enhancing...",
            allowConcurrent: true,
            onTrigger: (draft) => ({
              action: "replaceAll",
              text: `${draft.text} [enhanced]`,
              expectedSessionId: draft.sessionId,
              expectedVersion: draft.version,
            }),
          });
        },
      }),
    );

    const actions = kernel.listComposerActions();
    expect(actions.map((a) => a.id)).toEqual([
      "prompt-helper:enhance",
      "prompt-helper:format",
    ]);
    expect(actions[0]).toMatchObject({
      icon: "sparkles",
      placement: "toolbar-left",
      defaultPinned: true,
      shortcut: "Mod+Shift+E",
      order: 10,
      loadingLabel: "Enhancing...",
      allowConcurrent: true,
    });
    expect(actions[1]).toMatchObject({
      icon: "wand",
      placement: "toolbar-right",
      defaultPinned: true,
      shortcut: "Mod+Shift+F",
      order: 20,
      loadingLabel: "Formatting...",
      allowConcurrent: false,
    });

    const directive = await kernel.invokeComposerAction("prompt-helper:enhance", {
      text: "hello",
      selectionStart: 5,
      selectionEnd: 5,
      selectedText: "",
      sessionId: "sess-1",
      version: 3,
    });
    expect(directive).toMatchObject({
      action: "replaceAll",
      text: "hello [enhanced]",
      expectedSessionId: "sess-1",
      expectedVersion: 3,
    });
  });

  it("Item 3: supports toast show / update / dismiss lifecycle and emits ui:toast events", async () => {
    const kernel = new MicroSeamKernel();
    const toastEvents: unknown[] = [];

    await kernel.mountPlugin(
      definePlugin({
        id: "toast-observer",
        activate(ctx) {
          ctx.registerHook("ui:toast", ({ data }) => {
            toastEvents.push(data);
          });
        },
      }),
    );

    let createdToastId = "";
    await kernel.mountPlugin(
      definePlugin({
        id: "toast-producer",
        activate(ctx) {
          createdToastId = ctx.ui!.toast.show({
            message: "Working...",
            status: "loading",
            dismissible: false,
          });
          expect(kernel.listActiveToasts()).toHaveLength(1);
          expect(kernel.listActiveToasts()[0]).toMatchObject({
            id: createdToastId,
            pluginId: "toast-producer",
            message: "Working...",
            status: "loading",
          });

          const updated = ctx.ui!.toast.update(createdToastId, {
            message: "Completed!",
            status: "success",
            durationMs: 2500,
          });
          expect(updated).toBe(true);
          expect(kernel.listActiveToasts()[0]).toMatchObject({
            message: "Completed!",
            status: "success",
            durationMs: 2500,
          });

          const dismissed = ctx.ui!.toast.dismiss(createdToastId);
          expect(dismissed).toBe(true);
          expect(kernel.listActiveToasts()).toHaveLength(0);
        },
      }),
    );

    expect(toastEvents.length).toBeGreaterThanOrEqual(3);
  });

  it("Item 4: enforces draft CAS sessionId/version guard, notifies watchers, and supports undo", async () => {
    const kernel = new MicroSeamKernel();
    const seenVersions: number[] = [];

    kernel.updateDraftSnapshot({
      text: "initial prompt",
      selectionStart: 0,
      selectionEnd: 7,
      selectedText: "initial",
      sessionId: "sess-a",
      version: 1,
    });

    await kernel.mountPlugin(
      definePlugin({
        id: "draft-editor",
        activate(ctx) {
          ctx.ui!.draft.watch((snap) => {
            seenVersions.push(snap.version ?? -1);
          });

          // Stale version should be rejected
          const staleVer = ctx.ui!.draft.apply({
            action: "replaceAll",
            text: "stale write",
            expectedSessionId: "sess-a",
            expectedVersion: 0,
          });
          expect(staleVer.applied).toBe(false);
          expect(ctx.ui!.draft.get().text).toBe("initial prompt");

          // Wrong sessionId should be rejected
          const staleSession = ctx.ui!.draft.apply({
            action: "replaceAll",
            text: "wrong session",
            expectedSessionId: "sess-b",
            expectedVersion: 1,
          });
          expect(staleSession.applied).toBe(false);

          // Matching CAS succeeds
          const ok = ctx.ui!.draft.apply({
            action: "replaceSelection",
            text: "updated",
            expectedSessionId: "sess-a",
            expectedVersion: 1,
          });
          expect(ok.applied).toBe(true);
          expect(ok.draft.text).toBe("updated prompt");
          expect(ok.draft.version).toBe(2);

          // Undo restores previous text with bumped version
          const undone = ctx.ui!.draft.undo("sess-a");
          expect(undone.applied).toBe(true);
          expect(undone.draft.text).toBe("initial prompt");
          expect(undone.draft.version).toBe(3);
        },
      }),
    );

    expect(seenVersions).toEqual([2, 3]);
  });

  it("publishes only accepted revisions and selection changes, with separate undo histories", async () => {
    const kernel = new MicroSeamKernel();
    const changes: string[] = [];
    const triggers: string[] = [];
    await kernel.mountPlugin(definePlugin({
      id: "draft-probe",
      activate(ctx) {
        ctx.ui!.draft.watch(() => { throw new Error("unrelated listener"); });
        ctx.ui!.draft.watch((draft) => {
          changes.push(`${draft.sessionId}:${draft.version}:${draft.selectedText}`);
        });
        ctx.ui!.registerComposerAction({
          id: "run",
          label: "Run",
          onTrigger(draft) {
            triggers.push(`${draft.text}:${ctx.ui!.draft.get().selectedText}`);
          },
        });
      },
    }));
    const draft = {
      sessionId: "a", version: 7, text: "ABC", selectionStart: -1, selectionEnd: 99, selectedText: "stale",
    };
    const invoke = (patch: Partial<typeof draft> = {}) =>
      kernel.invokeComposerAction("draft-probe:run", { ...draft, ...patch });
    await invoke();
    await invoke();
    await invoke({ selectionStart: 1, selectionEnd: 2 });
    await invoke({ version: 6 });
    await invoke({ text: "conflicting" });
    expect(changes).toEqual(["a:7:ABC", "a:7:B"]);
    expect(triggers).toEqual(["ABC:ABC", "ABC:ABC", "ABC:B"]);
    expect(Object.isFrozen(kernel.getDraftSnapshot())).toBe(true);
    expect(kernel.applyDraftDirective({ action: "replaceSelection", text: "X" }).applied).toBe(true);
    await invoke({ sessionId: "b", text: "", version: 0 });
    expect(kernel.undoDraftEdit("a").applied).toBe(false);
    await invoke();
    expect(kernel.getDraftSnapshot()).toMatchObject({ sessionId: "b", text: "", version: 0 });
    expect(changes).toEqual(["a:7:ABC", "a:7:B", "a:8:", "b:0:"]);
    await kernel.dispose();
    kernel.updateDraftSnapshot({ text: "after dispose" });
    expect(changes).toHaveLength(4);
  });

  it("Item 5: tracks programmatic openPanel / closePanel and closePanel directives", async () => {
    const kernel = new MicroSeamKernel();

    await kernel.mountPlugin(
      definePlugin({
        id: "panel-plugin",
        activate(ctx) {
          const panelId = ctx.ui!.openPanel({
            panelId: "preview-1",
            title: "Prompt Preview",
            html: "<div>Hello</div>",
            width: 560,
            height: 400,
            placement: "drawer-right",
            closable: true,
          });
          expect(panelId).toBe("preview-1");
          expect(kernel.listOpenPanels()).toHaveLength(1);
          expect(kernel.listOpenPanels()[0]?.options.placement).toBe("drawer-right");

          const closed = ctx.ui!.closePanel("preview-1");
          expect(closed).toBe(true);
          expect(kernel.listOpenPanels()).toHaveLength(0);
        },
      }),
    );
  });

  it("#147 binds a sidebar trigger to its owner and leaves the live draft untouched", async () => {
    const kernel = new MicroSeamKernel();
    const saved = kernel.updateDraftSnapshot({ text: "private", sessionId: "s", version: 7 });
    for (const id of ["one", "two"]) {
      await kernel.mountPlugin(definePlugin({ id, activate(ctx) {
        ctx.ui!.registerSlot({ id: "row", slot: "sidebar.session.actions", actionId: "show", kind: "menuItem", label: "Show" });
        ctx.ui!.registerComposerAction({ id: "show", label: "Show", placement: "sidebar", onTrigger: (draft) => ({
          action: "noop", notice: JSON.stringify(draft),
        }) });
      } }));
    }
    const sidebar = { slot: "sidebar.session.actions", slotId: "one:row", projectId: "p", sessionId: "s", cwd: "/p" } as const;
    const draft = { ...saved, sidebar };
    expect(await kernel.invokeComposerAction("two:show", draft)).toEqual({ action: "noop" });
    expect(await kernel.invokeComposerAction("one:show", saved)).toEqual({ action: "noop" });
    const res = await kernel.invokeComposerAction("one:show", draft);
    expect(JSON.parse(res.notice!)).toMatchObject({ sidebar, synced: false, text: "", sessionId: "s" });
    expect(kernel.getDraftSnapshot()).toBe(saved);
    await kernel.unmountPlugin("one");
    expect(kernel.listUiSlots("sidebar.session.actions").map((s) => s.id)).toEqual(["two:row"]);
  });

  it("Item 6: registers and disposes declarative UI slots cleanly", async () => {
    const kernel = new MicroSeamKernel();

    await kernel.mountPlugin(
      definePlugin({
        id: "slot-plugin",
        activate(ctx) {
          ctx.ui!.registerSlot({
            id: "banner",
            slot: "composer.above",
            kind: "chip",
            label: "Prompt Mode",
            icon: "sparkles",
            tone: "primary",
            order: 5,
            actionId: "enhance",
          });
          ctx.ui!.registerSlot({
            id: "hint",
            slot: "composer.below",
            kind: "badge",
            label: "Ready",
            order: 1,
          });
        },
      }),
    );

    expect(kernel.listUiSlots()).toHaveLength(2);
    expect(kernel.listUiSlots("composer.above")).toHaveLength(1);
    expect(kernel.listUiSlots("composer.above")[0]).toMatchObject({
      id: "slot-plugin:banner",
      pluginId: "slot-plugin",
      slot: "composer.above",
      label: "Prompt Mode",
    });

    await kernel.unmountPlugin("slot-plugin");
    expect(kernel.listUiSlots()).toHaveLength(0);
  });

  it("Item 7: registers custom mascots programmatically and via manifest contributes.mascots", async () => {
    const kernel = new MicroSeamKernel();

    const validation = validatePluginManifest({
      schemaVersion: 1,
      id: "mascot-pack",
      name: "Mascot Pack",
      version: "1.0.0",
      apiVersion: "1.0",
      engines: { zenshi: ">=0.1.0" },
      kind: "code",
      entry: "index.js",
      contributes: {
        mascots: [
          {
            id: "pixel-cat",
            name: "Pixel Cat",
            width: 64,
            height: 48,
            defaultFps: 8,
            staticFrame: "data:image/png;base64,AAAA",
            poses: {
              idle: { frames: ["data:image/png;base64,AAAA"], fps: 4, loop: true },
              streaming: { frames: ["data:image/png;base64,BBBB"], fps: 10, loop: true },
            },
          },
        ],
      },
    });
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    await kernel.mountPlugin(
      definePlugin({
        id: "mascot-pack",
        activate(ctx) {
          ctx.ui!.registerMascot({
            id: "pixel-owl",
            name: "Pixel Owl",
            spriteSheet: "data:image/png;base64,CCCC",
            frameWidth: 48,
            frameHeight: 48,
            poses: {
              idle: { frames: ["0,0", "1,0"], fps: 6 },
            },
          });
        },
      }),
      { manifest: validation.manifest },
    );

    const mascots = kernel.listMascots();
    expect(mascots.map((m) => m.id)).toEqual([
      "mascot-pack:pixel-cat",
      "mascot-pack:pixel-owl",
    ]);

    await kernel.unmountPlugin("mascot-pack");
    expect(kernel.listMascots()).toHaveLength(0);
  });
});
