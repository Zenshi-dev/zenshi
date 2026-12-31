import { describe, expect, it } from "vitest";
import { definePlugin } from "@zenshi/plugin-sdk";
import { MicroSeamKernel } from "../src/kernel.js";

describe("Issue #40 Phase 1: Plugin ctx.llm.complete & ctx.ui.registerComposerAction", () => {
  it("allows plugins to invoke host-proxied LLM completions and declarative composer actions without API key access", async () => {
    const kernel = new MicroSeamKernel();
    const seenPrompts: string[] = [];

    kernel.setLlmCompleter(async (opts) => {
      seenPrompts.push(opts.prompt);
      return {
        ok: true,
        text: `Polished: ${opts.prompt.toUpperCase()}`,
        model: opts.tier === "auxiliary" ? "aux-fast" : "primary-model",
      };
    });

    const plugin = definePlugin({
      id: "community.polish-draft",
      activate(ctx) {
        ctx.ui?.registerComposerAction({
          id: "polish",
          label: "Polish Selection",
          tooltip: "Rewrite selected draft using host model",
          async onTrigger(draft) {
            const target = draft.selectedText || draft.text;
            const res = await ctx.llm!.complete({
              prompt: target,
              tier: "auxiliary",
              maxTokens: 256,
            });
            if (!res.ok || !res.text) {
              return { action: "noop", notice: res.error };
            }
            return {
              action: draft.selectedText ? "replaceSelection" : "replaceAll",
              text: res.text,
            };
          },
        });
      },
    });

    await kernel.mountPlugin(plugin, { pluginId: "community.polish-draft" });

    const actions = kernel.listComposerActions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toEqual({
      id: "community.polish-draft:polish",
      pluginId: "community.polish-draft",
      label: "Polish Selection",
      tooltip: "Rewrite selected draft using host model",
    });

    const directive = await kernel.invokeComposerAction("community.polish-draft:polish", {
      text: "hello world",
      selectionStart: 6,
      selectionEnd: 11,
      selectedText: "world",
    });

    expect(seenPrompts).toEqual(["world"]);
    expect(directive).toEqual({
      action: "replaceSelection",
      text: "Polished: WORLD",
    });

    await kernel.unmountPlugin("community.polish-draft");
    expect(kernel.listComposerActions()).toHaveLength(0);
    await kernel.dispose();
  });
});
