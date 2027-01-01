import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSandboxedSettingsHtml } from "../src/renderer/components/sidebar/PluginSettingsPanel.js";
import { CONFIG_SAVE_TIMEOUT_MS, createPluginConfigSaver } from "../src/renderer/lib/plugin-config-save.js";

type Options = Parameters<typeof createPluginConfigSaver>[0];
type Reply = Awaited<ReturnType<Options["write"]>>;
type Config = Reply["config"];

function result(ok: boolean, config: Config): Reply {
  return { pluginId: "demo", ok, config };
}

function bridge() {
  const requests: Array<{ callId: string; patch: Config }> = [];
  const parent = { postMessage: (request: (typeof requests)[number]) => requests.push(request) };
  let receive!: (event: { source: object; data: unknown }) => void;
  const window = {
    addEventListener: (_: string, fn: typeof receive) => { receive = fn; },
    zenshiPlugin: undefined as unknown as {
      getConfig: () => Promise<Config>;
      setConfig: (patch: Config) => Promise<Config>;
      onConfigChange: (fn: (config: Config) => void) => void;
    },
  };
  const html = buildSandboxedSettingsHtml("<div></div>", { n: 1 }, []);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
  runInNewContext(script, { parent, window, setTimeout, clearTimeout });
  const changed = vi.fn();
  window.zenshiPlugin.onConfigChange(changed);
  return {
    api: window.zenshiPlugin,
    requests,
    changed,
    reply: (data: unknown, source = parent) => receive({ source, data }),
  };
}

function host(write: Options["write"]) {
  const frame = bridge();
  const setState = vi.fn();
  const setConfig = vi.fn();
  const post = vi.fn(frame.reply);
  const saver = createPluginConfigSaver({ pluginId: "demo", write, setState, setConfig, post });
  function send(patch: Config) {
    const saved = frame.api.setConfig(patch);
    const req = frame.requests.at(-1)!;
    saver.submit(req.patch, req.callId);
    return saved;
  }
  return { ...frame, saver, send, post, setState, setConfig };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("#127 plugin settings acknowledgement", () => {
  it("waits for a matching parent reply and rejects ok:false even if config echoes the patch", async () => {
    vi.useFakeTimers();
    const ack = Promise.withResolvers<Reply>();
    const write = vi.fn()
      .mockReturnValueOnce(ack.promise)
      .mockResolvedValueOnce(result(true, { n: 2, persisted: true }));
    const panel = host(write);
    const saved = panel.send({ n: 2 });
    const settled = vi.fn();
    void saved.then(settled, settled);
    const { callId } = panel.requests[0]!;
    const unrelated = { type: "zenshi:plugin-settings:setConfigResult", callId, ok: true, config: { n: 40 } };
    panel.reply({ ...unrelated, callId: "wrong" });
    panel.reply(unrelated, { postMessage: vi.fn() });
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).not.toHaveBeenCalled();
    expect(await panel.api.getConfig()).toEqual({ n: 1 });
    expect(panel.setState).toHaveBeenLastCalledWith("saving");

    ack.resolve(result(false, { n: 2 }));
    await expect(saved).rejects.toThrow("not saved");
    expect(panel.post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: false, callId }));
    expect(panel.setState).toHaveBeenLastCalledWith("error");
    expect(panel.setConfig).not.toHaveBeenCalled();
    expect(panel.changed).not.toHaveBeenCalled();
    expect(await panel.api.getConfig()).toEqual({ n: 1 });

    panel.saver.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenLastCalledWith({ n: 2 });
    expect(panel.changed).toHaveBeenCalledExactlyOnceWith({ n: 2, persisted: true });
    expect(await panel.api.getConfig()).toEqual({ n: 2, persisted: true });
    expect(panel.setState).toHaveBeenLastCalledWith("saved");
    await vi.advanceTimersByTimeAsync(1800);
    expect(panel.setState).toHaveBeenLastCalledWith("idle");
  });

  it("rejects thrown writes, keeps multi-field drafts and merges later edits on retry", async () => {
    vi.useFakeTimers();
    const write = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async (patch) => result(true, patch));
    const panel = host(write);
    await expect(panel.send({ n: 2 })).rejects.toThrow("offline");
    expect(panel.setConfig).not.toHaveBeenCalled();
    expect(panel.changed).not.toHaveBeenCalled();
    panel.saver.submit({ a: "alpha" }, undefined, 250);
    panel.saver.submit({ b: "beta" }, undefined, 250);
    panel.saver.submit({ b: "updated" }, undefined, 250);
    await vi.advanceTimersByTimeAsync(249);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    const draft = { n: 2, a: "alpha", b: "updated" };
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(draft);
    expect(panel.setConfig).toHaveBeenCalledExactlyOnceWith(draft);
    expect(panel.changed).toHaveBeenCalledExactlyOnceWith(draft);
    panel.saver.dispose();
  });

  it("acknowledges concurrent calls individually without reverting the newer edit", async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<Reply>();
    const next = Promise.withResolvers<Reply>();
    const write = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
    const panel = host(write);
    const one = panel.send({ n: 2 });
    const two = panel.send({ n: 3 });
    expect(panel.requests[0]?.callId).not.toBe(panel.requests[1]?.callId);
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(1);
    first.resolve(result(true, { n: 2 }));
    await expect(one).resolves.toEqual({ n: 2 });
    expect(panel.changed).not.toHaveBeenCalled();
    expect(panel.setConfig).not.toHaveBeenCalled();
    expect(panel.setState).toHaveBeenLastCalledWith("saving");
    next.resolve(result(true, { n: 30 }));
    await expect(two).resolves.toEqual({ n: 30 });
    expect(panel.changed).toHaveBeenCalledExactlyOnceWith({ n: 30 });
    expect(await panel.api.getConfig()).toEqual({ n: 30 });
    panel.saver.dispose();
  });

  it("retains the last confirmed config when a subsequent queued write fails", async () => {
    vi.useFakeTimers();
    const write = vi.fn()
      .mockResolvedValueOnce(result(true, { n: 2 }))
      .mockResolvedValueOnce(result(false, { n: 3 }))
      .mockResolvedValueOnce(result(true, { n: 3 }));
    const panel = host(write);
    const earlier = panel.send({ n: 2 });
    const latest = panel.send({ n: 3 });
    await expect(earlier).resolves.toEqual({ n: 2 });
    await expect(latest).rejects.toThrow();
    expect(await panel.api.getConfig()).toEqual({ n: 2 });
    expect(panel.setConfig).not.toHaveBeenCalled();
    expect(panel.changed).not.toHaveBeenCalled();
    expect(panel.setState).toHaveBeenLastCalledWith("error");
    panel.saver.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenLastCalledWith({ n: 3 });
    expect(panel.changed).toHaveBeenCalledExactlyOnceWith({ n: 3 });
    panel.saver.dispose();
  });

  it("ignores an older acknowledgement and duplicate notifications after a newer save", async () => {
    vi.useFakeTimers();
    const frame = bridge();
    const first = frame.api.setConfig({ n: 2 });
    const last = frame.api.setConfig({ n: 3 });
    const reply = (index: number, config: Config) => {
      const { callId } = frame.requests[index]!;
      frame.reply({ type: "zenshi:plugin-settings:setConfigResult", ok: true, callId, config });
      frame.reply({ type: "zenshi:plugin-settings:configUpdated", callId, config });
    };
    reply(1, { n: 3 });
    reply(0, { n: 2 });
    reply(1, { n: 3 });
    await expect(first).resolves.toEqual({ n: 2 });
    await expect(last).resolves.toEqual({ n: 3 });
    expect(await frame.api.getConfig()).toEqual({ n: 3 });
    expect(frame.changed).toHaveBeenCalledExactlyOnceWith({ n: 3 });
  });

  it("rejects on timeout and ignores late success after retry or disposal", async () => {
    vi.useFakeTimers();
    const delayed = Promise.withResolvers<Reply>();
    const afterClose = Promise.withResolvers<Reply>();
    const write = vi.fn()
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce(result(true, { n: 3 }))
      .mockReturnValueOnce(afterClose.promise);
    const panel = host(write);
    const expired = expect(panel.send({ n: 2 })).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(CONFIG_SAVE_TIMEOUT_MS);
    await expired;
    expect(panel.changed).not.toHaveBeenCalled();
    expect(panel.setState).toHaveBeenLastCalledWith("error");
    await expect(panel.send({ n: 3 })).resolves.toEqual({ n: 3 });
    delayed.resolve(result(true, { n: 2 }));
    panel.saver.submit({ n: 4 });
    await vi.advanceTimersByTimeAsync(0);
    panel.saver.dispose();
    afterClose.resolve(result(true, { n: 4 }));
    await vi.advanceTimersByTimeAsync(CONFIG_SAVE_TIMEOUT_MS);
    expect(panel.setConfig).toHaveBeenCalledExactlyOnceWith({ n: 3 });
    expect(panel.changed).toHaveBeenCalledExactlyOnceWith({ n: 3 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("accepts a fresh acknowledgement after a form update was already in transit", async () => {
    vi.useFakeTimers();
    const frame = bridge();
    const saved = frame.api.setConfig({ n: 3 });
    const callId = frame.requests[0]!.callId;
    frame.reply({ type: "zenshi:plugin-settings:configUpdated", config: { n: 2 } });
    frame.reply({ type: "zenshi:plugin-settings:setConfigResult", ok: true, callId, config: { n: 3 } });
    frame.reply({ type: "zenshi:plugin-settings:configUpdated", callId, config: { n: 3 } });
    await expect(saved).resolves.toEqual({ n: 3 });
    expect(await frame.api.getConfig()).toEqual({ n: 3 });
    expect(frame.changed).toHaveBeenLastCalledWith({ n: 3 });
  });

  it("expires orphaned bridge requests and ignores late replies", async () => {
    vi.useFakeTimers();
    const frame = bridge();
    const expired = expect(frame.api.setConfig({ n: 2 })).rejects.toThrow("timed out");
    await vi.runAllTimersAsync();
    await expired;
    const stale = { callId: frame.requests[0]!.callId, config: { n: 2 } };
    frame.reply({ ...stale, type: "zenshi:plugin-settings:setConfigResult", ok: true });
    frame.reply({ ...stale, type: "zenshi:plugin-settings:configUpdated" });
    expect(frame.changed).not.toHaveBeenCalled();
    expect(await frame.api.getConfig()).toEqual({ n: 1 });
  });
});
