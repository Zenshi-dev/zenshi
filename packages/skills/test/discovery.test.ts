import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverSkillsAndRules } from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeSkill(
  rootDir: string,
  relDir: string,
  name: string,
  description: string,
  extraFrontmatter = "",
): string {
  const dir = path.join(rootDir, relDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "SKILL.md");
  const lines = [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    ...(extraFrontmatter ? [extraFrontmatter] : []),
    "---",
    `# ${name}`,
    `Body for ${description}`,
  ];
  fs.writeFileSync(file, lines.join("\n"), "utf8");
  return file;
}

function writeFile(filePath: string, content: string): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("5-level priority discovery engine", () => {
  it("enforces exact 1 > 2 > 3 > 4 > 5 override precedence and records shadowed skills", () => {
    const root = createTempDir("zenshi-disc-prio-");
    const repo = path.join(root, "repo");
    const subPkg = path.join(repo, "packages", "app");
    const globalDir = path.join(root, "global-zenshi");
    const builtinDir = path.join(root, "builtin-skills");
    const wsDeclaredDir = path.join(root, "ws-declared-pool");
    const globalDeclaredDir = path.join(root, "global-declared-pool");

    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    fs.mkdirSync(subPkg, { recursive: true });

    // Outside .git root — MUST NOT be discovered!
    writeSkill(root, ".zenshi/skills/outside-repo", "outside-repo", "Must never leak outside git");

    // Priority 1 (subdir closer to cwd beats repo root)
    writeSkill(subPkg, ".zenshi/skills/shared", "shared", "from-p1-subdir");
    writeSkill(repo, ".zenshi/skills/shared", "shared", "from-p1-root");

    // Priority 2 (workspace declared skills.json)
    writeSkill(wsDeclaredDir, "shared", "shared", "from-p2-ws-declared");
    writeSkill(wsDeclaredDir, "p2-winner", "p2-winner", "from-p2-ws-declared");
    writeFile(
      path.join(repo, ".zenshi", "skills.json"),
      JSON.stringify({
        entries: [{ path: wsDeclaredDir }],
      }),
    );

    // Priority 3 (global ~/.zenshi/skills)
    writeSkill(globalDir, "skills/p2-winner", "p2-winner", "from-p3-global");
    writeSkill(globalDir, "skills/p3-winner", "p3-winner", "from-p3-global");

    // Priority 4 (builtin mounted explicitly by name — stray-unmounted MUST NOT be scanned)
    writeSkill(builtinDir, "p3-winner", "p3-winner", "from-p4-builtin");
    writeSkill(builtinDir, "p4-winner", "p4-winner", "from-p4-builtin");
    writeSkill(builtinDir, "stray-unmounted", "stray-unmounted", "should-not-blind-scan");

    // Priority 5 (global declared skills.json)
    writeSkill(globalDeclaredDir, "p4-winner", "p4-winner", "from-p5-global-declared");
    writeSkill(globalDeclaredDir, "p5-winner", "p5-winner", "from-p5-global-declared");
    writeFile(
      path.join(globalDir, "skills.json"),
      JSON.stringify({
        entries: [{ path: globalDeclaredDir }],
      }),
    );

    const result = discoverSkillsAndRules({
      cwd: subPkg,
      globalDir,
      builtinSkillsDir: builtinDir,
      builtinSkillNames: ["p3-winner", "p4-winner"],
    });

    const byName = new Map(result.skills.map((s) => [s.name, s]));

    expect(byName.get("outside-repo")).toBeUndefined();
    expect(byName.get("stray-unmounted")).toBeUndefined();

    expect(byName.get("shared")?.description).toBe("from-p1-subdir");
    expect(byName.get("shared")?.priority).toBe(1);
    expect(byName.get("shared")?.sourceLayer).toBe("workspace-hierarchical");

    expect(byName.get("p2-winner")?.description).toBe("from-p2-ws-declared");
    expect(byName.get("p2-winner")?.priority).toBe(2);

    expect(byName.get("p3-winner")?.description).toBe("from-p3-global");
    expect(byName.get("p3-winner")?.priority).toBe(3);

    expect(byName.get("p4-winner")?.description).toBe("from-p4-builtin");
    expect(byName.get("p4-winner")?.priority).toBe(4);

    expect(byName.get("p5-winner")?.description).toBe("from-p5-global-declared");
    expect(byName.get("p5-winner")?.priority).toBe(5);

    // Shadowed overrides must be recorded
    const sharedOverrides = result.overriddenSkills.filter((o) => o.name === "shared");
    expect(sharedOverrides.length).toBe(2);
    expect(sharedOverrides.every((o) => o.winnerPriority === 1)).toBe(true);
  });

  it("supports skills.json inherits (with cycle protection), literal include_only/exclude, and strict 1-level scanning", () => {
    const root = createTempDir("zenshi-disc-cfg-");
    const repo = path.join(root, "repo");
    const poolA = path.join(root, "pool-a");
    const poolB = path.join(root, "pool-b");

    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });

    writeSkill(poolA, "alpha", "alpha", "Alpha skill");
    writeSkill(poolA, "beta", "beta", "Beta skill");
    writeSkill(poolA, "gamma", "gamma", "Gamma skill");
    // Level-2 nested skill inside poolA — MUST NOT be discovered by 1-level scan!
    writeSkill(poolA, "nested/deep-skill", "deep-skill", "Should not be scanned");

    writeSkill(poolB, "inherited-ok", "inherited-ok", "Inherited skill");
    writeSkill(poolB, "inherited-drop", "inherited-drop", "Excluded inherited skill");

    const baseCfgPath = path.join(root, "base-skills.json");
    const wsCfgPath = path.join(repo, ".zenshi", "skills.json");

    // Mutual inherits cycle between wsCfgPath and baseCfgPath
    writeFile(
      baseCfgPath,
      JSON.stringify({
        inherits: [wsCfgPath],
        entries: [
          {
            path: poolB,
            exclude: ["inherited-drop"],
          },
        ],
      }),
    );

    // Literal include_only containing ".*" must NOT act as regex wildcard!
    writeFile(
      wsCfgPath,
      JSON.stringify({
        inherits: [baseCfgPath],
        entries: [
          {
            path: poolA,
            include_only: ["alpha", "beta", ".*"],
            exclude: ["beta"],
          },
        ],
      }),
    );

    const result = discoverSkillsAndRules({
      cwd: repo,
      globalDir: path.join(root, "empty-global"),
      includeBuiltins: false,
    });

    const names = result.skills.map((s) => s.name).sort();
    expect(names).toEqual(["alpha", "inherited-ok"]);
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
  });

  it("deduplicates skills and rules by resolved canonical realpath (including symlinks/junctions)", () => {
    const root = createTempDir("zenshi-disc-dedup-");
    const repo = path.join(root, "repo");
    const globalDir = path.join(root, "global");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });

    const realSkillFile = writeSkill(
      repo,
      ".zenshi/skills/canonical-skill",
      "canonical-skill",
      "Single physical skill file",
    );
    const realRuleFile = writeFile(
      path.join(repo, ".zenshi", "rules", "style.md"),
      "# Style rule\nKeep code concise.\n",
    );

    // Point workspace skills.json at the exact same directory AND create a directory junction/symlink if supported
    writeFile(
      path.join(repo, ".zenshi", "skills.json"),
      JSON.stringify({
        entries: [path.join(repo, ".zenshi", "skills")],
      }),
    );

    // Also link the same skill directory into global/skills via junction (Windows-safe) or symlink
    const globalSkillsDir = path.join(globalDir, "skills");
    const globalRulesDir = path.join(globalDir, "rules");
    fs.mkdirSync(globalSkillsDir, { recursive: true });
    fs.mkdirSync(globalRulesDir, { recursive: true });

    const linkedSkillDir = path.join(globalSkillsDir, "canonical-skill-link");
    fs.symlinkSync(
      path.dirname(realSkillFile),
      linkedSkillDir,
      process.platform === "win32" ? "junction" : "dir",
    );

    // Try hard link for rule file (works without admin privileges on Windows NTFS and POSIX)
    const linkedRuleFile = path.join(globalRulesDir, "style-dup.md");
    let createdRuleAlias = false;
    try {
      fs.symlinkSync(realRuleFile, linkedRuleFile, "file");
      createdRuleAlias = true;
    } catch {
      // On Windows without Developer Mode, file symlinks may require elevation;
      // directory junction for rules still exercises realpath dedup cleanly.
      const altRulesDir = path.join(root, "rules-junction-test");
      fs.symlinkSync(
        path.dirname(realRuleFile),
        altRulesDir,
        process.platform === "win32" ? "junction" : "dir",
      );
      expect(fs.realpathSync(path.join(altRulesDir, "style.md"))).toBe(
        fs.realpathSync(realRuleFile),
      );
    }

    const result = discoverSkillsAndRules({
      cwd: repo,
      globalDir,
      includeBuiltins: false,
    });

    const canonicalMatches = result.skills.filter((s) => s.name === "canonical-skill");
    expect(canonicalMatches).toHaveLength(1);
    // Exact same physical file should be deduplicated, NOT counted as an override conflict
    expect(result.overriddenSkills.filter((o) => o.name === "canonical-skill")).toHaveLength(0);

    if (createdRuleAlias) {
      expect(result.rules).toHaveLength(1);
    } else {
      expect(result.rules).toHaveLength(1);
      expect(result.rules[0]?.realPath).toBe(fs.realpathSync(realRuleFile));
    }
  });
});
