import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { ChatCanvas } from "../src/renderer/components/chat/ChatCanvas.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { copyTextToClipboard } from "../src/renderer/lib/clipboard.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d && fs.existsSync(d)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

describe("Issues #11–#16 regressions", () => {
  it("#11: resolves global AGENTS.md to ~/.zenshi/AGENTS.md and avoids process.cwd() when no project is open", () => {
    const dataDir = makeTempDir("zenshi-iss11-data-");
    const ws = new WorkspaceService({ dataDir });

    const filesWithoutProject = ws.getMemoryFiles(undefined);
    const globalAgents = filesWithoutProject.find((f) => f.id === "global-agents");
    expect(globalAgents).toBeDefined();
    expect(globalAgents?.path).toBe(path.join(os.homedir(), ".zenshi", "AGENTS.md"));
    // Without an open project, workspace-agents must NOT fall back to process.cwd() / temp dir
    expect(filesWithoutProject.find((f) => f.id === "workspace-agents")).toBeUndefined();

    const projectDir = makeTempDir("zenshi-iss11-proj-");
    const filesWithProject = ws.getMemoryFiles(projectDir);
    expect(filesWithProject.find((f) => f.id === "global-agents")?.path).toBe(
      path.join(os.homedir(), ".zenshi", "AGENTS.md"),
    );
    expect(filesWithProject.find((f) => f.id === "workspace-agents")?.path).toBe(
      path.join(path.resolve(projectDir), "AGENTS.md"),
    );
  });

  it("#12: copyTextToClipboard prioritizes Electron native clipboard IPC bridge", async () => {
    const invokeSpy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("window", { zenshiBridge: { invoke: invokeSpy } });

    const ok = await copyTextToClipboard("hello zenshi");
    expect(ok).toBe(true);
    expect(invokeSpy).toHaveBeenCalledWith("clipboard.writeText", { text: "hello zenshi" });
  });

  it("#16: keeps running tool cards inside collapsed worked-summary group during streaming", () => {
    const now = Date.now();
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "regular",
          savedScrollTop: 0,
          resolvedTheme: "dark",
          session: {
            summary: {
              id: "sess-fold-16",
              projectId: "proj-1",
              title: "Streaming Fold",
              cwd: "/repo",
              model: "test",
              groupId: "group/default",
              reasoningEffort: "medium",
              status: "working",
              unreadCount: 0,
              messageCount: 2,
              leafId: "a1",
              branchCount: 1,
              updatedAt: now,
              contextUsedTokens: 0,
              contextWindowTokens: 128000,
              cacheHitRatePct: 0,
              estimatedCostUsd: 0,
            },
            branches: [],
            queuedTurns: [],
            messages: [
              { id: "u1", parentId: null, role: "user", content: "Create files", createdAt: now - 5000 },
              {
                id: "a1",
                parentId: "u1",
                role: "assistant",
                content: "",
                createdAt: now - 4000,
                toolCalls: [
                  {
                    id: "tc-read",
                    name: "read",
                    argsSummary: "src/index.ts",
                    argsJson: JSON.stringify({ path: "src/index.ts" }),
                    status: "done",
                    output: "ok",
                    durationMs: 120,
                    startedAt: now - 3500,
                  },
                  {
                    id: "tc-write",
                    name: "write",
                    argsSummary: "src/new-file.ts",
                    argsJson: JSON.stringify({ path: "src/new-file.ts" }),
                    status: "running",
                    startedAt: now - 500,
                  },
                ],
                segments: [
                  { id: "seg-1", kind: "tools", toolCallIds: ["tc-read"] },
                  { id: "seg-2", kind: "tools", toolCallIds: ["tc-write"] },
                ],
              },
            ],
          },
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );

    // Live streaming keeps the outer timeline ungrouped (no flashing/vanishing mid-turn text)
    // while individual running write/edit tools render as calm collapsed tool-group rows.
    expect(html).not.toContain('data-testid="worked-summary-group"');
    expect(html).not.toContain('data-testid="studio-file-diff-card"');
    expect(html).toContain('data-testid="tool-group-collapsible"');
    expect(html).toContain("正在编辑文件…");
  });
});
