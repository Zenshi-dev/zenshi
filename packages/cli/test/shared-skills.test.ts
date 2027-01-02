import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SkillLoader, discoverSkillsAndRules } from "@zenshi/skills";
import { createAgentSession } from "../src/sdk.js";
import { createKnowledgeToolset } from "../src/knowledge-tools.js";

vi.mock("../../skills/dist/index.js", () => import("@zenshi/skills"));

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-skill-runtime-"));
  roots.push(homeDir);
  const cwd = path.join(homeDir, "project");
  const dir = path.join(cwd, ".agents", "skills", "sample");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: sample\ndescription: Read sample\n---\nSample body");
  return { homeDir, cwd, dir };
}

it("reloads the active session's command and compact catalog without changing other instructions", async () => {
  const { homeDir, cwd } = fixture();
  let id = "";
  discoverSkillsAndRules({ homeDir, cwd, includeBuiltins: false, onSkillCandidate: (_, key) => { id = key; } });
  const session = await createAgentSession({
    homeDir, cwd, staticInstructions: "Keep these instructions",
    streamFn: async function* () { yield { type: "done", stopReason: "end_turn" }; },
  });
  try {
    expect(session.agent.stablePrefix.systemPrompt).toContain("sample: Read sample");
    expect((await session.expandSlashSkillPrompt("/sample")).matchedSkill).toBe("sample");
    await session.reloadSkills({ disabledCapabilities: [id] });
    expect(session.agent.stablePrefix.systemPrompt).not.toContain("sample: Read sample");
    expect(session.agent.stablePrefix.systemPrompt).toContain("Keep these instructions");
    expect((await session.expandSlashSkillPrompt("/sample")).matchedSkill).toBeUndefined();
    await session.reloadSkills({ disabledCapabilities: [] });
    expect(session.agent.stablePrefix.systemPrompt).toContain("sample: Read sample");
  } finally {
    await session.close();
  }
});

it("reads discovered skills and protects linked roots from skill_manage mutations", async () => {
  const { homeDir, cwd, dir } = fixture();
  const loader = new SkillLoader({ cwd, homeDir });
  const tools = createKnowledgeToolset({ cwd, homeDir, sessionId: "local", listDiscoveredSkills: async () => loader.skills });
  const manage = tools.tools.find((tool) => tool.schema.name === "skill_manage")!;
  const run = (action: string, name = "sample", scope?: string) => manage.execute({ action, name, scope }, {} as never);
  expect((await run("list")).content).toContain("workspace-agents");
  expect((await run("view")).content).toContain("Sample body");
  const shared = loader.getSkill("zenshi-development")!;
  expect(shared.sourceLayer).toBe("builtin");
  expect((await run("view", "zenshi-development")).content).toContain("# Zenshi plugin development");
  expect((await run("view", "plugin-dev")).isError).toBe(true);
  fs.mkdirSync(path.join(cwd, ".zenshi"));
  fs.symlinkSync(path.dirname(dir), path.join(cwd, ".zenshi", "skills"), "junction");
  expect((await run("delete", "sample", "workspace")).isError).toBe(true);
  expect(fs.existsSync(path.join(dir, "SKILL.md"))).toBe(true);
});
