import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SwarmRuntime } from "../../../bundles/swarm/src/coordinator.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { groupSwarmThreadsAndMembers, SwarmEditModelsModal, SwarmTab } from "../src/renderer/components/aux-pane/SwarmTab.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

it.each(["done", "stall"])("preserves the working roster and model lock after an older [%s]", async (report) => {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-reassignment-"));
  const stateDir = path.join(repoRoot, ".zenshi", "swarm");
  let entered!: () => void;
  const running = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const runtime = new SwarmRuntime({ repoRoot, stateDir, sessionId: "local", workerExecutor: async (ctx) => {
    if (ctx.brief === "first") await ctx.postMessage(`@coordinator [${report}] first`);
    else { entered(); await gate; }
  } });
  try {
    const workspace = new WorkspaceService({ dataDir: path.join(repoRoot, "data"), defaultWorkspacePath: repoRoot });
    await runtime.addMember({ name: "worker", brief: "first" });
    await runtime.waitForAllWorkers();
    await runtime.setCoordinatorState("working");
    expect(groupSwarmThreadsAndMembers(workspace.getSwarmOverview(repoRoot)).counts.working).toBe(1);
    expect((await runtime.queueWork("worker", ["second"], "coordinator", true)).accepted).toBe(1);
    await running;
    const snapshot = workspace.getSwarmOverview(repoRoot);
    expect(snapshot.active).toBe(true);
    expect(snapshot.messages.map((post) => post.kind)).toEqual(["brief", report, "brief"]);
    expect(groupSwarmThreadsAndMembers(snapshot).counts).toMatchObject({ working: 2, totalMembers: 2 });
    expect(snapshot.members.find((m) => m.name === "worker")).toMatchObject({ state: "working", taskSummary: "second" });
    const editor = renderToStaticMarkup(<SwarmEditModelsModal members={snapshot.members} endpoints={[]}
      isPaused={false} isZh={false} stateLabel={(state) => state} onSave={() => {}} onClose={() => {}} />);
    expect(editor).toMatch(/swarm-edit-member-row-worker[^]*?<input[^>]*disabled/);
    await expect(runtime.updateMemberModels([{ name: "worker", reasoningEffort: "high" }])).rejects.toThrow(/actively working/);
    await runtime.setCoordinatorState("waiting");
    expect(groupSwarmThreadsAndMembers(workspace.getSwarmOverview(repoRoot)).counts.working).toBe(1);
    release();
    await runtime.waitForAllWorkers();
    expect(workspace.getSwarmOverview(repoRoot).active).toBe(false);
  } finally {
    release();
    await runtime.dispose();
    await fs.rm(repoRoot, { recursive: true, force: true });
  }
});

it("exposes the actual board count, historical search, Raw pages and paused controls in both locales", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-overview-"));
  try {
    const dir = path.join(root, ".zenshi", "swarm");
    await fs.mkdir(dir, { recursive: true });
    const service = new WorkspaceService({ dataDir: path.join(root, "data"), defaultWorkspacePath: root });
    await fs.writeFile(path.join(dir, "members.json"), JSON.stringify({ members: [{ name: "worker", state: "stopped" }] }));
    const file = path.join(dir, "board.jsonl");
    const rows = Array.from({ length: 400 }, (_, i) => JSON.stringify({ agent: "worker", seq: i + 1, text: `post-${i + 1} ${"🐝".repeat(150)}` }));
    await fs.writeFile(file, `${rows.join("\n")}\n`);
    const before = service.getSwarmOverview(root);
    expect(before.boardTotal).toBe(400);
    expect(before.messages.at(-1)?.seq).toBe(400);
    await fs.appendFile(file, '{"seq":401,"agent":"worker","text":"[done] FINAL-REPORT"}\n{"broken"');
    const snapshot = service.getSwarmOverview(root);
    expect(snapshot.boardTotal).toBe(401);
    expect(snapshot.messages.at(-1)?.seq).toBe(401);
    expect(snapshot.rawFiles?.boardJsonl).toContain("FINAL-REPORT");
    const older = service.readSwarmBoard(root, { before: snapshot.boardBefore });
    expect(older.messages.at(-1)?.seq).toBe(snapshot.messages[0]!.seq - 1);
    expect(older.raw).toContain("post-2 ");
    expect(service.readSwarmBoard(root, { search: "post-1 " }).messages[0]?.seq).toBe(1);
    for (const mode of ["en-US", "zh-CN"] as const) {
      const html = renderToStaticMarkup(<I18nProvider mode={mode}>
        <SwarmTab swarm={{ ...snapshot, paused: true, pendingCount: 3 }} onReadBoard={async () => older}
          onResumeSwarm={() => {}} onDiscardSwarm={() => {}} onPauseSwarm={() => {}} />
      </I18nProvider>);
      expect(html).toContain(mode === "en-US" ? "Swarm paused" : "蜂群已暂停");
      expect(html).toContain(mode === "en-US" ? "Older posts" : "更早消息");
      expect(html).toContain(mode === "en-US" ? "Stop and discard queued work" : "停止并丢弃排队任务");
      expect(html).toContain("(401)");
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
