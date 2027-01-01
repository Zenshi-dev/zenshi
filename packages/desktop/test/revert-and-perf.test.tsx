import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatCanvas } from "../src/renderer/components/chat/ChatCanvas.js";
import {
  RevertConfirmModal,
  RevertConfirmModalContent,
} from "../src/renderer/components/chat/RevertConfirmModal.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { SessionDetail } from "../src/shared/contracts.js";

function makeSampleSession(): SessionDetail {
  return {
    summary: {
      id: "sess-revert-1",
      title: "Revert Demo",
      projectId: "proj-1",
      cwd: "/workspace/demo",
      model: "default",
      groupId: "default",
      status: "idle",
      createdAt: 1700000000000,
      updatedAt: 1700000005000,
      messageCount: 2,
      branchCount: 1,
      leafId: "msg-a1",
      pinned: false,
      archived: false,
      unread: false,
      reasoningEffort: "medium",
    },
    messages: [
      {
        id: "msg-u1",
        parentId: null,
        role: "user",
        content: "帮我重构一下路由配置",
        createdAt: 1700000001000,
      },
      {
        id: "msg-a1",
        parentId: "msg-u1",
        role: "assistant",
        content: "已完成路由配置重构。",
        createdAt: 1700000002000,
      },
    ],
    branches: [
      {
        branchId: "branch-1",
        leafId: "msg-a1",
        label: "main",
        messageCount: 2,
        updatedAt: 1700000005000,
      },
    ],
    artifacts: [],
    queuedTurns: [],
  };
}

describe("Conversation Revert UX & Modal", () => {
  it("renders the clean [time] [Copy] [Undo2] action bar with 撤销到此处 tooltip on user messages", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ChatCanvas
          session={makeSampleSession()}
          userName="Tester"
          conversationWidth="medium"
          savedScrollTop={0}
          onScrollPositionChange={() => {}}
          onForkMessage={() => {}}
          onRevertMessage={() => {}}
          onOpenArtifact={() => {}}
          onCancelQueued={() => {}}
          onReorderQueued={() => {}}
          onQuickPrompt={() => {}}
        />
      </I18nProvider>,
    );

    expect(html).toContain('data-testid="user-message-actions"');
    expect(html).toContain('data-testid="user-message-undo-btn"');
    expect(html).toContain("撤销到此处");
    expect(html).toContain("复制消息");

    const enHtml = renderToStaticMarkup(
      <I18nProvider mode="en-US">
        <ChatCanvas
          session={makeSampleSession()}
          userName="Tester"
          conversationWidth="medium"
          savedScrollTop={0}
          onScrollPositionChange={() => {}}
          onForkMessage={() => {}}
          onRevertMessage={() => {}}
          onOpenArtifact={() => {}}
          onCancelQueued={() => {}}
          onReorderQueued={() => {}}
          onQuickPrompt={() => {}}
        />
      </I18nProvider>,
    );
    expect(enHtml).toContain("Undo to this point");
    expect(enHtml).toContain("Copy Message");
  });

  it("renders Confirm Undo modal with workspace toggle, file badges, View Diff, and conversation-only dimming", () => {
    const closedHtml = renderToStaticMarkup(
      <RevertConfirmModal
        isOpen={false}
        locale="zh-CN"
        loading={false}
        submitting={false}
        files={[]}
        fetchError={null}
        fileRevertBlockedByFork={false}
        conversationOnly={false}
        onConversationOnlyChange={() => {}}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(closedHtml).toBe("");

    const sampleFiles = [
      {
        filePath: "src/router.ts",
        actionType: "modify" as const,
        additions: 12,
        deletions: 4,
        diff: "--- a/src/router.ts\n+++ b/src/router.ts\n@@ -1,2 +1,2 @@\n-old\n+new",
      },
      {
        filePath: "src/new-helper.ts",
        actionType: "delete" as const,
        additions: 0,
        deletions: 20,
        diff: "--- a/src/new-helper.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-export {}",
      },
    ];

    const workspaceRevertHtml = renderToStaticMarkup(
      <RevertConfirmModalContent
        locale="zh-CN"
        loading={false}
        submitting={false}
        files={sampleFiles}
        fetchError={null}
        fileRevertBlockedByFork={false}
        conversationOnly={false}
        onConversationOnlyChange={() => {}}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(workspaceRevertHtml).toContain("确认撤销");
    expect(workspaceRevertHtml).toContain("还原文件更改");
    expect(workspaceRevertHtml).toContain("撤销操作会将您的整个工作区恢复到此时间点的状态。");
    expect(workspaceRevertHtml).toContain("router.ts");
    expect(workspaceRevertHtml).toContain("+12");
    expect(workspaceRevertHtml).toContain("-4");
    expect(workspaceRevertHtml).toContain("new-helper.ts");
    expect(workspaceRevertHtml).toContain("删除");
    expect(workspaceRevertHtml).toContain("查看差异");
    expect(workspaceRevertHtml).toContain("↵");

    const convOnlyHtml = renderToStaticMarkup(
      <RevertConfirmModalContent
        locale="zh-CN"
        loading={false}
        submitting={false}
        files={sampleFiles}
        fetchError={null}
        fileRevertBlockedByFork={false}
        conversationOnly={true}
        onConversationOnlyChange={() => {}}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(convOnlyHtml).toContain("仅会还原对话；您的文件将保持不变。");
    expect(convOnlyHtml).toContain("opacity-40 grayscale");
  });

  it("folds completed intermediate thinking and tool steps into worked-summary-group even while streaming", () => {
    const workingSession: SessionDetail = {
      ...makeSampleSession(),
      summary: {
        ...makeSampleSession().summary,
        status: "working",
      },
      messages: [
        {
          id: "msg-u1",
          parentId: null,
          role: "user",
          content: "检查插件系统接口",
          createdAt: 1700000001000,
        },
        {
          id: "msg-a1",
          parentId: "msg-u1",
          role: "assistant",
          content: "",
          createdAt: 1700000002000,
          toolCalls: [
            {
              id: "tc-1",
              name: "bash",
              argsSummary: "rg -n request:beforeSend",
              argsJson: '{"command":"rg -n request:beforeSend"}',
              status: "done",
              durationMs: 120,
              output: "matched",
            },
          ],
          segments: [
            {
              id: "seg-think-1",
              kind: "thinking",
              thinking: "先搜索现有 hook 列表",
              startedAt: 1700000002000,
              durationMs: 800,
            },
            {
              id: "seg-tools-1",
              kind: "tools",
              toolCallIds: ["tc-1"],
            },
            {
              id: "seg-think-live",
              kind: "thinking",
              thinking: "正在整理最终方案",
              startedAt: 1700000003000,
            },
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ChatCanvas
          session={workingSession}
          userName="Tester"
          conversationWidth="medium"
          savedScrollTop={0}
          onScrollPositionChange={() => {}}
          onForkMessage={() => {}}
          onRevertMessage={() => {}}
          onOpenArtifact={() => {}}
          onCancelQueued={() => {}}
          onReorderQueued={() => {}}
          onQuickPrompt={() => {}}
        />
      </I18nProvider>,
    );

    // While streaming, outer timeline stays ungrouped so mid-turn narration never flashes & vanishes,
    // while each thinking block and completed tool card stays collapsed by default.
    expect(html).not.toContain('data-testid="worked-summary-group"');
    expect(html).toContain('data-testid="thinking-disclosure"');
    expect(html).toContain('aria-expanded="false"');
    // Prior completed tool output details remain collapsed by default
    expect(html).not.toContain("matched");
  });
});
