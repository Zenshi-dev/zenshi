import { expect, it, vi } from "vitest";
import { definePlugin } from "@zenshi/plugin-sdk";
import { MicroSeamKernel } from "../src/kernel.js";

it("revokes callbacks before async disposal and discards results from a previous mount", async () => {
  const kernel = new MicroSeamKernel();
  const id = "test.lifecycle";
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const secondHook = vi.fn();
  const change = vi.fn();
  const plugin = definePlugin({ id, activate(ctx) {
    ctx.ui!.registerComposerAction({ id: "show", label: "Show", async onTrigger() {
      await pending;
      return { action: "openPanel", html: "<p>Old</p>", title: "Old" };
    } });
    ctx.rpc!.handle("echo", async () => { await pending; return "old"; });
    ctx.registerHook("turn:start", async () => { await pending; return { cancel: true }; });
    ctx.providers.onChange(change);
    ctx.config.onChange(change);
    ctx.registerHook("turn:start", secondHook);
    return () => pending;
  } });
  await kernel.mountPlugin(plugin, { pluginId: id });
  const action = kernel.invokeComposerAction(`${id}:show`, {
    text: "", selectedText: "", selectionStart: 0, selectionEnd: 0,
  });
  const rpc = kernel.callPluginRpc(id, "echo");
  const hooks = kernel.emitHook("turn:start");
  const disposal = kernel.unmountPlugin(id);
  expect(kernel.listComposerActions()).toEqual([]);
  await kernel.updateProviders([], []);
  await kernel.setPluginConfig(id, { active: false });
  expect(change).not.toHaveBeenCalled();
  expect(await kernel.callPluginRpc(id, "echo")).toMatchObject({ ok: false });
  finish();
  await disposal;
  expect(await action).toEqual({ action: "noop" });
  expect(await rpc).toMatchObject({ ok: false });
  expect((await hooks).results).toEqual([]);
  expect(secondHook).not.toHaveBeenCalled();
  await kernel.dispose();
});
