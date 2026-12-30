import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createSearchTools,
  globFiles,
  globTool,
  grepFiles,
  grepTool,
  isBinaryBuffer,
} from "../src/index.js";

const tempDirs: string[] = [];

function createFixtureWorkspace(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-search-test-"));
  tempDirs.push(root);

  const write = (rel: string, content: string | Buffer): void => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };

  write(
    ".gitignore",
    [
      "# Build outputs",
      "dist/",
      "*.log",
      "!important.log",
      "secrets/*.txt",
    ].join("\n"),
  );

  write("src/alpha.ts", 'export const greeting = "hello world";\nexport const version = 1;\n');
  write("src/beta.tsx", 'export function Panel() { return "Hello Panel"; }\n');
  write("src/nested/.gitignore", "generated.ts\n");
  write("src/nested/keep.ts", "export const token = 42;\nexport const needle = 'MATCH_ME';\n");
  write("src/nested/generated.ts", "export const needle = 'IGNORED_BY_NESTED_GITIGNORE';\n");
  write("docs/guide.md", "# Guide\nFind MATCH_ME in documentation.\n");
  write("dist/bundle.js", "const needle = 'IGNORED_DIST';\n");
  write("debug.log", "MATCH_ME inside ignored log\n");
  write("important.log", "MATCH_ME inside negated log\n");
  write("secrets/key.txt", "MATCH_ME inside ignored secrets\n");
  write(".git/HEAD", "ref: refs/heads/main\nMATCH_ME\n");
  write("node_modules/dep/index.js", "export const needle = 'MATCH_ME_NODE_MODULES';\n");
  // Binary files: explicit extension + extensionless file with NUL bytes
  write("assets/logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x4d, 0x41, 0x54, 0x43, 0x48]));
  write("src/rawdata.dat", Buffer.from([0x4d, 0x41, 0x54, 0x43, 0x48, 0x5f, 0x4d, 0x45, 0x00, 0x01, 0x02]));

  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("@zenshi/bundle-search — glob & grep", () => {
  it("exports opt-in glob and grep tools compatible with @zenshi/core", () => {
    const tools = createSearchTools();
    expect(tools.map((t) => t.schema.name)).toEqual(["glob", "grep"]);
  });

  it("globFiles respects root + nested .gitignore, negation rules, and skips .git/node_modules", () => {
    const root = createFixtureWorkspace();

    const tsResult = globFiles({ cwd: root, pattern: "**/*.ts" });
    expect(tsResult.matches.map((m) => m.relativePath)).toEqual([
      "src/alpha.ts",
      "src/nested/keep.ts",
    ]);
    expect(tsResult.truncated).toBe(false);

    // Brace expansion across extensions
    const multiExt = globFiles({ cwd: root, pattern: "**/*.{ts,tsx,md}" });
    expect(multiExt.matches.map((m) => m.relativePath)).toEqual([
      "docs/guide.md",
      "src/alpha.ts",
      "src/beta.tsx",
      "src/nested/keep.ts",
    ]);

    // Negated .gitignore rule keeps important.log while excluding debug.log
    const logs = globFiles({ cwd: root, pattern: "*.log" });
    expect(logs.matches.map((m) => m.relativePath)).toEqual(["important.log"]);

    // includeIgnored surfaces gitignored files while still skipping .git and node_modules
    const allLogs = globFiles({ cwd: root, pattern: "*.log", includeIgnored: true });
    expect(allLogs.matches.map((m) => m.relativePath)).toEqual(["debug.log", "important.log"]);

    const allFiles = globFiles({ cwd: root, pattern: "**/*", includeIgnored: true });
    expect(allFiles.matches.some((m) => m.relativePath.includes("node_modules"))).toBe(false);
    expect(allFiles.matches.some((m) => m.relativePath.startsWith(".git/"))).toBe(false);
  });

  it("globTool enforces deterministic maxResults truncation", async () => {
    const root = createFixtureWorkspace();
    const res = await globTool.execute(
      { pattern: "**/*", maxResults: 2 },
      { cwd: root },
    );
    expect(res.isError).toBe(false);
    expect(res.truncated).toBe(true);
    expect(res.content).toContain("truncated at 2 matches");
  });

  it("grepFiles runs regex & literal search, skips binary/ignored files, and reports accurate line numbers", () => {
    const root = createFixtureWorkspace();

    const hitResult = grepFiles({ cwd: root, pattern: "MATCH_ME" });
    expect(hitResult.filesSkippedBinary).toBeGreaterThanOrEqual(2);
    expect(hitResult.matches.map((m) => `${m.file}:${m.line}`)).toEqual([
      "docs/guide.md:2",
      "important.log:1",
      "src/nested/keep.ts:2",
    ]);

    // Case-insensitive regex with include glob filter
    const helloResult = grepFiles({
      cwd: root,
      pattern: "hello\\s+(world|panel)",
      caseInsensitive: true,
      include: "src/**/*.{ts,tsx}",
    });
    expect(helloResult.matches.map((m) => `${m.file}:${m.line}`)).toEqual([
      "src/alpha.ts:1",
      "src/beta.tsx:1",
    ]);

    // Context lines + single-file path scoping
    const scoped = grepFiles({
      cwd: root,
      path: "src/nested/keep.ts",
      pattern: "MATCH_ME",
      contextLines: 1,
    });
    expect(scoped.matches).toHaveLength(1);
    expect(scoped.matches[0]?.before).toEqual(["export const token = 42;"]);
  });

  it("grepTool executes cleanly and handles invalid regex gracefully", async () => {
    const root = createFixtureWorkspace();

    const ok = await grepTool.execute(
      { pattern: "token = 42", fixedStrings: true },
      { cwd: root },
    );
    expect(ok.isError).toBe(false);
    expect(ok.content).toContain("src/nested/keep.ts:1:");

    const badRegex = await grepTool.execute({ pattern: "[unclosed" }, { cwd: root });
    expect(badRegex.isError).toBe(true);
    expect(badRegex.content).toContain("grep error:");
  });

  it("isBinaryBuffer accurately distinguishes UTF-8 text from binary payloads", () => {
    expect(isBinaryBuffer(Buffer.from("plain utf-8 文本\n", "utf8"))).toBe(false);
    expect(isBinaryBuffer(Buffer.from([0x00, 0x01, 0x02, 0x03]))).toBe(true);
  });

  it("inherits root and intermediate .gitignore rules when narrowing search to a subdirectory", async () => {
    const root = createFixtureWorkspace();
    // Place files inside src/ and src/nested/ matching root .gitignore (*.log) & intermediate .gitignore (generated.ts)
    fs.writeFileSync(path.join(root, "src", "debug.log"), "MATCH_ME in root-ignored log\n", "utf8");
    fs.writeFileSync(
      path.join(root, "src", "nested", "trace.log"),
      "MATCH_ME in deep root-ignored log\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(root, "src", "app.ts"),
      "export const tag = 'MATCH_ME';\n",
      "utf8",
    );

    // Narrowing grepFiles to `src` must still honor root `.gitignore` (`*.log`) and `src/nested/.gitignore` (`generated.ts`)
    const grepInSrc = grepFiles({ cwd: root, path: "src", pattern: "MATCH_ME" });
    expect(grepInSrc.matches.map((m) => m.file)).toEqual([
      "src/app.ts",
      "src/nested/keep.ts",
    ]);

    // Narrowing even deeper to `src/nested` inherits BOTH root `.gitignore` (`*.log`) and `src/nested/.gitignore` (`generated.ts`)
    const grepInNested = grepFiles({ cwd: root, path: "src/nested", pattern: "MATCH_ME" });
    expect(grepInNested.matches.map((m) => m.file)).toEqual(["src/nested/keep.ts"]);

    // Narrowing globTool / globFiles to `src` also inherits root `.gitignore` (`*.log`) and `src/nested/.gitignore`
    const globInSrc = await globTool.execute(
      { pattern: "**/*", path: "src" },
      { cwd: root },
    );
    expect(globInSrc.isError).toBe(false);
    expect(globInSrc.content).toContain("app.ts");
    expect(globInSrc.content).toContain("nested/keep.ts");
    expect(globInSrc.content).not.toContain("debug.log");
    expect(globInSrc.content).not.toContain("trace.log");
    expect(globInSrc.content).not.toContain("generated.ts");

    const globInNested = globFiles({ cwd: root, path: "src/nested", pattern: "**/*" });
    expect(globInNested.matches.map((m) => m.relativePath)).toEqual(["keep.ts"]);
  });
});
