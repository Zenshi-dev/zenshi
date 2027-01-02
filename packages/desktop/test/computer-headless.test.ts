import { expect, it, vi } from "vitest";
import { ComputerController } from "../src/main/computer-controller.js";

// An attempted Electron load must be observable even when the binary is already installed.
const loadElectron = vi.hoisted(() => vi.fn());
vi.mock("node:module", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:module")>();
  return {
    ...actual,
    createRequire: (url: string | URL) => (id: string) => id === "electron"
      ? loadElectron() : actual.createRequire(url)(id),
  };
});

it("shuts down a headless controller without invoking the Electron installer", () => {
  const controller = new ComputerController({ configPath: "unused-test-config.json" });
  controller.dispose();
  expect(loadElectron).not.toHaveBeenCalled();
});
