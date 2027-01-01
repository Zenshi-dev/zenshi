import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { composeToolGuards, createWorkspaceRestrictedGuard } from "../src/policy.js";
import { bashTool, editTool, readTool, writeTool } from "../src/tools/index.js";

const tempDirs: string[] = [];

function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-tools-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("core primitive: read", () => {
  it("slices large files with exact 1-based line numbers and pagination hints", async () => {
    const cwd = makeWorkDir();
    const lines = Array.from({ length: 300 }, (_, i) => `line content ${i + 1}`);
    fs.writeFileSync(path.join(cwd, "big.txt"), `${lines.join("\n")}\n`, "utf8");

    const res = await readTool.execute({ path: "big.txt", offset: 120, limit: 5 }, { cwd });
    expect(res.isError).toBe(false);
    expect(res.content).toContain("120| line content 120");
    expect(res.content).toContain("124| line content 124");
    expect(res.content).not.toContain("125| line content 125");
    expect(res.content).toContain("showing lines 120-124 of 300");
    expect(res.content).toContain("use offset=125");
  });

  it("detects binary files cleanly without emitting garbage", async () => {
    const cwd = makeWorkDir();
    const bin = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x00, 0x03]);
    fs.writeFileSync(path.join(cwd, "sample.bin"), bin);

    const res = await readTool.execute({ path: "sample.bin" }, { cwd });
    expect(res.isError).toBe(false);
    expect(res.content).toContain("Binary file detected");
    expect(res.metadata?.["binary"]).toBe(true);
  });

  it("detects PNG image files and returns base64 attachment", async () => {
    const cwd = makeWorkDir();
    const tinyPng = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
      "hex",
    );
    fs.writeFileSync(path.join(cwd, "dot.png"), tinyPng);

    const res = await readTool.execute({ path: "dot.png" }, { cwd });
    expect(res.isError).toBe(false);
    expect(res.images).toHaveLength(1);
    expect(res.images?.[0]?.mimeType).toBe("image/png");
    expect(res.images?.[0]?.base64).toBe(tinyPng.toString("base64"));
  });

  it("reports missing file and directory errors cleanly", async () => {
    const cwd = makeWorkDir();
    fs.mkdirSync(path.join(cwd, "subdir"));

    const missing = await readTool.execute({ path: "nope.ts" }, { cwd });
    expect(missing.isError).toBe(true);
    expect(missing.content).toContain("File not found");

    const dirRes = await readTool.execute({ path: "subdir" }, { cwd });
    expect(dirRes.isError).toBe(true);
    expect(dirRes.content).toContain("directory");
  });
});

describe("core primitive: write", () => {
  it("auto-creates parent directories and writes UTF-8 content safely", async () => {
    const cwd = makeWorkDir();
    const content = "const greeting = '你好 Zenshi';\nexport default greeting;\n";

    const res = await writeTool.execute({ path: "nested/deep/hello.ts", content }, { cwd });
    expect(res.isError).toBe(false);
    expect(res.content).toContain("Created");
    expect(fs.readFileSync(path.join(cwd, "nested/deep/hello.ts"), "utf8")).toBe(content);

    const overwrite = await writeTool.execute({ path: "nested/deep/hello.ts", content: "v2\n" }, { cwd });
    expect(overwrite.isError).toBe(false);
    expect(overwrite.content).toContain("Overwrote");
    expect(fs.readFileSync(path.join(cwd, "nested/deep/hello.ts"), "utf8")).toBe("v2\n");
  });
});

describe("core primitive: edit", () => {
  it("replaces unique text, preserves UTF-8 BOM + CRLF, handles $& literally, and returns unified diff", async () => {
    const cwd = makeWorkDir();
    const target = path.join(cwd, "win.ts");
    const initial = "\uFEFFconst a = 1;\r\nconst price = 'old';\r\nconst b = 2;\r\n";
    fs.writeFileSync(target, initial, "utf8");

    // Deliberately pass LF-only oldText/newText with `$&` token against a BOM+CRLF file
    const res = await editTool.execute(
      {
        path: "win.ts",
        oldText: "const price = 'old';",
        newText: "const price = '$&100';\nconst tax = 10;",
      },
      { cwd },
    );

    expect(res.isError).toBe(false);
    expect(res.content).toContain("--- a/win.ts");
    expect(res.content).toContain("+++ b/win.ts");
    expect(res.content).toContain("-const price = 'old';");
    expect(res.content).toContain("+const price = '$&100';");
    expect(res.content).toContain("CRLF+BOM");

    const rawAfter = fs.readFileSync(target);
    // BOM bytes preserved
    expect(rawAfter[0]).toBe(0xef);
    expect(rawAfter[1]).toBe(0xbb);
    expect(rawAfter[2]).toBe(0xbf);
    // CRLF preserved everywhere, `$&` untouched literally
    expect(rawAfter.subarray(3).toString("utf8")).toBe(
      "const a = 1;\r\nconst price = '$&100';\r\nconst tax = 10;\r\nconst b = 2;\r\n",
    );
  });

  it("fails with exact line numbers on ambiguous match unless replaceAll is true", async () => {
    const cwd = makeWorkDir();
    const target = path.join(cwd, "dup.ts");
    fs.writeFileSync(target, "const x = foo;\nconst y = 2;\nconst z = foo;\n", "utf8");

    const ambig = await editTool.execute({ path: "dup.ts", oldText: "foo", newText: "bar" }, { cwd });
    expect(ambig.isError).toBe(true);
    expect(ambig.content).toContain("matched 2 times");
    expect(ambig.content).toContain("1, 3");

    const allRes = await editTool.execute(
      { path: "dup.ts", oldText: "foo", newText: "bar", replaceAll: true },
      { cwd },
    );
    expect(allRes.isError).toBe(false);
    expect(fs.readFileSync(target, "utf8")).toBe("const x = bar;\nconst y = 2;\nconst z = bar;\n");
  });

  it("reports near-match line hint when exact match fails due to indentation", async () => {
    const cwd = makeWorkDir();
    fs.writeFileSync(path.join(cwd, "indent.ts"), "function demo() {\n  return 42;\n}\n", "utf8");

    const res = await editTool.execute(
      { path: "indent.ts", oldText: "    return 42;", newText: "    return 43;" },
      { cwd },
    );
    expect(res.isError).toBe(true);
    expect(res.content).toContain("not found");
    expect(res.content).toContain("line(s): 2");
  });

  it("normalizes @-prefixed and Unicode-space paths on read/edit while preserving real @dirs", async () => {
    const cwd = makeWorkDir();
    fs.writeFileSync(path.join(cwd, "note file.txt"), "hello world\n", "utf8");
    fs.mkdirSync(path.join(cwd, "@scoped"));
    fs.writeFileSync(path.join(cwd, "@scoped", "mod.ts"), "export const v = 1;\n", "utf8");

    // Leading @ mention syntax falls back cleanly to real file
    const r1 = await readTool.execute({ path: "@note\u202ffile.txt" }, { cwd });
    expect(r1.isError).toBe(false);
    expect(r1.content).toContain("1| hello world");

    // Real @scoped directory is matched directly without stripping @
    const r2 = await readTool.execute({ path: "@scoped/mod.ts" }, { cwd });
    expect(r2.isError).toBe(false);
    expect(r2.content).toContain("export const v = 1;");

    // Edit also resolves @-prefixed path cleanly
    const e1 = await editTool.execute(
      { path: "@note\u00a0file.txt", oldText: "hello", newText: "hi" },
      { cwd },
    );
    expect(e1.isError).toBe(false);
    expect(fs.readFileSync(path.join(cwd, "note file.txt"), "utf8")).toBe("hi world\n");
  });

  it("serializes concurrent edits to the same file via per-file mutation queue", async () => {
    const cwd = makeWorkDir();
    const target = path.join(cwd, "concurrent.txt");
    fs.writeFileSync(target, "A=1\nB=1\nC=1\nD=1\n", "utf8");

    const results = await Promise.all([
      editTool.execute({ path: "concurrent.txt", oldText: "A=1", newText: "A=2" }, { cwd }),
      editTool.execute({ path: "concurrent.txt", oldText: "B=1", newText: "B=2" }, { cwd }),
      editTool.execute({ path: "concurrent.txt", oldText: "C=1", newText: "C=2" }, { cwd }),
      editTool.execute({ path: "concurrent.txt", oldText: "D=1", newText: "D=2" }, { cwd }),
    ]);

    for (const r of results) {
      expect(r.isError).toBe(false);
    }
    expect(fs.readFileSync(target, "utf8")).toBe("A=2\nB=2\nC=2\nD=2\n");
  });

  it("supports atomic multi-hunk batch edits[] and resilient trailing-space / smart-quote fallback", async () => {
    const cwd = makeWorkDir();
    const target = path.join(cwd, "batch.ts");
    fs.writeFileSync(
      target,
      "const title = \u201cHello\u201d;   \nconst count = 1;\nconst status = 'idle';\n",
      "utf8",
    );

    const res = await editTool.execute(
      {
        path: "batch.ts",
        edits: [
          { oldText: 'const title = "Hello";', newText: 'const title = "Updated";' },
          { oldText: "const status = 'idle';", newText: "const status = 'ready';" },
        ],
      },
      { cwd },
    );
    expect(res.isError).toBe(false);
    expect(res.content).toContain("2 replacements");
    expect(fs.readFileSync(target, "utf8")).toBe(
      'const title = "Updated";\nconst count = 1;\nconst status = \'ready\';\n',
    );
  });
});

describe("core primitive: bash", () => {
  it("executes UTF-8 commands cleanly, captures exit codes, and truncates huge output", async () => {
    const cwd = makeWorkDir();
    const spillDir = makeWorkDir();

    const utf8Cmd = `node -e "console.log('hello-utf8-测试')"`;
    const okRes = await bashTool.execute({ command: utf8Cmd }, { cwd });
    expect(okRes.isError).toBe(false);
    expect(okRes.content).toContain("hello-utf8-测试");

    const failRes = await bashTool.execute(
      { command: `node -e "console.error('boom'); process.exit(7)"` },
      { cwd },
    );
    expect(failRes.isError).toBe(true);
    expect(failRes.content).toContain("boom");
    expect(failRes.content).toContain("exit code 7");
    expect(failRes.metadata?.["exitCode"]).toBe(7);

    const bigRes = await bashTool.execute(
      { command: `node -e "for (let i = 1; i <= 400; i++) console.log('row-' + i)"` },
      { cwd, outputBudget: { maxLines: 20, maxBytes: 4096, spillDir } },
    );
    expect(bigRes.isError).toBe(false);
    expect(bigRes.truncated).toBe(true);
    expect(bigRes.content).toContain("row-1");
    expect(bigRes.content).toContain("row-400");
    expect(bigRes.spillPath).toBeDefined();
    expect(fs.existsSync(bigRes.spillPath!)).toBe(true);
  }, 20_000);

  it("terminates running child process tree cleanly on AbortSignal and timeout", async () => {
    const cwd = makeWorkDir();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 350);

    const started = Date.now();
    const abortedRes = await bashTool.execute(
      { command: `node -e "setTimeout(() => console.log('late'), 15000)"`, timeoutMs: 10_000 },
      { cwd, signal: ac.signal },
    );
    const elapsed = Date.now() - started;

    expect(abortedRes.isError).toBe(true);
    expect(abortedRes.content).toContain("aborted");
    expect(elapsed).toBeLessThan(6_000);

    const timedOutRes = await bashTool.execute(
      { command: `node -e "setTimeout(() => console.log('too-late'), 15000)"`, timeoutMs: 350 },
      { cwd },
    );
    expect(timedOutRes.isError).toBe(true);
    expect(timedOutRes.content).toContain("timed out");
  }, 20_000);
});

describe("ToolGuard composition and workspace-restricted policy", () => {
  it("fails closed when a single composed guard throws", async () => {
    const cwd = makeWorkDir();
    const composed = composeToolGuards({
      name: "broken-guard",
      beforeToolCall() {
        throw new Error("single guard crashed");
      },
    });

    const decision = await composed.beforeToolCall?.({
      toolCallId: "tc-single",
      toolName: "read",
      args: { path: "inside/file.ts" },
      cwd,
      turnIndex: 0,
    });

    expect(decision?.action).toBe("deny");
    expect(decision?.reason).toContain('ToolGuard "broken-guard" failed (fail-closed)');
    expect(decision?.reason).toContain("single guard crashed");
  });

  it("blocks paths escaping workspace root and fails closed if a guard throws", async () => {
    const cwd = makeWorkDir();
    const wsGuard = createWorkspaceRestrictedGuard(cwd);

    const denied = await wsGuard.beforeToolCall?.({
      toolCallId: "tc-1",
      toolName: "read",
      args: { path: "../outside.txt" },
      cwd,
      turnIndex: 0,
    });
    expect(denied?.action).toBe("deny");

    const allowed = await wsGuard.beforeToolCall?.({
      toolCallId: "tc-2",
      toolName: "read",
      args: { path: "inside/file.ts" },
      cwd,
      turnIndex: 0,
    });
    expect(allowed?.action).toBe("allow");

    const throwing = composeToolGuards(wsGuard, {
      name: "broken-guard",
      beforeToolCall() {
        throw new Error("policy engine crashed");
      },
    });
    const failClosed = await throwing.beforeToolCall?.({
      toolCallId: "tc-3",
      toolName: "read",
      args: { path: "inside/file.ts" },
      cwd,
      turnIndex: 0,
    });
    expect(failClosed?.action).toBe("deny");
    expect(failClosed?.reason).toContain("fail-closed");
  });
});

function buildMinimalZip(entries: readonly { readonly name: string; readonly content: string }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.from(entry.content, "utf8");
    const compressed = zlib.deflateRawSync(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt32LE(localOffset, 42);

    localParts.push(localHeader, nameBuf, compressed);
    centralParts.push(centralHeader, nameBuf);
    localOffset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

describe("core primitive: read native PDF & Office (.docx / .xlsx / .pptx) extraction", () => {
  it("extracts multi-page FlateDecode PDF text and slices exact page ranges via pages='2'", async () => {
    const cwd = makeWorkDir();
    const s1 = zlib.deflateSync(Buffer.from("BT /F1 12 Tf 72 720 Td (Page One Overview) Tj ET", "latin1"));
    const s2 = zlib.deflateSync(Buffer.from("BT /F1 12 Tf 72 720 Td [(Page Two ) -180 (Architecture)] TJ ET", "latin1"));
    const pdfParts: Buffer[] = [
      Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n", "latin1"),
      Buffer.from("2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n", "latin1"),
      Buffer.from("3 0 obj << /Type /Page /Parent 2 0 R /Contents 5 0 R >> endobj\n", "latin1"),
      Buffer.from("4 0 obj << /Type /Page /Parent 2 0 R /Contents 6 0 R >> endobj\n", "latin1"),
      Buffer.from(`5 0 obj << /Length ${s1.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      s1,
      Buffer.from("\nendstream\nendobj\n", "latin1"),
      Buffer.from(`6 0 obj << /Length ${s2.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      s2,
      Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1"),
    ];
    fs.writeFileSync(path.join(cwd, "spec.pdf"), Buffer.concat(pdfParts));

    const allPages = await readTool.execute({ path: "spec.pdf" }, { cwd });
    expect(allPages.isError).toBe(false);
    expect(allPages.content).toContain("--- Page 1 ---");
    expect(allPages.content).toContain("Page One Overview");
    expect(allPages.content).toContain("--- Page 2 ---");
    expect(allPages.content).toContain("Page Two");
    expect(allPages.content).toContain("Architecture");

    const pageTwoOnly = await readTool.execute({ path: "spec.pdf", pages: "2" }, { cwd });
    expect(pageTwoOnly.isError).toBe(false);
    expect(pageTwoOnly.content).not.toContain("Page One Overview");
    expect(pageTwoOnly.content).toContain("--- Page 2 ---");
    expect(pageTwoOnly.content).toContain("Architecture");
  });

  it("extracts structured text from .docx, .xlsx, and .pptx OOXML archives", async () => {
    const cwd = makeWorkDir();

    // .docx
    fs.writeFileSync(
      path.join(cwd, "brief.docx"),
      buildMinimalZip([
        {
          name: "word/document.xml",
          content:
            '<w:document><w:body><w:p><w:r><w:t>Zenshi Product Spec</w:t></w:r></w:p><w:p><w:r><w:t>Zero-amnesia compaction &amp; Canvas2D routing.</w:t></w:r></w:p></w:body></w:document>',
        },
      ]),
    );
    const docxRes = await readTool.execute({ path: "brief.docx" }, { cwd });
    expect(docxRes.isError).toBe(false);
    expect(docxRes.content).toContain("Zenshi Product Spec");
    expect(docxRes.content).toContain("Zero-amnesia compaction & Canvas2D routing.");

    // .xlsx
    fs.writeFileSync(
      path.join(cwd, "metrics.xlsx"),
      buildMinimalZip([
        {
          name: "xl/workbook.xml",
          content: '<workbook><sheets><sheet name="Latency" sheetId="1"/></sheets></workbook>',
        },
        {
          name: "xl/sharedStrings.xml",
          content: "<sst><si><t>RouteCanvas</t></si><si><t>120fps</t></si></sst>",
        },
        {
          name: "xl/worksheets/sheet1.xml",
          content:
            '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1"><v>1.8</v></c></row></sheetData></worksheet>',
        },
      ]),
    );
    const xlsxRes = await readTool.execute({ path: "metrics.xlsx" }, { cwd });
    expect(xlsxRes.isError).toBe(false);
    expect(xlsxRes.content).toContain("## Sheet: Latency");
    expect(xlsxRes.content).toContain("RouteCanvas\t120fps\t1.8");

    // .pptx
    fs.writeFileSync(
      path.join(cwd, "roadmap.pptx"),
      buildMinimalZip([
        {
          name: "ppt/slides/slide1.xml",
          content: "<p:sld><a:p><a:r><a:t>Slide 1 Headline</a:t></a:r></a:p></p:sld>",
        },
        {
          name: "ppt/slides/slide2.xml",
          content: "<p:sld><a:p><a:r><a:t>Slide 2 Benchmarks</a:t></a:r></a:p></p:sld>",
        },
      ]),
    );
    const pptxRes = await readTool.execute({ path: "roadmap.pptx", pages: "2" }, { cwd });
    expect(pptxRes.isError).toBe(false);
    expect(pptxRes.content).not.toContain("Slide 1 Headline");
    expect(pptxRes.content).toContain("--- Slide 2 ---");
    expect(pptxRes.content).toContain("Slide 2 Benchmarks");
  });
});
