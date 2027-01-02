import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runPluginCliCommand } from "../src/plugin-cmd.js";
import { createAgentSession } from "../src/sdk.js";

vi.mock("../../plugin-host/dist/index.js", () => import("../../plugin-host/src/index.js"));

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

it.each([false, true])("#132 #133 loads a CLI installation with safe provider metadata (link=%s)", async (linked) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-plugin-test-"));
  roots.push(homeDir);
  vi.spyOn(os, "homedir").mockReturnValue(homeDir);
  const dir = path.join(homeDir, "source", "plugins", "probe");
  fs.mkdirSync(dir, { recursive: true });
  const id = "test.display-labels";
  fs.writeFileSync(path.join(dir, "zenshi-plugin.json"), JSON.stringify({
    schemaVersion: 1, id, name: "Display Labels", version: "1.0.0", apiVersion: "1.0",
    engines: { zenshi: "*" }, kind: "code", entry: "./index.mjs",
  }));
  fs.writeFileSync(path.join(dir, "index.mjs"), `export default {
    activate(ctx) {
      const initial = ctx.providers.list();
      let changes = [];
      ctx.providers.onChange(next => { changes = next });
      ctx.rpc.handle("providers", () => ({ initial, changes, current: ctx.providers.get("one") }));
    }
  };`);
  const args = linked ? ["add", dir, "--link"] : ["import", path.join(homeDir, "source")];
  expect(await runPluginCliCommand(args)).toBe(0);
  const registry = JSON.parse(fs.readFileSync(path.join(homeDir, ".zenshi", "cli-plugins.json"), "utf8"));
  expect(registry[0]).toMatchObject({ id, name: "Display Labels", version: "1.0.0" });
  expect(registry[0].path === dir).toBe(linked);
  const endpoints = ["one", "two"].map((id) => ({
    id, providerLabel: id === "one" ? "  甲  " : "乙", label: "Shared", dialect: "openai-chat" as const,
    model: "shared", baseUrl: "https://gateway.invalid", apiKey: "private", headers: { authorization: "private" },
  }));
  const session = await createAgentSession({ cwd: homeDir, homeDir, endpoints, enableLocalPlugins: true });
  try {
    await session.reconfigureRouter({ endpoints: [{ ...endpoints[0]!, providerLabel: "  " }], groups: [] });
    const result = await session.callPluginRpc(id, "providers");
    expect(result.ok).toBe(true);
    expect(result.result).toMatchObject({
      initial: [{ id: "one", name: "Shared", providerLabel: "甲" }, { id: "two", name: "Shared", providerLabel: "乙" }],
      changes: [{ id: "one", name: "Shared" }], current: { id: "one", name: "Shared" },
    });
    expect(result.result).not.toHaveProperty("current.providerLabel");
    expect(JSON.stringify(result.result)).not.toContain("private");
  } finally { await session.close(); }
});
