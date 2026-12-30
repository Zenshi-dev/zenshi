import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countLines, truncateToolOutput } from "../src/output-budget.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-budget-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("truncateToolOutput", () => {
  it("passes small output through untouched without spilling to disk", () => {
    const spillDir = makeTempDir();
    const input = "line 1\nline 2\nline 3";
    const result = truncateToolOutput(input, { spillDir });

    expect(result.truncated).toBe(false);
    expect(result.text).toBe(input);
    expect(result.originalLines).toBe(3);
    expect(result.omittedLines).toBe(0);
    expect(result.omittedBytes).toBe(0);
    expect(result.spillPath).toBeUndefined();
    expect(fs.readdirSync(spillDir)).toHaveLength(0);
  });

  it("applies deterministic head+tail truncation on line overflow and spills full content", () => {
    const spillDir = makeTempDir();
    const lines = Array.from({ length: 500 }, (_, i) => `log-line-${i + 1}: payload`);
    const input = lines.join("\n");

    const r1 = truncateToolOutput(input, { maxLines: 40, maxBytes: 16384, spillDir, spillPrefix: "bash" });
    const r2 = truncateToolOutput(input, { maxLines: 40, maxBytes: 16384, spillDir, spillPrefix: "bash" });

    expect(r1.truncated).toBe(true);
    expect(r1.text).toBe(r2.text);
    expect(r1.spillPath).toBe(r2.spillPath);
    expect(r1.text).toContain("log-line-1: payload");
    expect(r1.text).toContain("log-line-500: payload");
    expect(r1.text).toContain("[truncated:");
    expect(r1.omittedLines).toBeGreaterThan(400);
    expect(r1.spillPath).toBeDefined();
    expect(fs.readFileSync(r1.spillPath!, "utf8")).toBe(input);
  });

  it("handles huge single-line multi-byte UTF-8 payloads without corrupting code points", () => {
    const spillDir = makeTempDir();
    // Mix ASCII, CJK (3-byte UTF-8), and emoji (4-byte UTF-8 surrogate pair)
    const unit = "code-测试-🚀-";
    const hugeLine = unit.repeat(2000);
    const result = truncateToolOutput(hugeLine, { maxLines: 50, maxBytes: 1024, spillDir });

    expect(result.truncated).toBe(true);
    expect(result.text).not.toContain("\uFFFD");
    expect(result.omittedBytes).toBeGreaterThan(0);
    expect(result.spillPath).toBeDefined();
    expect(fs.readFileSync(result.spillPath!, "utf8")).toBe(hugeLine);
  });

  it("counts lines accurately including empty strings", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("single")).toBe(1);
    expect(countLines("a\nb\nc")).toBe(3);
  });
});
