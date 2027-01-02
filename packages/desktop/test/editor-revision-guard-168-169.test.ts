import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { TEXT_LIMIT } from "../src/main/workspace-file-text.js";

let temp: string;
let cwd: string;
let service: WorkspaceService;

beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-revision-"));
  cwd = path.join(temp, "project");
  fs.mkdirSync(cwd);
  service = new WorkspaceService({ dataDir: path.join(temp, "state"), defaultWorkspacePath: cwd });
});
afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

const name = "note.txt";
const note = () => path.join(cwd, name);
const read = () => service.readWorkspaceFile(cwd, name);
const write = (content: string, expectedRevision: string) => service.writeWorkspaceFile(cwd, name, content, { expectedRevision });

describe("guarded editor files", () => {
  it("detects replacement bytes even with the same size and timestamp and never recreates missing files", async () => {
    const time = new Date(1700000000000);
    fs.writeFileSync(note(), "base");
    fs.utimesSync(note(), time, time);
    const base = await read();
    fs.writeFileSync(note(), "disk");
    fs.utimesSync(note(), time, time);
    expect((await read()).mtimeMs).toBe(base.mtimeMs);
    expect(await write("mine", base.revision!)).toEqual({ ok: false, reason: "conflict" });
    expect(fs.readFileSync(note(), "utf8")).toBe("disk");
    expect(await service.writeWorkspaceFile(cwd, name, "mine", { createOnly: true })).toEqual({ ok: false, reason: "exists" });
    fs.unlinkSync(note());
    expect(await write("mine", base.revision!)).toEqual({ ok: false, reason: "conflict" });
    expect(fs.readdirSync(cwd)).toEqual([]);
  });

  it("allows only one concurrent writer for the same revision and returns the next readable revision", async () => {
    fs.writeFileSync(note(), "base");
    const base = await read();
    const results = await Promise.all([write("first", base.revision!), write("second", base.revision!)]);
    const current = await read();
    expect(results.filter((r) => r.ok)).toEqual([expect.objectContaining({ revision: current.revision })]);
    expect(current.content).toBe("first");
    expect(current.revision).not.toBe(base.revision);
    expect((await write("third", current.revision!)).ok).toBe(true);
    expect(fs.readdirSync(cwd)).toEqual([name]);
  });

  it("previews four-byte GB18030 characters without modifying the original", async () => {
    const bytes = Buffer.from("d6d0cec49439fc36", "hex");
    fs.writeFileSync(note(), bytes);
    expect(await read()).toMatchObject({ content: "中文😀", readOnlyReason: "gbk" });
    expect((await service.writeWorkspaceFile(cwd, name, "changed")).ok).toBe(false);
    expect(fs.readFileSync(note())).toEqual(bytes);
  });

  it.each([0, 1024000])("previews GBK at offset %i without offering a lossy write", async (padding) => {
    const bytes = Buffer.concat([Buffer.from(`name=A\n${" ".repeat(padding)}title=`), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])]);
    fs.writeFileSync(note(), bytes);
    const doc = await read();
    expect(doc.content.endsWith("title=中文")).toBe(true);
    expect(doc.readOnlyReason).toBe("gbk");
    expect(doc.revision).toBeUndefined();
    expect((await write("name=B", "unknown")).ok).toBe(false);
    expect((await service.writeWorkspaceFile(cwd, name, "name=B")).ok).toBe(false);
    expect(fs.readFileSync(note()).equals(bytes)).toBe(true);
  });

  it.each([
    ["utf8", "\r\n", ""], ["utf8bom", "\r\n", "efbbbf"],
    ["utf16le", "\r", "fffe"], ["utf16be", "\n", "feff"],
  ] as const)("round trips %s, BOM and line endings on edits and exclusive copies", async (encoding, eol, header) => {
    const bytes = (value: string) => {
      const text = Buffer.from(`name=${value}${eol}title=中文😀${eol}`, encoding.startsWith("utf16") ? "utf16le" : "utf8");
      return Buffer.concat([Buffer.from(header, "hex"), encoding === "utf16be" ? text.swap16() : text]);
    };
    fs.writeFileSync(note(), bytes("A"));
    const original = await read();
    expect(original.format).toEqual({ encoding, eol });
    const updated = "name=B\ntitle=中文😀\n";
    expect(await write(updated, original.revision!)).toMatchObject({ ok: true, bytesWritten: bytes("B").length });
    expect(fs.readFileSync(note())).toEqual(bytes("B"));
    expect((await service.writeWorkspaceFile(cwd, "copy.txt", updated, { createOnly: true, format: original.format })).ok).toBe(true);
    expect(fs.readFileSync(path.join(cwd, "copy.txt"))).toEqual(bytes("B"));
  });

  it.each([
    ["invalid", Buffer.from([0xef, 0xbb, 0xbf, 0xc0])],
    ["malformed UTF-16", Buffer.from([0xff, 0xfe, 0x41])],
    ["binary after the initial probe", Buffer.concat([Buffer.alloc(9000, 65), Buffer.from([0])])],
    ["mixed EOL", Buffer.from("a\nb\r\nc")],
    ["truncated", Buffer.alloc(TEXT_LIMIT + 1, 65)],
  ] as const)("keeps %s read-only", async (_kind, bytes) => {
    fs.writeFileSync(note(), bytes);
    const doc = await read();
    expect(doc.truncated || doc.isBinary || Boolean(doc.readOnlyReason)).toBe(true);
    expect(doc.revision).toBeUndefined();
    expect((await write("replace", "unknown")).ok).toBe(false);
    expect(fs.readFileSync(note()).equals(bytes)).toBe(true);
  });

  it("refuses character loss in an otherwise writable file and enforces workspace boundaries", async () => {
    fs.writeFileSync(note(), "ok");
    const doc = await read();
    expect(await write("bad\ud800", doc.revision!)).toEqual({ ok: false, reason: "invalidText" });
    expect(await write("bad\0", doc.revision!)).toEqual({ ok: false, reason: "invalidText" });
    expect(fs.readFileSync(note(), "utf8")).toBe("ok");
    const outside = path.join(temp, name);
    fs.writeFileSync(outside, "outside");
    expect(await service.readWorkspaceFile(cwd, outside, { allowExternal: true })).toMatchObject({ readOnlyReason: "external" });
    await expect(service.writeWorkspaceFile(cwd, outside, "new", { createOnly: true })).rejects.toThrow(/outside workspace/);
    await expect(service.writeWorkspaceFile(cwd, ".git/hooks/pre-commit", "new", { createOnly: true })).rejects.toThrow(/blocked/);
  });
});
