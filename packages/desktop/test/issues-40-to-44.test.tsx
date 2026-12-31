import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ChatCanvas,
  resolveInlineMediaTarget,
} from "../src/renderer/components/chat/ChatCanvas.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

describe("Issues #40–#44 desktop regressions", () => {
  it("#41 & #43: desktop main sets Windows AppUserModelId, wires notification click focusSession, and installs native editing context menu", () => {
    const mainSrc = readFileSync(resolve(__dirname, "../src/main/index.ts"), "utf8");
    expect(mainSrc).toContain('app.setAppUserModelId("dev.zenshi.desktop")');
    expect(mainSrc).toContain('notif.once("click"');
    expect(mainSrc).toContain('type: "app:focusSession"');
    expect(mainSrc).toContain("installNativeContextMenu");
    expect(mainSrc).toContain('wc.on("context-menu"');
    expect(mainSrc).toContain("replaceMisspelling");
    expect(mainSrc).toContain("copyImageAt");
  });

  it("#44: resolves local absolute and relative images/APNG/WebP/videos into zenshi-media:// and renders them inline in ChatCanvas", () => {
    const absImg = resolveInlineMediaTarget("E:/UE5Project/Saved/Grotto-flight.png");
    expect(absImg).toEqual({
      mediaKind: "image",
      url: "zenshi-media://local/file?path=E%3A%2FUE5Project%2FSaved%2FGrotto-flight.png",
      filePath: "E:/UE5Project/Saved/Grotto-flight.png",
    });

    const relVid = resolveInlineMediaTarget("Saved/NavLab/flight.mp4", "E:\\UE5Project");
    expect(relVid?.mediaKind).toBe("video");
    expect(relVid?.url).toContain("zenshi-media://local/file?path=");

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
              id: "sess-iss44",
              projectId: "proj-1",
              title: "UE5 Recording",
              cwd: "E:\\UE5Project",
              model: "gpt-5.4",
              groupId: "group/default",
              reasoningEffort: "high",
              status: "idle",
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
              { id: "u1", parentId: null, role: "user", content: "Show recording", createdAt: now - 2000 },
              {
                id: "a1",
                parentId: "u1",
                role: "assistant",
                content: [
                  "Here is the in-engine capture:",
                  "",
                  "![千人飞行动图](E:/UE5Project/Saved/Grotto-flight.png)",
                  "",
                  "[点击观看实录视频](Saved/NavLab/flight.mp4)",
                ].join("\n"),
                createdAt: now - 1000,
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

    expect(html).toContain("chat-inline-image");
    expect(html).toContain("chat-inline-video");
    expect(html).toContain("zenshi-media://local/file?path=");
    expect(html).toContain("<video");
  });
});
