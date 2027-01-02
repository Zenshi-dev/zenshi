import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ArtifactCardStack,
  CodeBlockView,
  CompactionStepRow,
  ReconnectingStatusLine,
} from "../src/renderer/components/chat/ChatCanvas.js";
import { MemoryWorkspaceSwitcher } from "../src/renderer/components/settings/SettingsView.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { ArtifactSummary, ProjectWorkspace } from "../src/shared/contracts.js";

function makeArtifact(index: number, overrides: Partial<ArtifactSummary> = {}): ArtifactSummary {
  const ext = overrides.kind === "html" ? "html" : "ts";
  return {
    id: overrides.id ?? `art-${index}`,
    title: overrides.title ?? `module-${index}.${ext}`,
    kind: overrides.kind ?? "code",
    language: overrides.language ?? ext,
    path: overrides.path ?? `D:\\Work\\module-${index}.${ext}`,
    content: overrides.content ?? `// artifact ${index}\n`,
    updatedAt: overrides.updatedAt ?? 1000 + index,
  };
}

describe("Issues #82, #83, #84, #86, #87 and Sidebar terminology regressions", () => {
  it("#82 CompactionStepRow renders calm muted cancelled and error states without shimmer or spinner", () => {
    const cancelledZh = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <CompactionStepRow compaction={{ status: "cancelled", reason: "manual" }} />
      </I18nProvider>,
    );
    expect(cancelledZh).toContain('data-status="cancelled"');
    expect(cancelledZh).toContain("压缩已中止");
    expect(cancelledZh).not.toContain("zenshi-shimmer-text");
    expect(cancelledZh).not.toContain("animate-spin");

    const errorZh = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <CompactionStepRow compaction={{ status: "error", reason: "auto" }} />
      </I18nProvider>,
    );
    expect(errorZh).toContain('data-status="error"');
    expect(errorZh).toContain("压缩未完成");
    expect(errorZh).not.toContain("zenshi-shimmer-text");
    expect(errorZh).not.toContain("animate-spin");

    const cancelledEn = renderToStaticMarkup(
      <I18nProvider mode="en">
        <CompactionStepRow compaction={{ status: "cancelled" }} />
      </I18nProvider>,
    );
    expect(cancelledEn).toContain("Compaction canceled");

    const errorEn = renderToStaticMarkup(
      <I18nProvider mode="en">
        <CompactionStepRow compaction={{ status: "error" }} />
      </I18nProvider>,
    );
    expect(errorEn).toContain("Compaction failed");
  });

  it("#83 ReconnectingStatusLine deduplicates transient_retry_2:TTFT_TIMEOUT against errorCode", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ReconnectingStatusLine
          notice={{
            attempt: 2,
            maxAttempts: 5,
            errorCode: "TTFT_TIMEOUT",
            reason: "transient_retry_2:TTFT_TIMEOUT",
            retryDelayMs: 5000,
            receivedAt: Date.now(),
          }}
        />
      </I18nProvider>,
    );
    expect(html).toContain("TTFT_TIMEOUT");
    expect(html).not.toContain("2:TTFT_TIMEOUT");
    expect(html).not.toContain("TTFT_TIMEOUT TTFT_TIMEOUT");

    const underscoreHtml = renderToStaticMarkup(
      <I18nProvider mode="en">
        <ReconnectingStatusLine
          notice={{
            attempt: 12,
            maxAttempts: 0,
            infinite: true,
            statusCode: 429,
            errorCode: "rate_limit",
            reason: "transient_retry_12_rate_limit",
          }}
        />
      </I18nProvider>,
    );
    expect(underscoreHtml).toContain("HTTP 429 rate_limit");
    expect(underscoreHtml).not.toContain("12_rate_limit");
  });

  it("#84 CodeBlockView sticky header clears conversation-top-fade with top-8 and z-[21]", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="en">
        <CodeBlockView code={"const a = 1;\nconst b = 2;"} language="ts" />
      </I18nProvider>,
    );
    expect(html).toContain('data-testid="code-block-header"');
    expect(html).toContain("sticky top-8 z-[21]");
    expect(html).toContain("bg-zenshi-card");
    expect(html).not.toContain("sticky top-0 z-10");
  });

  it("#86 ArtifactCardStack renders single ResourceCard and stacks 12 artifacts to 5 visible rows with toggle", () => {
    const singleHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ArtifactCardStack
          artifacts={[
            makeArtifact(1, {
              title: "dashboard.html",
              kind: "html",
              path: "D:\\Work\\dashboard.html",
            }),
          ]}
          onOpen={() => {}}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalUrl={() => {}}
        />
      </I18nProvider>,
    );
    expect(singleHtml).toContain('data-testid="resource-card"');
    expect(singleHtml).not.toContain('data-testid="file-card-stack"');
    expect(singleHtml).toContain("dashboard.html");
    expect(singleHtml).toContain('title="预览 · 网页"');
    expect(singleHtml).toContain('title="Work/dashboard.html"');
    expect(singleHtml).not.toContain("网页 · .html");
    expect(singleHtml).toContain('data-testid="resource-card-menu-btn"');

    const twelve = Array.from({ length: 12 }, (_, idx) => makeArtifact(idx + 1));
    const stackZh = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ArtifactCardStack artifacts={twelve} onOpen={() => {}} />
      </I18nProvider>,
    );
    expect(stackZh).toContain('role="group"');
    expect(stackZh).toContain('data-testid="file-card-stack"');
    const rowMatches = stackZh.match(/data-testid="file-card-stack-row"/g) ?? [];
    expect(rowMatches).toHaveLength(5);
    expect(stackZh).toContain('data-testid="file-card-stack-toggle"');
    expect(stackZh).toContain("还有 7 个文件");
    expect(stackZh).toContain("module-5.ts");
    expect(stackZh).not.toContain("module-6.ts");

    const stackEn = renderToStaticMarkup(
      <I18nProvider mode="en">
        <ArtifactCardStack artifacts={twelve} onOpen={() => {}} />
      </I18nProvider>,
    );
    expect(stackEn).toContain("7 more files");
  });

  it("#87 MemoryWorkspaceSwitcher uses custom themed button popover and design-tokens.css styles select/option", () => {
    const projects: readonly ProjectWorkspace[] = [
      {
        id: "p-1",
        name: "Alpha",
        path: "D:\\Work\\alpha",
        createdAt: 1,
        updatedAt: 2,
      },
      {
        id: "p-2",
        name: "Beta",
        path: "D:\\Work\\beta",
        createdAt: 3,
        updatedAt: 4,
      },
    ];
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <MemoryWorkspaceSwitcher
          projects={projects}
          value="p-1"
          ariaLabel="切换记忆所属项目"
          onChange={() => {}}
        />
      </I18nProvider>,
    );
    expect(html).toContain('<button');
    expect(html).toContain('data-testid="memory-workspace-switcher"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('data-testid="memory-workspace-switcher-popover"');
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
    expect(html).not.toContain("<select");

    const tokensCss = readFileSync(
      resolve(__dirname, "../src/renderer/styles/design-tokens.css"),
      "utf8",
    );
    expect(tokensCss).toMatch(/select,\s*option\s*\{[^}]*background-color:\s*var\(--zenshi-card\);[^}]*color:\s*var\(--zenshi-fg\);/s);
  });

  it("Sidebar renders 项目 instead of 工作区 in zh-CN project grouping", () => {
    const projects: readonly ProjectWorkspace[] = [
      {
        id: "p-1",
        name: "Zenshi",
        path: "D:\\Zenshi",
        createdAt: 1,
        updatedAt: 2,
      },
    ];
    const prevWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) =>
            key === "zenshi.sidebar.viewPrefs.v1" ? JSON.stringify({ groupBy: "project" }) : null,
          setItem: () => {},
          removeItem: () => {},
        },
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    let html = "";
    try {
      html = renderToStaticMarkup(
        <I18nProvider mode="zh-CN">
          <Sidebar
            open={true}
            widthPx={260}
            projects={projects}
            activeProjectId="p-1"
            sessions={[]}
            activeSessionId={null}
            activeSection="chat"
            activeRoutingGroupLabel="Default"
            scheduledTasksCount={0}
            enabledPluginsCount={0}
            threadDraftIds={new Set()}
            onNewConversation={() => {}}
            onSelectProject={() => {}}
            onOpenProjectPath={() => {}}
            onCreateProject={() => {}}
            onSelectSession={() => {}}
            onSelectSection={() => {}}
            onOpenSettingsTab={() => {}}
          />
        </I18nProvider>,
      );
      expect(html).toContain(">项目<");
      expect(html).toContain("新建项目");
      expect(html).toContain("项目操作");
      expect(html).not.toContain(">工作区<");
      expect(html).not.toContain("工作区操作");

      const emptyHtml = renderToStaticMarkup(
        <I18nProvider mode="zh-CN">
          <Sidebar
            open={true}
            widthPx={260}
            projects={[]}
            activeProjectId={null}
            sessions={[]}
            activeSessionId={null}
            activeSection="chat"
            activeRoutingGroupLabel="Default"
            scheduledTasksCount={0}
            enabledPluginsCount={0}
            threadDraftIds={new Set()}
            onNewConversation={() => {}}
            onSelectProject={() => {}}
            onOpenProjectPath={() => {}}
            onCreateProject={() => {}}
            onSelectSession={() => {}}
            onSelectSection={() => {}}
            onOpenSettingsTab={() => {}}
          />
        </I18nProvider>,
      );
      expect(emptyHtml).toContain("打开项目");
      expect(emptyHtml).not.toContain("打开工作区");
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          value: prevWindow,
        });
      }
    }
  });
});
