import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_SKILL_NAMES,
  FrontmatterParseError,
  parseSkillDocument,
  parseSkillFrontmatter,
  readSkillFrontmatterFromFile,
  resolveDefaultBuiltinSkillsDir,
} from "../src/index.js";

describe("frontmatter parser", () => {
  it("parses complete SKILL.md frontmatter including block lists, nested metadata, and escapes", () => {
    const doc = [
      "\uFEFF---",
      "name: custom-audit",
      'description: "Audit modules with \\"strict\\" checks"',
      "invoke: user-only # high cost skill",
      "slash: true",
      "allowedTools:",
      "  - read",
      "  - bash",
      "metadata:",
      "  icon: shield",
      "  category: quality",
      "  command: audit",
      "maxContextTokens: 1500",
      "---",
      "",
      "# Custom Audit",
      "Body instructions live here.",
    ].join("\r\n");

    const parsed = parseSkillDocument(doc, "custom-audit/SKILL.md");
    expect(parsed.frontmatter).toEqual({
      name: "custom-audit",
      description: 'Audit modules with "strict" checks',
      invoke: "user-only",
      slash: true,
      allowedTools: ["read", "bash"],
      metadata: {
        icon: "shield",
        category: "quality",
        command: "audit",
      },
      maxContextTokens: 1500,
    });
    expect(parsed.body).toBe("# Custom Audit\nBody instructions live here.");
    expect(parsed.bodyStartLine).toBe(15);
  });

  it("parses flow arrays, flow objects, folded scalars, and internal default slash=false", () => {
    const doc = [
      "---",
      "name: internal_helper",
      "description: >",
      "  Internal helper for",
      "  background synthesis.",
      "invoke: internal",
      "allowedTools: [read, edit]",
      "metadata: { icon: cpu, category: internal }",
      "---",
      "Helper body.",
    ].join("\n");

    const fm = parseSkillFrontmatter(doc);
    expect(fm.name).toBe("internal_helper");
    expect(fm.description).toBe("Internal helper for background synthesis.");
    expect(fm.invoke).toBe("internal");
    expect(fm.slash).toBe(false);
    expect(fm.allowedTools).toEqual(["read", "edit"]);
    expect(fm.metadata).toEqual({ icon: "cpu", category: "internal" });
  });

  it("strictly rejects invalid or malformed frontmatter", () => {
    expect(() => parseSkillFrontmatter("# No frontmatter")).toThrow(FrontmatterParseError);
    expect(() => parseSkillFrontmatter("---\nname: test\ndescription: missing close")).toThrow(
      FrontmatterParseError,
    );
    expect(() =>
      parseSkillFrontmatter("---\nname: Bad Name\ndescription: ok\n---\n"),
    ).toThrow(/Invalid skill name/);
    expect(() =>
      parseSkillFrontmatter("---\nname: ok\ndescription: ok\ninvoke: bogus\n---\n"),
    ).toThrow(/Invalid frontmatter 'invoke'/);
    expect(() =>
      parseSkillFrontmatter("---\nname: ok\ndescription: ok\nslash: yes\n---\n"),
    ).toThrow(/Invalid frontmatter 'slash'/);
    expect(() =>
      parseSkillFrontmatter("---\nname: ok\ndescription: ok\nallowedTools: read\n---\n"),
    ).toThrow(/allowedTools/);
    expect(() =>
      parseSkillFrontmatter("---\nname: ok\ndescription: ok\nunknownKey: 123\n---\n"),
    ).toThrow(/Unknown frontmatter key/);
    expect(() =>
      parseSkillFrontmatter("---\nname: ok\ndescription: ok\nunknownKey: 123\n---\n", {
        allowUnknownKeys: true,
      }),
    ).not.toThrow();
  });

  it("reads only the frontmatter header from disk via readSkillFrontmatterFromFile", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-fm-"));
    try {
      const file = path.join(tmpDir, "SKILL.md");
      const hugeBody = "x".repeat(64_000);
      fs.writeFileSync(
        file,
        `---\nname: huge-skill\ndescription: Compact frontmatter over large body.\ninvoke: auto\n---\n${hugeBody}`,
        "utf8",
      );
      const fm = readSkillFrontmatterFromFile(file, 512);
      expect(fm.name).toBe("huge-skill");
      expect(fm.description).toBe("Compact frontmatter over large body.");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses all 9 real built-in SKILL.md files cleanly with zero errors", () => {
    const builtinDir = resolveDefaultBuiltinSkillsDir();
    for (const skillName of BUILTIN_SKILL_NAMES) {
      const filePath = path.join(builtinDir, skillName, "SKILL.md");
      expect(fs.existsSync(filePath), `Missing built-in skill ${filePath}`).toBe(true);
      const parsed = parseSkillDocument(fs.readFileSync(filePath, "utf8"), filePath);
      expect(parsed.frontmatter.name).toBe(skillName);
      expect(parsed.frontmatter.description.length).toBeGreaterThan(10);
      expect(parsed.body.length).toBeGreaterThan(100);
    }
  });
});
