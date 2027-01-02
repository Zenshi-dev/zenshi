import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopSessionIndex, settleMessages } from "../src/main/session-index.js";
import { formatSessionAsMarkdown } from "../src/shared/session-markdown.js";
import { createDefaultSettings } from "../src/main/workspace-service.js";
import type { ChatMessageItem, SessionSummary } from "../src/shared/contracts.js";

const settings = createDefaultSettings();
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-catalog-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "sessions"));
  const file = path.join(dir, "sessions-index.json");
  const open = () => new DesktopSessionIndex(file);
  return { dir, file, open };
}
function record(n: number, length = 1) {
  const summary: SessionSummary = {
    id: `sess-${n}`, title: `Session ${n}`, cwd: process.cwd(), projectId: "", groupId: "default", model: "demo",
    reasoningEffort: "medium", status: "idle", unreadCount: 0, messageCount: length, leafId: `m-${length}`,
    branchCount: 1, updatedAt: n, contextUsedTokens: length, contextWindowTokens: 4096, cacheHitRatePct: 0,
    estimatedCostUsd: 0, pinned: n === 83, archived: n === 2,
  };
  const messages: ChatMessageItem[] = Array.from({ length }, (_, i) => ({
    id: `m-${i + 1}`, role: "user", parentId: i ? `m-${i}` : null, content: `text ${n} ${i + 1}`, createdAt: n,
  }));
  return { summary, messages, queuedTurns: [], branches: [], remoteLeafByMsgId: new Map([["m-1", "real-node"]]) };
}

describe("#181 complete desktop catalog", () => {
  it("retains active, pinned and archived rows and lazily reads the full body after another metadata-only save", async () => {
    const { open, file } = fixture();
    const entries = Array.from({ length: 83 }, (_, i) => record(i + 1, i === 82 ? 245 : 1));
    const body = "  first\r\n  second\r\n".repeat(13);
    entries[82]!.messages[0] = { ...entries[82]!.messages[0]!, content: "", attachments: [
      { id: "p", name: "paste", kind: "context", chipKind: "paste", textContent: body },
    ] };
    open().save(entries, "sess-83");
    expect(fs.readFileSync(file, "utf8")).not.toContain("text 83");
    const store = open();
    const initial = store.read(settings, []);
    expect(initial.sessions).toHaveLength(83);
    expect(initial.activeSessionId).toBe("sess-83");
    expect(initial.sessions[1]!.summary.archived).toBe(true);
    expect(initial.sessions[82]!.summary.pinned).toBe(true);
    const restored = initial.sessions.map((row) => {
      const rec = { ...row, messages: [] as ChatMessageItem[], remoteLeafByMsgId: new Map<string, string | null>() };
      store.bind(rec, row, false);
      return rec;
    });
    store.save(restored, "sess-83");
    expect(restored.every((r) => !r.messages.length)).toBe(true);
    const active = restored.at(-1)!;
    expect((await store.forSearch(active)).at(-1)?.content).toBe("text 83 245");
    expect(active.messages).toHaveLength(0);
    store.open(active);
    expect(active.messages).toHaveLength(245);
    expect(active.remoteLeafByMsgId.get("m-1")).toBe("real-node");
    expect(formatSessionAsMarkdown(active)).toContain(body);
    store.save(restored, "sess-83");
    expect(open().read(settings, []).sessions[82]!.snapshot).toEqual(initial.sessions[82]!.snapshot);
  });

  it("recovers the current branch of omitted journals, skips helpers and broken files and honors a later deletion", () => {
    const { open, dir, file } = fixture();
    const old = Array.from({ length: 80 }, (_, i) => record(i + 1));
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, activeSessionId: "sess-81", sessions: old }));
    const header = { kind: "session_header", sessionId: "engine", createdAt: new Date().toISOString(), cwd: dir, schemaVersion: 1 };
    const nodes = ["first prompt", "previous answer", "replacement"].map((text, index) => ({
      id: `n-${index}`, kind: "message", role: index ? "assistant" : "user", parentId: index ? "n-0" : null,
      timestamp: index, content: [{ type: "text", text }],
    }));
    const journal = (name: string, h: object) => fs.writeFileSync(path.join(dir, "sessions", `${name}.jsonl`),
      [h, ...nodes].map((item) => JSON.stringify(item)).join("\n") + "\n{incomplete");
    journal("sess-81", header);
    journal("sess-child", { ...header, parentSessionId: "parent" });
    journal("sess-invalid", {});
    journal("sched-demo", header);
    const store = open();
    const rows = store.read(settings, [{ id: "project", path: dir }]);
    expect(rows.sessions).toHaveLength(81);
    const recovered = rows.sessions.at(-1)!;
    expect(recovered.summary).toMatchObject({ id: "sess-81", projectId: "project", title: "first prompt", branchCount: 2 });
    expect(recovered.messages?.map((m) => m.content)).toEqual(["first prompt", "replacement"]);
    store.forget({ ...recovered, messages: recovered.messages! });
    store.save(old, "sess-80");
    expect(open().read(settings, []).sessions).toHaveLength(80);
  });

  it("keeps the previously committed messages when replacing the index fails", async () => {
    const { open, file } = fixture();
    const store = open();
    const rec = record(1);
    store.save([rec], rec.summary.id);
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((tmp, dst) => {
      if (dst === file) throw new Error("disk full");
      rename(tmp, dst);
    });
    rec.messages[0] = { ...rec.messages[0]!, content: "new body" };
    expect(() => store.save([rec], rec.summary.id)).toThrow("disk full");
    spy.mockRestore();
    const reader = open();
    const row = reader.read(settings, []).sessions[0]!;
    const prev = { ...row, messages: [] };
    reader.bind(prev, row, false);
    expect((await reader.forSearch(prev))[0]?.content).toBe("text 1 1");
    store.save([rec], rec.summary.id);
    expect(open().read(settings, []).sessions[0]?.snapshot).not.toBe(row.snapshot);
  });

  it("keeps cold interruption state across a second shutdown before opening the chat", () => {
    const { open } = fixture();
    const rec = record(3);
    rec.messages[0] = { ...rec.messages[0]!, toolCalls: [{ id: "a", name: "test", argsJson: "{}", argsSummary: "", status: "running", startedAt: 1 }] };
    open().save([rec], null);
    const store = open();
    const row = store.read(settings, []).sessions[0]!;
    const cold = { ...row, messages: [] as ChatMessageItem[] };
    store.bind(cold, row, true);
    store.save([cold], null);
    const next = open();
    const latest = next.read(settings, []).sessions[0]!;
    next.bind(cold, latest, false);
    next.open(cold);
    expect(cold.messages[0]?.toolCalls?.[0]?.status).toBe("error");
    next.save([cold], null);
    expect(open().read(settings, []).sessions[0]!.interrupted).toBeUndefined();
  });

  it("backs up damaged rows, isolates bad bodies and never replaces a newer catalog", () => {
    const { dir, open, file } = fixture();
    open().save([record(1), record(2)], null);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    data.sessions.unshift(null, { ...data.sessions[0], snapshot: "../other.json" });
    fs.writeFileSync(file, JSON.stringify(data));
    const store = open();
    const rows = store.read(settings, []).sessions;
    expect(rows).toHaveLength(2);
    expect(fs.readdirSync(dir).filter((p) => p.includes(".damaged-"))).toHaveLength(1);
    const records = rows.map((row) => {
      const entry = { ...row, messages: [] as ChatMessageItem[] };
      store.bind(entry, row, false);
      return entry;
    });
    const damaged = path.join(dir, "conversation-data", rows[0]!.snapshot!);
    fs.writeFileSync(damaged, "bad data");
    expect(() => store.open(records[0]!)).toThrow(/kept/);
    store.open(records[1]!);
    expect(records[1]!.messages[0]!.content).toBe("text 2 1");
    store.save(records, null);
    expect(fs.readFileSync(damaged, "utf8")).toBe("bad data");
    const future = JSON.stringify({ schemaVersion: 3, sessions: [] });
    fs.writeFileSync(file, future);
    const unsupported = open();
    expect(() => unsupported.read(settings, [])).toThrow(/newer/);
    expect(() => unsupported.save([], null)).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe(future);
  });

  it("marks interrupted tools once without replacing completed output", () => {
    const item = record(1).messages[0]!;
    const tools = [{ id: "t", name: "read", argsJson: "{}", argsSummary: "", status: "running" as const, startedAt: 100 }];
    const restored = settleMessages([{ ...item, toolCalls: tools }], 250);
    expect(restored[0]!.toolCalls![0]).toMatchObject({ status: "error", durationMs: 150 });
    expect(settleMessages(restored, 300)).toEqual(restored);
  });
});
