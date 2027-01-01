import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuxPane } from "../src/renderer/components/aux-pane/AuxPane.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { resolveVisibleSubagents } from "../src/renderer/lib/subagent-scope.js";
import type { SubagentItem } from "../src/shared/contracts.js";

function agent(parentSessionId: string, name: string, tokens: number): SubagentItem {
  return {
    id: name,
    parentSessionId,
    name,
    role: "Reviewer",
    status: "done",
    model: "test",
    tokenUsage: {
      inputTokens: tokens, outputTokens: 0, totalTokens: tokens, cacheReadTokens: 0, cacheWriteTokens: 0,
    },
    startedAt: 1000,
    completedAt: 2000,
    summary: "Complete",
  };
}

const agents = [agent("sess-a", "alpha-worker", 71), agent("sess-b", "beta-worker", 95)];
const titles = new Map([["sess-a", "Review notes"], ["sess-b", "Plan release"]]);

function renderPane(activeSessionId: string | null, shared?: boolean, sessionTitles = titles) {
  return renderToStaticMarkup(
    <I18nProvider mode="zh-CN">
      <AuxPane
        open
        activeTab="subagents"
        activeSessionId={activeSessionId}
        onTabChange={() => {}}
        onClose={() => {}}
        swarm={{ active: false, goal: "", updatedAt: 0, threads: [], members: [], messages: [], screenshots: [] }}
        subagents={resolveVisibleSubagents(agents, activeSessionId, shared)}
        subagentSessionTitles={sessionTitles}
        shareAgentsAcrossSessions={shared}
        tasks={[]}
        artifacts={[]}
        gitStatus={{ cwd: "D:/repo", branch: "main", ahead: 0, behind: 0, files: [], updatedAt: 0 }}
        terminals={[]}
      />
    </I18nProvider>,
  );
}

describe("#121 subagent panel scope", () => {
  it("follows the active session, including empty and missing sessions, by default", () => {
    const first = renderPane("sess-a");
    expect(first).toContain("alpha-worker");
    expect(first).toContain(">Review notes</span>");
    expect(first).toContain('title="sess-a"');
    expect(first).not.toContain("会话 sess-a");
    expect(first).not.toContain("beta-worker");
    expect(first).not.toContain("Plan release");
    expect(first).not.toContain("跨会话共享");
    const second = renderPane("sess-b", false);
    expect(second).toContain("beta-worker");
    expect(second).toContain("Plan release");
    expect(second).not.toContain("alpha-worker");
    expect(second).not.toContain("Review notes");
    for (const empty of [renderPane("new"), renderPane(null)]) {
      expect(empty).not.toContain("alpha-worker");
      expect(empty).not.toContain("beta-worker");
    }
  });

  it("marks explicitly shared groups, shows aggregate totals, and falls back to the ID", () => {
    const shared = renderPane("sess-b", true, new Map([["sess-a", "Review notes"], ["sess-b", " "]]));
    expect(shared).toContain("跨会话共享");
    expect(shared).toContain("Review notes");
    expect(shared).toContain("会话 sess-b");
    expect(shared).toContain("alpha-worker");
    expect(shared).toContain("beta-worker");
    expect(shared).toContain(">166</div>");
    expect(renderPane("sess-a", false)).toContain(">71</div>");
    expect(renderPane("sess-b", false)).toContain(">95</div>");
  });
});
