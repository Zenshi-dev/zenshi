import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { SwarmRuntime } from "../../../bundles/swarm/src/coordinator.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { buildSwarmMemberUpdates, SwarmEditModelsModal, SwarmTab } from "../src/renderer/components/aux-pane/SwarmTab.js";
import type { SwarmMemberModelUpdate } from "../src/shared/contracts.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

const roots: string[] = [];
async function workspace() {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-member-"));
  roots.push(repoRoot);
  return { repoRoot, stateDir: path.join(repoRoot, ".zenshi", "swarm") };
}
afterEach(async () => {
  for (const dir of roots.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe("#143 member model choices", () => {
  it("#202 shows a frozen worker and an explicit local start action in both languages", () => {
    const swarm = { active: false, paused: true, goal: "Review", updatedAt: 1, pendingCount: 2,
      threads: [], screenshots: [], messages: [], members: [{ name: "review", role: "worker", state: "frozen" as const,
        workspaceMode: "inherit" as const, model: "demo", lastSeenAt: 1, taskSummary: "Inspect" }] };
    for (const mode of ["en-US", "zh-CN"] as const) {
      const html = renderToStaticMarkup(<I18nProvider mode={mode}><SwarmTab swarm={swarm} onResumeSwarm={() => {}} /></I18nProvider>);
      expect(html).toContain(mode === "zh-CN" ? "蜂群快照已冻结" : "Swarm snapshot frozen");
      expect(html).toContain(mode === "zh-CN" ? "在此会话启动" : "Start in this chat");
      expect(html).toContain(mode === "zh-CN" ? "2 项排队中" : "2 queued");
    }
  });

  it("preserves sparse updates in the preview client across refreshes", async () => {
    const client = createDesktopClient();
    try {
      const before = await client.invoke("swarm.getOverview", {});
      const name = before.members[0]!.name;
      const save = (updates: readonly SwarmMemberModelUpdate[]) =>
        client.invoke("swarm.updateMemberModels", { sessionId: "preview", updates });
      await save([{ name, model: "group/g-test", reasoningEffort: "high" }]);
      const updated = await save([{ name, reasoningEffort: "low" }]);
      expect(updated.members[0]).toMatchObject({ model: "group/g-test", modelSource: "fixed", reasoningEffort: "low" });
      await save([{ name, model: null }]);
      const after = await client.invoke("swarm.getOverview", {});
      expect(after.members[0]).toMatchObject({ modelSource: "main", reasoningEffort: "low" });
      expect(after.members.slice(1)).toEqual(before.members.slice(1));
    } finally {
      client.dispose();
    }
  });

  it("restores fixed groups, clears overrides durably and follows the current main pin", async () => {
    let main = "model/primary";
    const opts = { ...await workspace(), defaultModel: "model/team", getMainModel: () => main };
    let runtime = new SwarmRuntime(opts);
    await runtime.init();
    await runtime.updateMemberModels([{ name: "coordinator", model: "group/g-123", reasoningEffort: "high" }]);
    await runtime.dispose();
    runtime = new SwarmRuntime(opts);
    expect(await runtime.getCoordinatorModel()).toEqual({ model: "group/g-123", reasoningEffort: "high" });
    await runtime.updateMemberModels([{ name: "coordinator", reasoningEffort: "none" }]);
    expect(await runtime.getCoordinatorModel()).toEqual({ model: "group/g-123", reasoningEffort: "none" });
    await runtime.updateMemberModels([{ name: "coordinator", model: null }]);
    expect(await runtime.getCoordinatorModel()).toEqual({ model: main, reasoningEffort: "none" });
    await runtime.dispose();
    main = "model/next";
    runtime = new SwarmRuntime(opts);
    expect(await runtime.getCoordinatorModel()).toEqual({ model: main, reasoningEffort: "none" });
    const record = await runtime.roster.getMember("coordinator");
    expect(record).not.toHaveProperty("model");
    expect(record?.modelSource).toBe("main");
    const service = new WorkspaceService({ dataDir: path.join(opts.repoRoot, "data"), defaultWorkspacePath: opts.repoRoot });
    const swarm = service.getSwarmOverview(opts.repoRoot);
    expect(swarm.members[0]).toMatchObject({ model: "inherit", modelSource: "main", reasoningEffort: "none" });
    for (const mode of ["en-US", "zh-CN"] as const) {
      const html = renderToStaticMarkup(<I18nProvider mode={mode}>
        <SwarmTab swarm={swarm} mainModel={main} activeSwarmModel="model/team" />
      </I18nProvider>);
      expect(html).toMatch(/data-testid="swarm-member-model-coordinator"[^>]*>next</);
      const editor = renderToStaticMarkup(<SwarmEditModelsModal members={swarm.members} endpoints={[]}
        isPaused={true} isZh={mode === "zh-CN"} stateLabel={(state) => state} activeSwarmModel="model/team"
        onSave={() => {}} onClose={() => {}} />);
      expect(editor).toContain(mode === "zh-CN" ? "关闭" : "None");
      expect(editor).toContain(mode === "zh-CN" ? "跟随主对话" : "Follow main");
    }
    await runtime.updateMemberModels([{ name: "coordinator", reasoningEffort: null }]);
    expect(await runtime.getCoordinatorModel()).toEqual({ model: main });
    await runtime.dispose();
  });

  it("reconciles a legacy startup copy and keeps unedited selections out of the payload", async () => {
    const opts = await workspace();
    const runtime = new SwarmRuntime({ ...opts, defaultModel: "model/current" });
    await runtime.init();
    await runtime.addMember({ name: "a", brief: "a", model: "group/g-123", reasoningEffort: "max" });
    await runtime.dispose();
    const file = path.join(opts.stateDir, "members.json");
    const roster = JSON.parse(await fs.readFile(file, "utf8"));
    delete roster.members.coordinator.modelSource;
    roster.members.coordinator.model = "model/stale";
    await fs.writeFile(file, JSON.stringify(roster));
    const restored = new SwarmRuntime({ ...opts, defaultModel: "model/current" });
    expect(await restored.getCoordinatorModel()).toEqual({ model: "model/current" });
    const service = new WorkspaceService({ dataDir: path.join(opts.repoRoot, "data"), defaultWorkspacePath: opts.repoRoot });
    const { members } = service.getSwarmOverview(opts.repoRoot);
    const selected = new Set(["coordinator", "a"]);
    expect(buildSwarmMemberUpdates(members, selected, { coordinator: null }, {})).toEqual([{ name: "coordinator", model: null }]);
    expect(buildSwarmMemberUpdates(members, selected, {}, { a: "default" })).toEqual([{ name: "a", reasoningEffort: null }]);
    await expect(restored.updateMemberModels([{ name: "a", model: null }, { name: "missing", model: "model/new" }])).rejects.toThrow(/unknown/i);
    expect(await restored.roster.getMember("a")).toMatchObject({ model: "group/g-123", reasoningEffort: "max" });
    await restored.dispose();
  });

  it("re-reads queued member routes and effort after a slot opens", async () => {
    const opts = await workspace();
    let main = "model/old";
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const seen: unknown[] = [];
    const runtime = new SwarmRuntime({ ...opts, maxConcurrentWorkers: 1, defaultModel: "model/team",
      getMainModel: () => main,
      workerExecutor: async ({ name, model, reasoningEffort }) => {
        if (name === "busy") await gate;
        else seen.push({ name, model, reasoningEffort });
      },
    });
    try {
      await runtime.addMember({ name: "busy", brief: "hold" });
      await runtime.addMember({ name: "a", brief: "wait", model: "model/old", reasoningEffort: "high" });
      await runtime.addMember({ name: "b", brief: "wait" });
      await runtime.updateMemberModels([{ name: "a", model: null }, { name: "b", model: "group/g-456", reasoningEffort: "low" }]);
      main = "model/new";
      release();
      await runtime.waitForAllWorkers();
      expect(seen).toHaveLength(2);
      expect(seen).toContainEqual({ name: "a", model: "model/new", reasoningEffort: "high" });
      expect(seen).toContainEqual({ name: "b", model: "group/g-456", reasoningEffort: "low" });
    } finally {
      release();
      await runtime.dispose();
    }
  });
});
