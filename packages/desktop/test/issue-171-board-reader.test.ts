import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwarmBoardReader } from "../src/main/swarm-board-reader.js";

let dir: string;
let board: string;
let reader: SwarmBoardReader;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-board-"));
  board = path.join(dir, "board.jsonl");
  reader = new SwarmBoardReader();
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function post(seq: number, text = `post ${seq}`, agent = "worker"): string {
  return JSON.stringify({ seq, text, agent });
}

describe("#171 swarm board reader", () => {
  it("pages a board larger than the old text cap by position and keeps each raw page in chronological order", () => {
    const lines = Array.from({ length: 605 }, (_, i) => post(17, `${i} ${"测试🎯".repeat(46)}`));
    fs.writeFileSync(board, lines.join("\r\n") + "\r\n");
    const latest = reader.read(board);
    expect(latest.total).toBe(605);
    expect(latest.messages).toHaveLength(200);
    expect(latest.raw).toBe(lines.slice(-200).join("\n"));
    expect(latest.messages.at(-1)?.text).toContain("604 ");
    fs.appendFileSync(board, post(18) + "\n");
    let page = latest;
    let combined = latest.raw;
    for (const count of [200, 200, 5]) {
      expect(page.before).toBeGreaterThan(0);
      page = reader.read(board, { before: page.before });
      expect(page.total).toBe(606);
      expect(page.messages).toHaveLength(count);
      combined = `${page.raw}\n${combined}`;
    }
    expect(page.before).toBeUndefined();
    expect(combined).toBe(lines.join("\n"));
    expect(reader.read(board).messages.at(-1)?.seq).toBe(18);
  });

  it("skips malformed records, handles split UTF-8 and rechecks the last unterminated record once", () => {
    const first = JSON.stringify({ author: "writer", body: "@review ready", replyTo: 4, kind: "brief" });
    const bytes = Buffer.from(post(2, "你好🌱"));
    const cut = bytes.indexOf("🌱") + 2;
    fs.writeFileSync(board, `\uFEFF${first}\r\nnull\n[]\n{\"bad\":\n{}\n\n`);
    fs.appendFileSync(board, Buffer.concat([Buffer.from('{"text":"'), Buffer.from([0xff]), Buffer.from('"}\n')]));
    fs.appendFileSync(board, bytes.subarray(0, cut));
    const initial = reader.read(board);
    expect(initial.total).toBe(1);
    expect(initial.messages[0]).toMatchObject({ seq: 1, agent: "writer", mentions: ["review"], kind: "brief", replyTo: 4 });
    fs.appendFileSync(board, bytes.subarray(cut));
    expect(reader.read(board).messages.map((m) => m.text)).toEqual(["@review ready", "你好🌱"]);
    fs.appendFileSync(board, `\ninvalid\n${post(3)}\n`);
    expect(reader.read(board).messages.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it("searches the whole history using authors, numbered mentions, channels, tags and legacy fields", () => {
    const legacy = JSON.stringify({ author: "Lead", body: "@Build @#API [DoNe] 查验 🚀" });
    fs.writeFileSync(board, [
      legacy,
      JSON.stringify({ agent: "build-3", channel: "Dev", text: "ship", kind: "stall" }),
      post(3, "someone@build [done]"),
      post(4, "@build-3 [stall]"),
      ...Array.from({ length: 400 }, (_, i) => post(i + 5, "x".repeat(700))),
    ].join("\n") + "\n");
    expect(reader.read(board).channels).toEqual(["dev"]);
    const hits = reader.read(board, { search: " 查验 ", channel: "api", agent: "BUILD-3", filter: "done" });
    expect(hits).toMatchObject({ raw: legacy, total: 404 });
    expect(hits.before).toBeUndefined();
    expect(reader.read(board, { agent: "build-3", filter: "stall" }).messages.map((m) => m.seq)).toEqual([2, 4]);
    expect(reader.read(board, { channel: "main", agent: "build", filter: "done" }).messages.map((m) => m.seq)).toEqual([1]);
    expect(reader.read(board, { search: "#2 BUILD", channel: "dev" }).messages).toHaveLength(1);
    expect(reader.read(board, { search: "absent" })).toMatchObject({ total: 404, raw: "", messages: [] });
  });

  it("paginates sparse matches with stable fallback numbers across malformed lines and checkpoints", () => {
    const lines = Array.from({ length: 830 }, (_, i) => `bad\n${JSON.stringify({ text: `${i % 4 === 0 ? "needle" : "hay"} ${"-".repeat(500)}` })}`);
    fs.writeFileSync(board, lines.join("\n") + "\n");
    const latest = reader.read(board, { search: "needle" });
    expect(latest.total).toBe(830);
    expect(latest.messages).toHaveLength(200);
    expect(latest.messages[0]?.seq).toBe(33);
    const older = reader.read(board, { search: "needle", before: latest.before });
    expect(older.messages.map((m) => m.seq)).toEqual([1, 5, 9, 13, 17, 21, 25, 29]);
    expect(older.before).toBeUndefined();
    expect(reader.read(board, { search: "#401 worker" }).messages[0]?.seq).toBe(401);
  });

  it("caps page bytes without cutting through an oversized post or dropping adjacent messages", () => {
    const huge = post(2, "文".repeat(190_000));
    fs.writeFileSync(board, [post(1), huge, post(3), ""].join("\n"));
    const last = reader.read(board);
    expect(last.raw).toBe(post(3));
    const middle = reader.read(board, { before: last.before });
    expect(middle.raw).toBe(huge);
    expect(middle.messages[0]?.text).toHaveLength(190_000);
    expect(reader.read(board, { before: middle.before })).toMatchObject({ raw: post(1), total: 3 });
  });

  it("does not reparse old posts when polling or appending with a live filter", () => {
    fs.writeFileSync(board, Array.from({ length: 900 }, (_, i) => post(i + 1)).join("\n") + "\n");
    const query = { search: "fresh" };
    reader.read(board, query);
    const parse = vi.spyOn(JSON, "parse");
    reader.read(board);
    reader.read(board, query);
    const appended = post(901, "fresh");
    fs.appendFileSync(board, appended + "\n");
    const page = reader.read(board, query);
    const calls = parse.mock.calls.map(([line]) => line);
    parse.mockRestore();
    expect(calls).toEqual([appended]);
    expect(page).toMatchObject({ total: 901, raw: appended });
    expect(reader.read(board).messages.at(-1)?.text).toBe("fresh");
  });

  it("loads only nearby history blocks for an older page and reuses short boards when changing the query", () => {
    const lines = Array.from({ length: 2400 }, (_, i) => post(i + 1, "a".repeat(600)));
    fs.writeFileSync(board, lines.join("\n") + "\n");
    const latest = reader.read(board);
    const parse = vi.spyOn(JSON, "parse");
    const older = reader.read(board, { before: latest.before });
    const parsed = parse.mock.calls.length;
    parse.mockRestore();
    expect(older.messages[0]?.seq).toBe(2001);
    expect(parsed).toBeLessThan(600);

    fs.writeFileSync(board, `${post(1)}\n${post(2)}\n`);
    reader.read(board);
    const again = vi.spyOn(JSON, "parse");
    const filtered = reader.read(board, { search: "post 1" });
    const count = again.mock.calls.length;
    again.mockRestore();
    expect(filtered.raw).toBe(post(1));
    expect(count).toBe(0);
  });

  it("resets the index on truncate, truncate-and-grow, same-size rewrite, replacement and disappearance", () => {
    expect(reader.read(board)).toEqual({ total: 0, raw: "", messages: [] });
    fs.writeFileSync(board, `${post(1)}\n${post(2)}\n`);
    expect(reader.read(board).total).toBe(2);
    fs.writeFileSync(board, `${post(3)}\n`);
    expect(reader.read(board).raw).toBe(post(3));
    fs.writeFileSync(board, `${post(4)}\n`);
    expect(reader.read(board).raw).toBe(post(4));
    fs.writeFileSync(board, `${post(5)}\n${post(6)}\n`);
    expect(reader.read(board).messages.map((m) => m.seq)).toEqual([5, 6]);
    fs.renameSync(board, `${board}.old`);
    fs.writeFileSync(board, `${post(7)}\n${post(8)}\n`);
    expect(reader.read(board).messages.map((m) => m.seq)).toEqual([7, 8]);
    fs.unlinkSync(board);
    expect(reader.read(board)).toEqual({ total: 0, raw: "", messages: [] });
  });
});
