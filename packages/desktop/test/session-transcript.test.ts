import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore } from "@zenshi/session";
import { describe, expect, it } from "vitest";
import { duplicateSessionTranscript } from "../src/main/session-transcript.js";

describe("desktop session duplication", () => {
  it("gives each copy a new header while preserving the original message and branch IDs", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-fork-"));
    try {
      const original = path.join(cwd, "original.jsonl");
      const copy = path.join(cwd, "copy.jsonl");
      const source = await SessionStore.create({ cwd, filePath: original });
      const first = await source.appendMessage({ role: "user", content: [{ type: "text", text: "第一条" }] });
      await source.appendModelChange({ model: "model/a", reason: "router.setGroup" });
      await source.appendMessage({ parentId: first.id, role: "user", content: [{ type: "text", text: "other branch" }] });
      await source.close();
      const before = fs.readFileSync(original);
      duplicateSessionTranscript(original, copy);
      const fork = await SessionStore.open(copy);
      expect(fork.getHeader().sessionId).not.toBe(source.getHeader().sessionId);
      expect(fork.getHeader()).toEqual({ ...source.getHeader(), sessionId: fork.getHeader().sessionId });
      expect(fork.getHeader().parentSessionId).toBeUndefined();
      expect(fork.getEntries()).toEqual(source.getEntries());
      expect(fork.getLeafId()).toBe(source.getLeafId());
      await fork.appendModelChange({ model: "model/b" });
      await fork.close();
      expect(fs.readFileSync(original)).toEqual(before);
      expect(() => duplicateSessionTranscript(original, copy)).toThrow();
      expect(() => duplicateSessionTranscript(original, original)).toThrow();
      expect(fs.readFileSync(original)).toEqual(before);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("accepts a BOM and CRLF, and refuses a missing or invalid header", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-fork-header-"));
    try {
      const source = path.join(cwd, "source.jsonl");
      const copy = path.join(cwd, "copy.jsonl");
      for (const invalid of ["", "{}", "not json"]) {
        fs.writeFileSync(source, invalid);
        expect(() => duplicateSessionTranscript(source, copy)).toThrow();
        expect(fs.existsSync(copy)).toBe(false);
      }
      const header = SessionStore.inMemory({ cwd }).getHeader();
      const tail = '{"kind":"message","id":"partial';
      fs.writeFileSync(source, `\uFEFF\r\n${JSON.stringify(header)}\r\n${tail}`);
      duplicateSessionTranscript(source, copy);
      expect(fs.readFileSync(copy, "utf8").split("\n")[1]).toBe(tail);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
