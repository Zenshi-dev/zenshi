import fsp from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path, { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { SwarmRuntime } from "../../../bundles/swarm/src/coordinator.js";
import {
  SwarmEditModelsModal,
  SwarmTab,
  isInternalRoutingGroupId,
  resolveSwarmMemberEffectiveModel,
} from "../src/renderer/components/aux-pane/SwarmTab.js";
import { PluginsView } from "../src/renderer/components/sidebar/PluginsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type {
  ModelEndpointConfig,
  PluginCatalogItem,
  SwarmOverviewSnapshot,
} from "../src/shared/contracts.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "zenshi-issue-109-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

function makeEndpoints(): readonly ModelEndpointConfig[] {
  return [
    {
      id: "ep-sol",
      label: "Primary Sol",
      providerLabel: "Relay One",
      dialect: "openai-responses",
      baseUrl: "https://relay-one.example/v1",
      model: "gpt-6.2-sol",
      tier: "flagship",
      billing: "payg",
      priority: 1,
      weight: 10,
      enabled: true,
      health: "healthy",
    },
    {
      id: "ep-alpha",
      label: "Fast Alpha",
      providerLabel: "Relay Two",
      dialect: "openai-chat",
      baseUrl: "https://relay-two.example/v1",
      model: "gpt-alpha-mini",
      tier: "fast",
      billing: "payg",
      priority: 2,
      weight: 10,
      enabled: true,
      health: "healthy",
    },
  ];
}

function makeSwarm(overrides?: Partial<SwarmOverviewSnapshot>): SwarmOverviewSnapshot {
  return {
    active: true,
    goal: "Coordinate verification pass",
    updatedAt: 1_700_000_000_000,
    threads: [],
    messages: [],
    screenshots: [],
    members: [
      {
        name: "coordinator",
        role: "coordinator",
        model: "inherit",
        state: "working",
        workspaceMode: "inherit",
        lastSeenAt: 1_700_000_000_000,
      },
      {
        name: "worker-1",
        role: "worker",
        model: "group/g-my9t9ksh",
        state: "waiting",
        workspaceMode: "inherit",
        lastSeenAt: 1_700_000_000_000,
      },
      {
        name: "worker-2",
        role: "worker",
        model: "model/ep-alpha",
        state: "stopped",
        workspaceMode: "share",
        branch: "swarm/worker-2",
        lastSeenAt: 1_700_000_000_000,
      },
    ],
    ...overrides,
  };
}

describe("Issue #106: Swarm member effective model badge resolution", () => {
  it("never exposes internal routing group IDs or stale inherit when an explicit model is active", () => {
    const endpoints = makeEndpoints();

    expect(isInternalRoutingGroupId("group/g-my9t9ksh")).toBe(true);
    expect(isInternalRoutingGroupId("model/ep-sol")).toBe(false);

    expect(
      resolveSwarmMemberEffectiveModel("inherit", "model/ep-sol", endpoints, true),
    ).toEqual({
      label: "gpt-6.2-sol",
      raw: "model/ep-sol",
      isInherited: true,
      isInternalGroup: false,
    });

    expect(
      resolveSwarmMemberEffectiveModel("group/g-my9t9ksh", "model/ep-sol", endpoints, true),
    ).toEqual({
      label: "gpt-6.2-sol",
      raw: "model/ep-sol",
      isInherited: true,
      isInternalGroup: true,
    });

    expect(
      resolveSwarmMemberEffectiveModel("group/g-my9t9ksh", undefined, endpoints, true),
    ).toEqual({
      label: "跟随主对话",
      raw: "group/g-my9t9ksh",
      isInherited: true,
      isInternalGroup: true,
    });

    expect(
      resolveSwarmMemberEffectiveModel("model/ep-alpha", "model/ep-sol", endpoints, true),
    ).toEqual({
      label: "gpt-alpha-mini",
      raw: "model/ep-alpha",
      isInherited: false,
      isInternalGroup: false,
    });
  });

  it("renders resolved model labels on SwarmTab member rows without raw group/g-xxx IDs", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SwarmTab
          swarm={makeSwarm()}
          endpoints={makeEndpoints()}
          activeSwarmModel="model/ep-sol"
          onUpdateSwarmModel={() => {}}
        />
      </I18nProvider>,
    );

    const modelCoordMatch = /data-testid="swarm-member-model-coordinator"[^>]*>([^<]+)</.exec(html);
    const modelWorker1Match = /data-testid="swarm-member-model-worker-1"[^>]*>([^<]+)</.exec(html);
    const modelWorker2Match = /data-testid="swarm-member-model-worker-2"[^>]*>([^<]+)</.exec(html);

    expect(modelCoordMatch?.[1]).toBe("gpt-6.2-sol");
    expect(modelWorker1Match?.[1]).toBe("gpt-6.2-sol");
    expect(modelWorker2Match?.[1]).toBe("gpt-alpha-mini");
    expect(html).not.toContain("group/g-my9t9ksh");
  });
});

describe("Issue #109: Swarm 3-button action bar & batch model editor modal", () => {
  it("renders 3-button toolbar alongside concurrency badge and disables pause/resume when unwired", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SwarmTab
          swarm={makeSwarm()}
          endpoints={makeEndpoints()}
          activeSwarmModel="model/ep-sol"
          maxParallelWorkers={4}
          onUpdateSwarmModel={() => {}}
        />
      </I18nProvider>,
    );

    expect(html).toContain('data-testid="swarm-concurrency-badge"');
    expect(html).toContain("上限 4");
    expect(html).toContain('data-testid="swarm-action-bar"');
    expect(html).toContain('data-testid="swarm-edit-models-button"');
    expect(html).toContain("编辑成员模型");
    expect(html).toContain('data-testid="swarm-pause-button"');
    expect(html).toContain("暂停蜂群");
    expect(html).toContain('data-testid="swarm-resume-button"');
    expect(html).toContain("恢复蜂群 (1)");
    expect(html).not.toContain("<select");
  });

  it("renders SwarmEditModelsModal with bulk controls, member rows, pause hint, and zero native selects", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SwarmEditModelsModal
          members={makeSwarm().members}
          endpoints={makeEndpoints()}
          activeSwarmModel="model/ep-sol"
          isPaused={false}
          isZh={true}
          stateLabel={(state) =>
            state === "working" ? "工作中" : state === "waiting" ? "等待中" : "已暂停"
          }
          onSave={() => {}}
          onClose={() => {}}
        />
      </I18nProvider>,
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('data-testid="swarm-edit-models-modal"');
    expect(html).toContain("编辑成员模型");
    expect(html).toContain("保存后新模型在恢复工作时生效，主对话模型保持独立");
    expect(html).toContain('data-testid="swarm-edit-select-all"');
    expect(html).toContain("选择全部成员");
    expect(html).toContain('data-testid="swarm-bulk-model-trigger"');
    expect(html).toContain('data-testid="swarm-bulk-effort-select"');
    expect(html).toContain('data-testid="swarm-edit-member-row-coordinator"');
    expect(html).toContain('data-testid="swarm-edit-member-row-worker-1"');
    expect(html).toContain('data-testid="swarm-edit-member-row-worker-2"');
    expect(html).toContain('data-testid="swarm-edit-models-save"');
    expect(html).toContain("保存模型");
    expect(html).toContain("运行中成员需暂停蜂群后才能切换模型");
    expect(html).not.toContain("<select");
  });

  it("SwarmRuntime honors defaultModel on inherit/omitted and supports pauseAll, updateMemberModels, and resumeAll", async () => {
    const dir = await makeTempDir();
    const runtime = new SwarmRuntime({
      repoRoot: dir,
      stateDir: path.join(dir, "state"),
      defaultModel: "model/ep-sol",
      availableModels: ["model/ep-sol", "model/ep-alpha"],
    });
    await runtime.init("Batch editor test");

    const [omitted] = await runtime.addMember({
      name: "alpha",
      brief: "No explicit model",
      workspace: "inherit",
    });
    const [inherited] = await runtime.addMember({
      name: "beta",
      brief: "Explicit inherit sentinel",
      workspace: "inherit",
      model: "inherit",
    });
    const [explicit] = await runtime.addMember({
      name: "gamma",
      brief: "Explicit override",
      workspace: "inherit",
      model: "model/ep-alpha",
    });

    expect(omitted?.model).toBe("model/ep-sol");
    expect(inherited?.model).toBe("model/ep-sol");
    expect(explicit?.model).toBe("model/ep-alpha");

    expect(runtime.isPaused()).toBe(false);
    const paused = await runtime.pauseAll("batch model update");
    expect(runtime.isPaused()).toBe(true);
    expect(paused.map((m) => m.name).sort()).toEqual(["alpha", "beta", "gamma"]);
    expect(paused.every((m) => m.state === "stopped")).toBe(true);

    const updated = await runtime.updateMemberModels([
      { name: "alpha", model: "model/ep-alpha", reasoningEffort: "high" },
      { name: "beta", model: "model/ep-sol", reasoningEffort: "medium" },
    ]);
    expect(updated.find((m) => m.name === "alpha")?.model).toBe("model/ep-alpha");
    expect(updated.find((m) => m.name === "alpha")?.reasoningEffort).toBe("high");
    expect(updated.find((m) => m.name === "beta")?.reasoningEffort).toBe("medium");

    const resumed = await runtime.resumeAll("models updated");
    expect(runtime.isPaused()).toBe(false);
    expect(resumed.every((m) => m.state === "waiting")).toBe(true);

    await runtime.killMember("gamma");
    await expect(
      runtime.updateMemberModels([{ name: "gamma", model: "model/ep-sol" }]),
    ).rejects.toThrow(/killed/i);

    await runtime.dispose();
  });
});

describe("PluginsView: community unreviewed badge & quiet auto-discovery guard", () => {
  it("renders '社区 · 未审核' pill on unreviewed github-topic plugins", () => {
    const communityPlugin: PluginCatalogItem = {
      id: "community-demo",
      name: "Demo Topic Extension",
      version: "0.0.0",
      description: "Auto-discovered plugin",
      category: "plugin",
      shelf: "community",
      author: "demo-org",
      installed: false,
      enabled: false,
      verifiedSignature: false,
      source: "registry",
      installSource: "github-topic",
      repository: "https://github.com/demo-org/demo-topic-ext",
    };

    const htmlZh = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <PluginsView
          plugins={[communityPlugin]}
          onTogglePlugin={async () => {}}
          onInstallLocal={async () => {}}
        />
      </I18nProvider>,
    );
    expect(htmlZh).toContain('data-testid="community-unreviewed-badge"');
    expect(htmlZh).toContain("社区 · 未审核");

    const htmlEn = renderToStaticMarkup(
      <I18nProvider mode="en-US">
        <PluginsView
          plugins={[communityPlugin]}
          onTogglePlugin={async () => {}}
          onInstallLocal={async () => {}}
        />
      </I18nProvider>,
    );
    expect(htmlEn).toContain("Community · Unreviewed");
  });

  it("includes once-per-mount auto-sync ref guard and muted discovery error UI", () => {
    const src = readFileSync(
      resolve(__dirname, "../src/renderer/components/sidebar/PluginsView.tsx"),
      "utf8",
    );
    expect(src).toContain("autoSyncedMarketplaceRef = useRef(false)");
    expect(src).toContain('data-testid="community-discovery-error"');
    expect(src).toContain('item.installSource === "github-topic"');
  });
});
