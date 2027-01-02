import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bashTool, disposeWarmShells } from "../src/tools/bash.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

type WriteCallback = (error?: Error | null) => void;
const brokenPipe = () => Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
const throwBrokenPipe = () => {
  throw brokenPipe();
};
const run = (signal?: AbortSignal) =>
  bashTool.execute({ command: "echo once", timeoutMs: 2000 }, { cwd: process.cwd(), signal });

// Separate write completion, stream errors and child close so their ordering is deterministic.
class Shell extends EventEmitter {
  readonly exitCode = null;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin = Object.assign(new PassThrough(), {
    write: vi.fn((data: string, _encoding?: string, done?: WriteCallback) => {
      this.emit("write", { data, done });
      return false; // Backpressure alone must not retry or fail a command.
    }),
  });
  readonly kill = vi.fn(() => this.emit("close", null, "SIGKILL"));

  constructor() {
    super();
    spawn.mockReturnValueOnce(this);
  }

  async frame(): Promise<{ data: string; done?: WriteCallback }> {
    const [frame] = await once(this, "write");
    return frame;
  }

  async dispatch() {
    const boot = await this.frame();
    boot.done?.();
    const next = this.frame();
    this.stdout.write("__ZENSHI_WARM_BOOT_READY__\n");
    return next;
  }

  complete(data: string) {
    this.stdout.write(`ok\n${data.match(/__ZENSHI_OUT_\w+:/)![0]}0\n`);
    this.stderr.write(`${data.match(/__ZENSHI_ERR_\w+__/)![0]}\n`);
  }
}

afterEach(async () => {
  vi.useRealTimers();
  await disposeWarmShells();
  spawn.mockReset();
});

describe("warm shell stdin failures", () => {
  it.each(["event", "callback"])("preserves both streams on a write %s error and replaces the worker", async (source) => {
    const shell = new Shell();
    const result = run();
    const frame = await shell.dispatch();
    shell.stdout.write("partial output\n");
    shell.stderr.write("prior warning\n");
    if (source === "event") shell.stdin.emit("error", brokenPipe());
    else frame.done?.(brokenPipe());
    shell.emit("close", 0, null);
    const failed = await result;
    expect(failed.isError).toBe(true);
    expect(failed.content).toContain("partial output");
    expect(failed.content).toContain("prior warning");
    expect(failed.content).toContain("write EPIPE");
    expect(failed.metadata).toMatchObject({ exitCode: -1, timedOut: false, aborted: false });
    expect(shell.stdin.destroyed).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);

    const fresh = new Shell();
    const retry = run();
    const next = await fresh.dispatch();
    shell.stdin.emit("error", brokenPipe());
    frame.done?.(brokenPipe());
    next.done?.();
    fresh.complete(next.data);
    expect(await retry).toMatchObject({ isError: false, content: "ok" });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it.each(["event", "callback", "throw"])("handles a boot %s failure before sending the command", async (source) => {
    const shell = new Shell();
    if (source === "throw") shell.stdin.write.mockImplementationOnce(throwBrokenPipe);
    const result = run();
    if (source !== "throw") {
      const boot = await shell.frame();
      if (source === "event") shell.stdin.emit("error", brokenPipe());
      else boot.done?.(brokenPipe());
    }
    expect(await result).toMatchObject({ isError: true, content: expect.stringContaining("write EPIPE") });
    expect(shell.stdin.write).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("does not replay a synchronous write failure on an already warm worker", async () => {
    const shell = new Shell();
    const first = run();
    const frame = await shell.dispatch();
    frame.done?.();
    shell.complete(frame.data);
    expect((await first).isError).toBe(false);
    shell.stdin.write.mockImplementationOnce(throwBrokenPipe);
    expect(await run()).toMatchObject({ isError: true, content: expect.stringContaining("write EPIPE") });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("handles a synchronous dispatch throw while waiting for boot", async () => {
    const shell = new Shell();
    const result = run();
    const boot = await shell.frame();
    boot.done?.();
    shell.stdin.write.mockImplementationOnce(throwBrokenPipe);
    shell.stdout.write("__ZENSHI_WARM_BOOT_READY__\n");
    expect(await result).toMatchObject({ isError: true, content: expect.stringContaining("write EPIPE") });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("reports a closed pipe between boot and dispatch without waiting for timeout", async () => {
    const shell = new Shell();
    const result = run();
    const boot = await shell.frame();
    boot.done?.();
    shell.stdin.destroy();
    shell.stdout.write("__ZENSHI_WARM_BOOT_READY__\n");
    expect(await result).toMatchObject({
      isError: true,
      content: expect.stringContaining("stdin"),
      metadata: { timedOut: false },
    });
    expect(shell.stdin.write).toHaveBeenCalledTimes(1);
  });

  it("does not apply a previous command's delayed write callback to the current job", async () => {
    const shell = new Shell();
    const first = run();
    const previous = await shell.dispatch();
    shell.complete(previous.data);
    expect((await first).isError).toBe(false);
    const second = run();
    const next = await shell.frame();
    previous.done?.(brokenPipe());
    next.done?.();
    shell.complete(next.data);
    expect(await second).toMatchObject({ isError: false, content: "ok" });
  });

  it("retires an idle worker on a delayed stream error", async () => {
    const shell = new Shell();
    const first = run();
    const previous = await shell.dispatch();
    previous.done?.();
    shell.complete(previous.data);
    expect((await first).isError).toBe(false);
    shell.stdin.emit("error", brokenPipe());
    const replacement = new Shell();
    const second = run();
    const next = await replacement.dispatch();
    next.done?.();
    replacement.complete(next.data);
    expect((await second).isError).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("settles the original error if cleanup cannot kill the child and close never arrives", async () => {
    const shell = new Shell();
    shell.kill.mockImplementationOnce(() => {
      throw new Error("kill failed");
    });
    const result = run();
    const frame = await shell.dispatch();
    frame.done?.(brokenPipe());
    shell.stdin.emit("error", brokenPipe());
    expect(await result).toMatchObject({
      isError: true,
      content: expect.stringContaining("write EPIPE"),
      metadata: { timedOut: false, exitCode: -1 },
    });
    expect(shell.kill).toHaveBeenCalledTimes(1);
  });

  it("reports an early clean exit even if stdin errors arrive after close", async () => {
    const shell = new Shell();
    const result = run();
    const boot = await shell.frame();
    shell.stdout.write("startup diagnostic");
    shell.emit("close", 0, null);
    boot.done?.(brokenPipe());
    shell.stdin.emit("error", brokenPipe());
    expect(await result).toMatchObject({
      isError: true,
      content: expect.stringContaining("startup diagnostic"),
      metadata: { exitCode: -1, timedOut: false },
    });
    expect(shell.stdin.write).toHaveBeenCalledTimes(1);
  });

  it.each(["abort", "timeout"])("keeps %s when cleanup emits EPIPE and trailing markers", async (reason) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const shell = new Shell();
    const controller = new AbortController();
    const result = run(controller.signal);
    const frame = await shell.dispatch();
    if (reason === "abort") controller.abort();
    else vi.advanceTimersByTime(2000);
    shell.stdin.emit("error", brokenPipe());
    frame.done?.(brokenPipe());
    shell.complete(frame.data);
    expect(await result).toMatchObject({
      isError: true,
      metadata: { aborted: reason === "abort", timedOut: reason === "timeout" },
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
