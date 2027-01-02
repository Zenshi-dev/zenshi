import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SkillLoader } from "@zenshi/skills";
import { WorkspaceService } from "../src/main/workspace-service.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-desktop-skills-"));
  roots.push(root);
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  const cwd = path.join(repo, "nested");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(cwd);
  vi.spyOn(os, "homedir").mockReturnValue(home);
  const add = (base: string, description: string) => {
    const dir = path.join(base, ".agents", "skills", "review");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: review\ndescription: ${description}\n---\n${description} body`);
    return dir;
  };
  const global = add(home, "Global");
  const project = add(repo, "Project");
  return { dataDir, cwd, repo, home, global, project };
}

it("persists independent project and user switches, with active project precedence and read-only preview", () => {
  const { dataDir, cwd, repo, home, global, project } = fixture();
  const ws = new WorkspaceService({ dataDir });
  const skills = ws.listPlugins(cwd).filter((item) => item.name === "review");
  expect(skills.map((s) => s.skillOrigin)).toEqual(["workspace-agents", "global-agents"]);
  expect(skills.every((s) => s.skillReadOnly && s.enabled)).toBe(true);
  const local = skills[0]!;
  const user = skills[1]!;
  expect(local.id).not.toBe(user.id);
  expect(ws.readExtensionSource(local.id, cwd)).toMatchObject({ editable: false, sourceText: expect.stringContaining("Project body") });
  expect(ws.listPlugins(home).filter((s) => s.name === "review").map((s) => s.id)).toEqual([user.id]);
  const runtime = (service: WorkspaceService) => new SkillLoader({ cwd, homeDir: home, disabledSkillIds: new Set(service.getDisabledPluginIds()) });
  expect(runtime(ws).getSkill("review")?.description).toBe("Project");
  ws.togglePlugin(local.id, false, cwd);
  const restored = new WorkspaceService({ dataDir });
  expect(runtime(restored).getSkill("review")?.description).toBe("Global");
  expect(restored.uninstallPlugin(user.id, cwd)?.enabled).toBe(false);
  expect(runtime(restored).getSkill("review")).toBeUndefined();
  restored.togglePlugin(local.id, true, repo);
  expect(runtime(restored).getSkill("review")?.description).toBe("Project");
  for (const dir of [project, global]) expect(fs.existsSync(path.join(dir, "SKILL.md"))).toBe(true);
  const guide = restored.listPlugins(cwd).find((s) => s.name === "zenshi-development")!;
  expect(guide).toMatchObject({ source: "builtin", skillReadOnly: true, skillSlash: null });
  expect(restored.readExtensionSource(guide.id, cwd).sourceText).toContain("# Zenshi plugin development");
  restored.togglePlugin(guide.id, false, cwd);
  expect(runtime(restored).getSkill("zenshi-development")).toBeUndefined();
  expect(runtime(restored).resolveSlashInvocation("/plugin")?.skill.name).toBe("plugin-dev");
});

it("never removes a shared directory linked into a native skill root", () => {
  const { dataDir, cwd, repo, project } = fixture();
  const native = path.join(repo, ".zenshi", "skills");
  fs.mkdirSync(native, { recursive: true });
  fs.symlinkSync(project, path.join(native, "review"), "junction");
  const ws = new WorkspaceService({ dataDir });
  const matches = ws.listPlugins(cwd).filter((s) => s.description === "Project");
  expect(matches).toHaveLength(1);
  expect(matches[0]?.skillReadOnly).toBe(true);
  expect(() => ws.saveCustomSkill({ cwd: repo, scope: "workspace", name: "review", description: "Overwrite", body: "Changed" })).toThrow(/read-only/);
  ws.uninstallPlugin(matches[0]!.id, cwd);
  expect(fs.readFileSync(path.join(project, "SKILL.md"), "utf8")).toContain("Project body");
});
