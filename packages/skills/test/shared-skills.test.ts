import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validatePluginManifest } from "@zenshi/plugin-sdk";
import { SkillLoader, resolveDefaultBuiltinSkillsDir } from "../src/index.js";

const roots: string[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-shared-"));
  roots.push(root);
  const homeDir = path.join(root, "home");
  const project = path.join(root, "project");
  const cwd = path.join(project, "sub");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(cwd);
  return { root, homeDir, project, cwd };
}
function write(root: string, name: string, description: string, folder = ".agents") {
  const dir = path.join(root, folder, "skills", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n${folder === ".agents" ? "compatibility: local\n" : ""}---\nBody ${name}`);
  return dir;
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("shared skill discovery", () => {
  it("walks to the repository boundary and resolves disabled candidates before overrides", () => {
    const { root, homeDir, project, cwd } = fixture();
    write(root, "outside", "Outside repository");
    write(project, "review", "Project");
    write(homeDir, "review", "User");
    write(cwd, "review", "Nearest");
    write(cwd, "review", "Native", ".zenshi");
    const ids = new Map<string, string>();
    const disabledSkillIds = new Set<string>();
    const loader = new SkillLoader({ cwd, homeDir, includeBuiltins: false, disabledSkillIds,
      onSkillCandidate: (skill, id) => { ids.set(skill.description, id); },
    });
    expect(loader.skills.map((s) => s.description)).toEqual(["Native"]);
    expect(new Set(ids.values()).size).toBe(4);
    for (const [current, next] of [["Native", "Nearest"], ["Nearest", "Project"], ["Project", "User"]] as const) {
      disabledSkillIds.add(ids.get(current)!);
      loader.reload();
      expect(loader.resolveSlashInvocation("/review")?.skill.description).toBe(next);
    }
    expect(loader.getSkill("review")?.sourceLayer).toBe("global-agents");
    expect(loader.activateSkill("review", { trigger: "model" }).body).toContain("Body review");
    disabledSkillIds.add(ids.get("User")!);
    loader.reload();
    expect(loader.skills).toHaveLength(0);
    expect(loader.renderIndex().text).toBe("");
    expect(loader.resolveSlashInvocation("/review")).toBeUndefined();
  });

  it("deduplicates directory aliases even when the canonical file is disabled", () => {
    const { homeDir, project, cwd } = fixture();
    const target = write(homeDir, "shared", "Once");
    const aliases = path.join(project, ".agents", "skills");
    fs.mkdirSync(aliases, { recursive: true });
    fs.symlinkSync(target, path.join(aliases, "alias"), "junction");
    const ids: string[] = [];
    const disabledSkillIds = new Set<string>();
    const loader = new SkillLoader({ cwd, homeDir, includeBuiltins: false, disabledSkillIds,
      onSkillCandidate: (_, id) => ids.push(id),
    });
    expect(ids).toHaveLength(1);
    expect(loader.skills[0]?.sourceLayer).toBe("workspace-agents");
    expect(loader.overriddenSkills).toHaveLength(0);
    disabledSkillIds.add(ids[0]!);
    loader.reload();
    expect(loader.skills).toHaveLength(0);
    const elsewhere = new SkillLoader({ cwd: homeDir, homeDir, disabledSkillIds, includeBuiltins: false });
    expect(elsewhere.skills).toHaveLength(0);
  });

  it("keeps large shared catalogs in budget without dropping slash access", () => {
    const { homeDir, cwd } = fixture();
    for (let i = 0; i < 45; i++) write(homeDir, `demo-${i}`, "技能说明".repeat(90));
    const loader = new SkillLoader({ cwd, homeDir });
    const index = loader.renderIndex();
    expect(index.budget.totalTokens).toBeLessThan(1000);
    expect(index.includedSkills.some((s) => s.sourceLayer === "global-agents")).toBe(true);
    expect(index.text).toContain("zenshi-development:");
    expect(index.omittedCount).toBe(loader.skills.filter((s) => s.invoke === "auto").length - index.includedSkills.length);
    expect(loader.resolveSlashInvocation("/demo-44")?.skill.name).toBe("demo-44");
  });

  it("ships the read-only development index and a valid example without taking over /plugin", () => {
    const { homeDir, cwd } = fixture();
    const loader = new SkillLoader({ cwd, homeDir });
    expect(loader.renderIndex().text).toContain("zenshi-development:");
    expect(loader.isBodyLoaded("zenshi-development")).toBe(false);
    const active = loader.activateSkill("zenshi-development", { trigger: "model" });
    expect(active.allowedTools).toEqual(["read"]);
    expect(active.exceedsRecommendedBodyBudget).toBe(false);
    expect(active.body).toContain("docs/PLUGIN-DEVELOPMENT.md");
    expect(active.skill.dirPath).toBe(path.join(resolveDefaultBuiltinSkillsDir(), "zenshi-development"));
    const example = loader.readSkillResource("zenshi-development", "references/command.md");
    const manifest = JSON.parse(/```json\s+([\s\S]*?)```/.exec(example)![1]!);
    expect(validatePluginManifest(manifest).ok).toBe(true);
    expect(loader.resolveSlashInvocation("/plugin init")?.skill.invoke).toBe("user-only");
    expect(() => loader.activateSkill("plugin-dev", { trigger: "model" })).toThrow();
  });
});
