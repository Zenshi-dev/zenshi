import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAgentSession } from "../src/sdk.js";

it("#146 /compact forwards cancellation to the pinned request without saving a draft or using an auxiliary model", async () => {
  const root = mkdtempSync(join(tmpdir(), "zenshi-compact-"));
  const parent = new AbortController();
  const hosts: string[] = [];
  let upstream: AbortSignal | null | undefined;
  const handle = await createAgentSession({
    cwd: root, homeDir: root, autoMemory: false, enableLocalPlugins: false,
    enableMcpTools: false, enableLifecycleHooks: false, enableSkills: false,
    model: "model/pinned", auxiliaryEndpointId: "aux", retryPolicy: { mode: "infinite" },
    endpoints: ["pinned", "aux"].map((id) => ({
      id, model: "test", dialect: "openai-chat" as const, baseUrl: `https://${id}.test/v1`,
    })),
    fetch: async (url, init) => {
      hosts.push(new URL(String(url)).hostname);
      upstream = init?.signal;
      parent.abort();
      return Response.json({ choices: [{ message: { content: "late draft" }, finish_reason: "stop" }] });
    },
  });
  try {
    await handle.session.appendMessage({ role: "user", content: [{ type: "text", text: "Preserve this task" }] });
    const raw = handle.session.getBranch();
    await expect(handle.prompt("/compact pending tasks", { signal: parent.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(hosts).toEqual(["pinned.test"]);
    expect(upstream?.aborted).toBe(true);
    expect(handle.session.getBranch()).toEqual(raw);
  } finally {
    await handle.close();
    rmSync(root, { recursive: true, force: true });
  }
});
