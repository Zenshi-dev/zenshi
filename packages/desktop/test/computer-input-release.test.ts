import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerController } from "../src/main/computer-controller.js";
import type { ComputerActionRequest, ComputerPlatform } from "../src/shared/computer-types.js";

// Stop and release tests must never reach the OS, including in the cancellation path.
vi.mock("node:child_process", () => ({ execFile: vi.fn(), spawn: vi.fn() }));
const run = vi.mocked(execFile);
const dirs: string[] = [];
afterEach(() => {
  run.mockReset();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Interrupted native input", () => {
  const cases: Array<[ComputerPlatform, ComputerActionRequest, string | string[]]> = [
    ["win32", { action: "drag", from_x: 1, from_y: 4, to_x: 2, to_y: 9 }, "4"],
    ["win32", { action: "click", x: 1, y: 4, mouse_button: "right" }, "16"],
    ["win32", { action: "press_key", key: "Control+c" }, "67,17"],
    ["linux", { action: "drag", from_x: 1, from_y: 4, to_x: 2, to_y: 9 }, ["mouseup", "1"]],
    ["linux", { action: "press_key", key: "Control+c" }, ["keyup", "Control+c"]],
  ];
  it.each(cases)("releases only the owned %s input for %j independently of its aborted signal", async (platform, request, expected) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-stop-"));
    dirs.push(dir);
    const controller = new ComputerController({ configPath: path.join(dir, "settings.json"), platform });
    controller.updateSettings({ enabled: true, alwaysAllowedAppIds: ["editor"] });
    controller.beginTurn("s", "one");
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    let releasing!: () => void;
    const cleanup = new Promise<void>((resolve) => { releasing = resolve; });
    let finishRelease!: () => void;
    run.mockImplementation(((_file: string, _args: string[], options: { signal?: AbortSignal }, callback: (err: Error | null, output: string) => void) => {
      if (run.mock.calls.length === 1) {
        options.signal!.addEventListener("abort", () => callback(new Error("aborted"), ""), { once: true });
        started();
      } else if (run.mock.calls.length === 2) {
        finishRelease = () => callback(null, "ok");
        releasing();
      } else callback(null, "ok");
    }) as typeof execFile);
    const result = controller.executeAction({ ...request, app: "editor", sessionId: "s", turnId: "one" });
    await running;
    controller.stop("s");
    await cleanup;
    expect(controller.getSnapshot()).toMatchObject({ active: false, busy: false, overlay: { phase: "stopped" } });
    const [, args, options] = run.mock.calls[1]!;
    expect(options).not.toHaveProperty("signal");
    if (typeof expected === "string") {
      const key = request.action === "press_key" ? "ZENSHI_CU_KEYS_UP" : "ZENSHI_CU_BUTTON_UP";
      expect(options).toMatchObject({ env: { [key]: expected }, timeout: 4000 });
    } else expect(args).toEqual(expected);
    controller.beginTurn("s", "two");
    const next = controller.executeAction({ ...request, app: "editor", sessionId: "s", turnId: "two" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(run).toHaveBeenCalledTimes(2);
    finishRelease();
    expect((await result).ok).toBe(false);
    expect((await next).ok).toBe(true);
    expect(run).toHaveBeenCalledTimes(3);
    controller.dispose();
  });
});
