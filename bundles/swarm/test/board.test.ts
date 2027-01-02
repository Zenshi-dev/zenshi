import { execFileSync } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SwarmBoard,
  isDoneMessage,
  isStallMessage,
  matchesMemberMention,
  parseMentions,
} from "../src/board.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "zenshi-swarm-board-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("board mention parsing and markers", () => {
  it("parses @name, @prefix, @all, and @#channel while ignoring emails", () => {
    const text =
      "Contact koko@example.com, then @worker-a and @worker plus @all in @#frontend (cc @worker-a).";
    const mentions = parseMentions(text);

    expect(mentions).toEqual([
      { type: "member", target: "worker-a", raw: "@worker-a" },
      { type: "member", target: "worker", raw: "@worker" },
      { type: "all", target: "all", raw: "@all" },
      { type: "channel", target: "frontend", raw: "@#frontend" },
    ]);
  });

  it("matches exact member names, numbered group prefixes, explicit groups, @all, and channels", () => {
    expect(matchesMemberMention(parseMentions("@worker-2 hello"), "worker-2")).toBe(true);
    expect(matchesMemberMention(parseMentions("@worker check in"), "worker-2")).toBe(true);
    expect(matchesMemberMention(parseMentions("@worker check in"), "worker-alpha")).toBe(false);
    expect(
      matchesMemberMention(parseMentions("@builders sync"), "ui-builder", { group: "builders" }),
    ).toBe(true);
    expect(matchesMemberMention(parseMentions("@all pause"), "anyone")).toBe(true);
    expect(
      matchesMemberMention(parseMentions("@#ops deploy"), "worker-a", { channels: ["ops"] }),
    ).toBe(true);
    expect(
      matchesMemberMention(parseMentions("@#ops deploy"), "worker-a", { channels: ["design"] }),
    ).toBe(false);
  });

  it("detects [done] and [stall] markers cleanly", () => {
    expect(isDoneMessage("@coordinator [done] finished task")).toBe(true);
    expect(isDoneMessage("@reviewer @coordinator [done]: all green")).toBe(true);
    expect(isDoneMessage("[DONE] complete")).toBe(true);
    expect(isDoneMessage("working on stuff, not [done] yet")).toBe(false);

    expect(isStallMessage("@coordinator [stall] all idle")).toBe(true);
    expect(isStallMessage("no stall here")).toBe(false);
  });
});

describe("SwarmBoard file-backed append-only log & reactive wakeups", () => {
  it("appends monotonically, supports since/seqs/channel/limit, and recovers from corrupt tail", async () => {
    const dir = await makeTempDir();
    const boardPath = path.join(dir, "board.jsonl");
    const board = new SwarmBoard(boardPath);
    await board.init();

    const m1 = await board.append({ agent: "coordinator", text: "@worker-a start" });
    const m2 = await board.append({
      agent: "worker-a",
      text: "@#ops build log ready",
      channel: "ops",
    });
    const m3 = await board.append({
      agent: "worker-b",
      text: "@coordinator [done] finished beta",
    });

    expect([m1.seq, m2.seq, m3.seq]).toEqual([1, 2, 3]);
    expect(m1.channel).toBe("main");
    expect(m2.channel).toBe("ops");
    expect(m3.kind).toBe("done");

    // Append a truncated/corrupt trailing line directly to disk to verify fault tolerance.
    await fsp.appendFile(boardPath, '{"seq": 4, "agent": "broken', "utf8");

    const bySince = await board.readBoard({ since: 1 });
    expect(bySince.head).toBe(3);
    expect(bySince.messages.map((m) => m.seq)).toEqual([2, 3]);

    const bySeqs = await board.readBoard({ seqs: [3, 1, 99] });
    expect(bySeqs.messages.map((m) => m.seq)).toEqual([1, 3]);

    const byChannel = await board.readBoard({ channel: "ops" });
    expect(byChannel.messages.map((m) => m.seq)).toEqual([2]);

    const limited = await board.readBoard({ limit: 2 });
    expect(limited.truncated).toBe(true);
    expect(limited.messages.map((m) => m.seq)).toEqual([2, 3]);

    // Subsequent append continues monotonically from valid seq 3 -> 4.
    const m4 = await board.append({ agent: "coordinator", text: "@all wrap up" });
    expect(m4.seq).toBe(4);

    board.dispose();
  });

  it.runIf(process.platform === "win32")("watches a board through a short directory alias and sees long-path writes", async () => {
    const dir = await makeTempDir();
    const alias = execFileSync("cmd.exe", ["/d", "/c", "for %I in (.) do @echo %~fsI"], {
      cwd: dir, windowsHide: true, encoding: "utf8",
    }).trim();
    const board = new SwarmBoard(path.join(alias, "board.jsonl"));
    const writer = new SwarmBoard(path.join(await fsp.realpath(dir), "board.jsonl"));
    try {
      await board.init();
      const waiting = board.waitForMention("reader", 0, { timeoutMs: 2000 });
      await writer.append({ agent: "other", text: "@reader a new post" });
      expect((await waiting).map((item) => item.text)).toEqual(["@reader a new post"]);
    } finally {
      board.dispose();
      writer.dispose();
    }
  });

  it("wakes reactive waiters on @mention, ignores self-posts, and cleans up on AbortSignal", async () => {
    const dir = await makeTempDir();
    const board = new SwarmBoard(path.join(dir, "board.jsonl"));
    await board.init();

    const waitPromise = board.waitForMention("worker-2", 0);

    // Unrelated post and self-post must NOT wake worker-2.
    await board.append({ agent: "worker-2", text: "@worker-2 talking to myself" });
    await board.append({ agent: "worker-1", text: "@coordinator status update" });

    // Numbered prefix mention @worker wakes worker-2 and delivers all messages since 0.
    await board.append({ agent: "coordinator", text: "@worker please sync" });

    const woken = await waitPromise;
    expect(woken.map((m) => m.seq)).toEqual([1, 2, 3]);

    // AbortSignal cancels a waiting call cleanly.
    const ac = new AbortController();
    const abortedWait = board.waitForMention("worker-2", 3, ac.signal);
    setTimeout(() => ac.abort(), 25);
    await expect(abortedWait).rejects.toMatchObject({ name: "AbortError" });

    // External/cross-process append directly to board.jsonl also wakes waiter.
    const externalWait = board.waitForMention("worker-2", 3, { pollIntervalMs: 25 });
    setTimeout(() => {
      const externalLine = `${JSON.stringify({
        seq: 4,
        agent: "external-runner",
        channel: "main",
        text: "@worker-2 external wake",
        timestamp: new Date().toISOString(),
        kind: "message",
      })}\n`;
      void fsp.appendFile(board.filePath, externalLine, "utf8");
    }, 30);
    const externalWoken = await externalWait;
    expect(externalWoken.map((m) => m.seq)).toEqual([4]);

    board.dispose();
  });
});
