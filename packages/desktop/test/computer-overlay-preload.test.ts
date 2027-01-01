import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ on: vi.fn(), send: vi.fn() }));
vi.mock("electron", () => ({ ipcRenderer: ipc }));

afterEach(() => vi.unstubAllGlobals());

it("uses text-only HUD updates and sends Stop only for a trusted button activation", async () => {
  const events = new EventEmitter();
  const stop = Object.assign(new EventEmitter(), {
    setAttribute: vi.fn(), removeAttribute: vi.fn(), addEventListener: events.on.bind(events),
  });
  const label = { textContent: "" };
  const detail = { textContent: "" };
  const esc = { hidden: false };
  const elements = new Map<string, unknown>([
    ["stop", stop], ["label", label], ["detail", detail], ["stop-label", {}], ["esc", esc],
  ]);
  vi.stubGlobal("window", { addEventListener: events.once.bind(events) });
  vi.stubGlobal("document", {
    getElementById: (id: string) => elements.get(id), documentElement: {},
    body: { dataset: {}, style: { setProperty: vi.fn() } },
  });
  await import("../src/preload/computer-overlay.js");
  events.emit("DOMContentLoaded");
  expect(ipc.on.mock.calls[0]![0]).toBe("computer-hud:frame");
  const render = ipc.on.mock.calls[0]![1];
  render({}, 7, {
    lang: "en", phase: "waiting", animate: false, accent: "#ffffff",
    label: "Awaiting approval", detail: "<b>Notes</b>", esc: "", stop: "Stop now", stopTitle: "Stop now",
  });
  expect(esc.hidden).toBe(true);
  expect(stop.removeAttribute).toHaveBeenCalledWith("aria-keyshortcuts");
  expect(label.textContent).toBe("Awaiting approval");
  expect(detail.textContent).toBe("<b>Notes</b>");
  expect(ipc.send).toHaveBeenCalledWith("computer-hud:rendered", 7);
  events.emit("click", { isTrusted: false });
  expect(ipc.send).toHaveBeenCalledOnce();
  events.emit("click", { isTrusted: true });
  expect(ipc.send).toHaveBeenLastCalledWith("computer-hud:stop");
});
