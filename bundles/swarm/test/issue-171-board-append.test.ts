import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { SwarmBoard } from "../src/board.js";

it("keeps a new report readable after a torn Unicode tail and reuses the last local sequence", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-append-"));
  const board = new SwarmBoard(path.join(root, "board.jsonl"));
  try {
    await board.init();
    const input = { agent: "worker", text: "@coordinator [done] 你好" };
    await board.append(input);
    const read = vi.spyOn(fs, "readFile");
    try {
      await board.append(input);
      await board.append(input);
      expect(await board.getHead()).toBe(3);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
    await fs.appendFile(board.filePath, Buffer.from('{"seq":4,"text":"🐝').subarray(0, -2));
    expect((await board.append(input)).seq).toBe(4);
    expect((await board.readBoard({ limit: 1 })).messages[0]).toMatchObject({ seq: 4, text: input.text });
    await fs.appendFile(board.filePath, JSON.stringify({ ...input, seq: 12 }));
    expect((await board.append(input)).seq).toBe(13);
    expect((await board.readBoard({ since: 4 })).messages.map((row) => row.seq)).toEqual([12, 13]);
    await fs.truncate(board.filePath);
    expect((await board.append(input)).seq).toBe(1);
  } finally {
    board.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
