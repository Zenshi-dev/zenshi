import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyTokenReplacement,
  classifyMentionKind,
  clearThreadDraftText,
  createThreadDraftMap,
  DEFAULT_SLASH_COMMANDS,
  detectMentionQuery,
  detectSlashQuery,
  encodeMonoWavBytes,
  extractContextMentions,
  filterSlashCommands,
  getDraftSessionIds,
  getThreadDraft,
  moveQueuedTurn,
  removeQueuedTurn,
  resolveSubmissionAction,
  updateThreadDraft,
  updateThreadScroll,
} from "../src/renderer/components/composer/Composer.js";
import {
  parseMarkdownBlocks,
  parseUnifiedDiffRows,
} from "../src/renderer/components/chat/ChatCanvas.js";
import type { ConversationAttachment, QueuedTurnItem } from "../src/shared/contracts.js";

describe("Slash command detection & filtering", () => {
  it("exposes all 14 workbench slash commands by default", () => {
    const names = DEFAULT_SLASH_COMMANDS.map((c) => c.name);
    for (const expected of [
      "/grill-me",
      "/swarm",
      "/ui-craft",
      "/plan",
      "/workflow",
      "/theme",
      "/plugin",
      "/ui",
      "/learn",
      "/memory",
      "/compact",
      "/fork",
      "/tree",
      "/reload",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("detects `/` queries at start of input or after whitespace, not inside URLs", () => {
    expect(detectSlashQuery("/sw", 3)).toEqual({
      trigger: "/",
      query: "sw",
      startIndex: 0,
      endIndex: 3,
    });

    expect(detectSlashQuery("hello /ui", 9)).toEqual({
      trigger: "/",
      query: "ui",
      startIndex: 6,
      endIndex: 9,
    });

    // Should NOT trigger inside a file path or URL
    expect(detectSlashQuery("https://example.com/path", 24)).toBeNull();
    expect(detectSlashQuery("packages/desktop/src", 20)).toBeNull();
  });

  it("ranks prefix command-name matches ahead of description matches", () => {
    const filtered = filterSlashCommands(DEFAULT_SLASH_COMMANDS, "ui");
    expect(filtered[0]?.name).toBe("/ui");
    expect(filtered[1]?.name).toBe("/ui-craft");

    const emptyQuery = filterSlashCommands(DEFAULT_SLASH_COMMANDS, "");
    expect(emptyQuery).toHaveLength(DEFAULT_SLASH_COMMANDS.length);

    const descMatch = filterSlashCommands(DEFAULT_SLASH_COMMANDS, "palette");
    expect(descMatch.map((c) => c.name)).toContain("/theme");
  });

  it("applies token replacement cleanly with trailing space and updated caret", () => {
    const match = detectSlashQuery("/gr", 3)!;
    const applied = applyTokenReplacement("/gr", match, "/grill-me");
    expect(applied.text).toBe("/grill-me ");
    expect(applied.caretPosition).toBe("/grill-me ".length);
  });
});

describe("@ Context mention detection & parsing", () => {
  it("detects active `@` mention tokens at caret and ignores email addresses", () => {
    expect(detectMentionQuery("check @contracts", 16)).toEqual({
      trigger: "@",
      query: "contracts",
      startIndex: 6,
      endIndex: 16,
    });

    expect(detectMentionQuery("koko@example.com", 16)).toBeNull();
  });

  it("classifies mention kinds across files, folders, conversations, terminals, rules, and MCP tools", () => {
    expect(classifyMentionKind("@packages/desktop/src/App.tsx")).toBe("file");
    expect(classifyMentionKind("@packages/desktop/src/")).toBe("folder");
    expect(classifyMentionKind("@conversation:sess-1")).toBe("conversation");
    expect(classifyMentionKind("@terminal:PowerShell-1")).toBe("terminal");
    expect(classifyMentionKind("@rule:zenshi-ui-craft")).toBe("rule");
    expect(classifyMentionKind("@mcp:inspect")).toBe("mcp-tool");
  });

  it("extracts multiple mentions while ignoring email tokens", () => {
    const prompt =
      "Compare @packages/desktop/src/main/ and @terminal:PowerShell-1 with @mcp:inspect (notify koko@example.com)";
    const parsed = extractContextMentions(prompt);
    expect(parsed.map((m) => [m.kind, m.value])).toEqual([
      ["folder", "packages/desktop/src/main/"],
      ["terminal", "terminal:PowerShell-1"],
      ["mcp-tool", "mcp:inspect"],
    ]);
  });
});

describe("Per-thread draft & scroll position preservation", () => {
  it("keeps the live revision when committing a debounced draft or clearing it on submit", () => {
    let drafts = updateThreadDraft(createThreadDraftMap(), "a", "ABC", undefined, 7);
    expect(getThreadDraft(drafts, "a").version).toBe(7);
    drafts = updateThreadDraft(drafts, "a", "ABCD", undefined, 8);
    drafts = updateThreadDraft(drafts, "b", "another draft");
    expect(getThreadDraft(drafts, "a").version).toBe(8);
    expect(getThreadDraft(drafts, "b").version).toBe(1);
    drafts = clearThreadDraftText(drafts, "a", 11);
    expect(getThreadDraft(drafts, "a")).toMatchObject({ text: "", version: 11 });
    expect(getThreadDraft(updateThreadDraft(drafts, "a", "next", undefined, 4), "a").version).toBe(12);
  });
  it("preserves independent text, attachments, and scrollTop across thread switches", () => {
    const imgAttachment: ConversationAttachment = {
      id: "att-1",
      kind: "image",
      name: "wireframe.png",
      mimeType: "image/png",
      sizeBytes: 2048,
    };

    let map = createThreadDraftMap();
    map = updateThreadDraft(map, "sess-a", "Draft for thread A", [imgAttachment]);
    map = updateThreadScroll(map, "sess-a", 420);
    map = updateThreadDraft(map, "sess-b", "Draft for thread B");
    map = updateThreadScroll(map, "sess-b", 125);

    expect(getThreadDraft(map, "sess-a").text).toBe("Draft for thread A");
    expect(getThreadDraft(map, "sess-a").attachments).toHaveLength(1);
    expect(getThreadDraft(map, "sess-a").scrollTop).toBe(420);

    expect(getThreadDraft(map, "sess-b").text).toBe("Draft for thread B");
    expect(getThreadDraft(map, "sess-b").scrollTop).toBe(125);

    const dirtyIds = getDraftSessionIds(map);
    expect(dirtyIds.has("sess-a")).toBe(true);
    expect(dirtyIds.has("sess-b")).toBe(true);

    // Clearing draft text preserves saved scrollTop
    map = clearThreadDraftText(map, "sess-a");
    expect(getThreadDraft(map, "sess-a").text).toBe("");
    expect(getThreadDraft(map, "sess-a").attachments).toHaveLength(0);
    expect(getThreadDraft(map, "sess-a").scrollTop).toBe(420);
    expect(getDraftSessionIds(map).has("sess-a")).toBe(false);
    expect(getDraftSessionIds(map).has("sess-b")).toBe(true);
  });
});

describe("Mid-turn steering vs queue state logic", () => {
  it("routes submission to prompt when idle, or steer/followUp when streaming", () => {
    expect(
      resolveSubmissionAction({
        isStreaming: false,
        midTurnMode: "steer",
        text: "   ",
        attachmentsCount: 0,
      }),
    ).toBe("noop");

    expect(
      resolveSubmissionAction({
        isStreaming: false,
        midTurnMode: "steer",
        text: "Run unit tests",
        attachmentsCount: 0,
      }),
    ).toBe("prompt");

    expect(
      resolveSubmissionAction({
        isStreaming: true,
        midTurnMode: "steer",
        text: "Switch to strict mode before editing",
        attachmentsCount: 0,
      }),
    ).toBe("steer");

    expect(
      resolveSubmissionAction({
        isStreaming: true,
        midTurnMode: "followUp",
        text: "Summarize the diff afterward",
        attachmentsCount: 0,
      }),
    ).toBe("followUp");
  });

  it("reorders and cancels mid-turn queued items without mutating input arrays", () => {
    const initial: readonly QueuedTurnItem[] = [
      { id: "q-1", text: "First follow-up", mode: "followUp", createdAt: 1 },
      { id: "q-2", text: "Urgent steer", mode: "steer", createdAt: 2 },
      { id: "q-3", text: "Final check", mode: "followUp", createdAt: 3 },
    ];

    const movedUp = moveQueuedTurn(initial, "q-2", "up");
    expect(movedUp.map((t) => t.id)).toEqual(["q-2", "q-1", "q-3"]);
    expect(initial.map((t) => t.id)).toEqual(["q-1", "q-2", "q-3"]);

    const movedDown = moveQueuedTurn(movedUp, "q-1", "down");
    expect(movedDown.map((t) => t.id)).toEqual(["q-2", "q-3", "q-1"]);

    // Boundary move is a safe no-op
    expect(moveQueuedTurn(movedDown, "q-2", "up").map((t) => t.id)).toEqual([
      "q-2",
      "q-3",
      "q-1",
    ]);

    const cancelled = removeQueuedTurn(movedDown, "q-3");
    expect(cancelled.map((t) => t.id)).toEqual(["q-2", "q-1"]);
  });
});

describe("Inline unified diff hunk parser", () => {
  it("tracks hunk headers and old/new line numbers accurately", () => {
    const sample = [
      "@@ -10,3 +10,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
    ].join("\n");

    const rows = parseUnifiedDiffRows(sample);
    expect(rows).toEqual([
      { kind: "hunk", oldLine: "", newLine: "", text: "@@ -10,3 +10,4 @@" },
      { kind: "context", oldLine: "10", newLine: "10", text: " const a = 1;" },
      { kind: "del", oldLine: "11", newLine: "", text: "-const b = 2;" },
      { kind: "add", oldLine: "", newLine: "11", text: "+const b = 3;" },
      { kind: "add", oldLine: "", newLine: "12", text: "+const c = 4;" },
    ]);
  });

  it("parses GFM tables, GitHub alerts, and inline <agent-embed> blocks cleanly", () => {
    const md = [
      "> [!IMPORTANT] Zero shadow state in workbench host.",
      "",
      "| Metric | Before | After |",
      "| --- | --- | --- |",
      "| Shell Spawn | 291ms | 1.3ms |",
      "",
      "---",
      "",
      '<agent-embed title="Latency Meter">',
      '<div class="flex justify-between"><span>TTFT</span><span class="tabular-nums">180ms</span></div>',
      "</agent-embed>",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(["alert", "table", "hr", "embed"]);
    if (blocks[0]?.kind === "alert") {
      expect(blocks[0].alertKind).toBe("IMPORTANT");
    }
    if (blocks[1]?.kind === "table") {
      expect(blocks[1].headers).toEqual(["Metric", "Before", "After"]);
      expect(blocks[1].rows[0]).toEqual(["Shell Spawn", "291ms", "1.3ms"]);
    }
    if (blocks[3]?.kind === "embed") {
      expect(blocks[3].title).toBe("Latency Meter");
      expect(blocks[3].html).toContain("180ms");
    }
  });

  it("keeps escaped pipes inside chat table cells", () => {
    const md = [
      "| Pattern | Pass | Fail |",
      "| --- | --- | --- |",
      "| red\\|blue | 12 | 3 |",
      "| green | 9 | 1 |",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(1);
    if (blocks[0]?.kind === "table") {
      expect(blocks[0].headers).toEqual(["Pattern", "Pass", "Fail"]);
      expect(blocks[0].rows[0]).toEqual(["red|blue", "12", "3"]);
      expect(blocks[0].rows[1]).toEqual(["green", "9", "1"]);
    }
  });

  it("encodes 16kHz 16-bit mono RIFF PCM WAV headers and downsamples float audio frames", () => {
    const chunk = new Float32Array(48_000).fill(0.25); // 1 second at 48kHz
    const wav = encodeMonoWavBytes([chunk], 48_000, 16_000);
    const magic = String.fromCharCode(wav[0]!, wav[1]!, wav[2]!, wav[3]!);
    const waveTag = String.fromCharCode(wav[8]!, wav[9]!, wav[10]!, wav[11]!);
    expect(magic).toBe("RIFF");
    expect(waveTag).toBe("WAVE");
    // 44-byte header + 16,000 samples * 2 bytes = 32,044 bytes
    expect(wav.byteLength).toBe(44 + 16_000 * 2);
  });

  it("executes dedicated AudioWorkletProcessor downmix framing and flushes partial buffers on stop", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const scriptPath = path.resolve(testDir, "../src/renderer/public/audio-processor.js");
    const code = fs.readFileSync(scriptPath, "utf8");

    const posted: unknown[] = [];
    let registeredName = "";
    let RegisteredCtor: (new () => {
      port: { onmessage: ((ev: { data: unknown }) => void) | null };
      process(inputs: Float32Array[][]): boolean;
    }) | null = null;

    class MockWorkletBase {
      port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage(data: unknown) {
          posted.push(data);
        },
      };
    }

    vm.runInNewContext(code, {
      Float32Array,
      AudioWorkletProcessor: MockWorkletBase,
      registerProcessor(name: string, ctor: typeof RegisteredCtor) {
        registeredName = name;
        RegisteredCtor = ctor;
      },
    });

    expect(registeredName).toBe("zenshi-audio-capture");
    expect(RegisteredCtor).not.toBeNull();

    const proc = new RegisteredCtor!();
    // Feed 2200 stereo frames -> 2048 frame posted + 152 remainder flushed on stop
    const left = new Float32Array(2200).fill(0.4);
    const right = new Float32Array(2200).fill(0.2);
    expect(proc.process([[left, right]])).toBe(true);
    expect(posted).toHaveLength(1);
    const firstChunk = new Float32Array(posted[0] as ArrayBuffer);
    expect(firstChunk).toHaveLength(2048);
    expect(firstChunk[0]).toBeCloseTo(0.3, 4);

    proc.port.onmessage?.({ data: "stop" });
    expect(posted).toHaveLength(3);
    const tailChunk = new Float32Array(posted[1] as ArrayBuffer);
    expect(tailChunk).toHaveLength(152);
    expect(posted[2]).toBe("done");
    expect(proc.process([[left, right]])).toBe(false);
  });
});
