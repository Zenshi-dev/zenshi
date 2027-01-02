import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { skillDraft } from "../src/shared/skill-editor.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-skill-edit-")));
  roots.push(root);
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  const other = path.join(root, "other");
  for (const dir of [home, cwd, other]) fs.mkdirSync(dir);
  vi.spyOn(os, "homedir").mockReturnValue(home);
  const service = new WorkspaceService({ dataDir: path.join(root, "data"), defaultWorkspacePath: cwd });
  const put = (dir: string, source: string, base = cwd, folder = ".zenshi") => {
    const target = path.join(base, folder, "skills", dir, "SKILL.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
    return target;
  };
  const open = (file: string, project = cwd) => {
    const item = service.listPlugins(project).find((entry) => entry.path && !path.relative(entry.path, file))!;
    const snap = service.readExtensionSource(item.id, project);
    return { item, snap, draft: { ...skillDraft(item, snap), cwd: project } };
  };
  return { home, cwd, other, service, put, open };
}

const source = (name: string, body: string) => `---\nname: ${name}\ndescription: Test\n---\n${body}`;
const text = (file: string) => fs.readFileSync(file, "utf8");

it.runIf(process.platform === "win32")("round-trips a project skill across short and long Windows directory names", () => {
  const { service, cwd, open } = fixture();
  const alias = execFileSync("cmd.exe", ["/d", "/c", "for %I in (.) do @echo %~fsI"], {
    cwd, windowsHide: true, encoding: "utf8",
  }).trim();
  expect(fs.realpathSync.native(alias)).toBe(cwd);
  const item = service.saveCustomSkill({ name: "report_daily", description: "Review", scope: "workspace", cwd: alias, body: "before" });
  expect(item.path).toBe(path.join(cwd, ".zenshi", "skills", "report_daily", "SKILL.md"));
  const { draft } = open(item.path!, alias);
  service.saveCustomSkill({ ...draft, cwd, body: "after" });
  expect(open(item.path!, cwd).draft.body).toContain("after");
});

it.each([65_536, 70_000, 1_600_000])("preserves all %i characters after a structured one-character edit", (size) => {
  const { service, cwd, open } = fixture();
  const created = service.saveCustomSkill({ name: "long", description: "Test", scope: "workspace", cwd, body: "A" });
  const file = created.path!;
  const initial = text(file);
  const doc = initial + "x".repeat(size - initial.length - 4) + "TAIL";
  fs.writeFileSync(file, doc);
  const { snap, draft } = open(file);
  expect(snap.sourceText).toBe(doc);
  expect(() => skillDraft(created, { ...snap, sourceText: doc.slice(0, 65_535) })).toThrow(/complete/);
  expect(draft.body.endsWith("TAIL")).toBe(true);
  service.saveCustomSkill({ ...draft, body: draft.body.replace("A", "B") });
  expect(text(file)).toBe(doc.replace("\nA", "\nB"));
});

it("keeps underscore and dash siblings separate even with different directory and frontmatter names", () => {
  const { service, put, open, cwd } = fixture();
  const under = put("report_daily", source("report_daily", "UNDER"));
  const dash = put("report-daily", source("report-daily", "DASH"));
  const custom = put("Different.Dir", source("workspace_helper", "CUSTOM"));
  const { item, draft } = open(under);
  expect(draft.name).toBe("report_daily");
  expect(draft.edit.id).toBe("local.skill.workspace.report_daily");
  service.togglePlugin(item.id, false, cwd);
  expect(service.saveCustomSkill({ ...draft, body: "NEW" })).toMatchObject({ id: item.id, enabled: false });
  expect(text(under)).toBe(source("report_daily", "NEW"));
  expect(text(dash)).toBe(source("report-daily", "DASH"));
  const second = open(custom);
  service.saveCustomSkill({ ...second.draft, body: "EDIT" });
  expect(text(custom)).toBe(source("workspace_helper", "EDIT"));
  expect(fs.existsSync(path.join(cwd, ".zenshi", "skills", "workspace_helper"))).toBe(false);
});

it("preserves the BOM, comments, command, nested metadata, policy and whitespace across form and source saves", () => {
  const { service, put, open } = fixture();
  const header = ["\uFEFF---", "# comments", "name: review", "description: >", "  This is", "  a review",
    "slash: false", "slashCommand: '/custom'", "invoke: internal", "allowedTools: [read]", "metadata:",
    "  aliases: 'one,two'", "maxContextTokens: 2000", "...", ""].join("\r\n");
  const body = "---\r\n\r\n  Notes  \r\n\r\n尾部  ";
  const file = put("review", header + body);
  const { draft } = open(file);
  expect(draft).toMatchObject({ slash: "/custom", description: "This is a review", body });
  service.saveCustomSkill({ ...draft, body: body.replaceAll("\r\n", "\n").replace("Notes", "First") });
  expect(text(file)).toBe(header + body.replace("Notes", "First"));
  const next = open(file);
  service.saveCustomSkill({ ...next.draft, format: "source", body: next.snap.sourceText.replaceAll("\r\n", "\n").replace("First", "Next") });
  expect(text(file)).toBe(header + body.replace("Notes", "Next"));
  service.saveCustomSkill({ ...open(file).draft, description: "Test: # tag", slash: "/changed" });
  expect(text(file)).toBe(header.replace("description: >\r\n  This is\r\n  a review", 'description: "Test: # tag"')
    .replace("slashCommand: '/custom'", "slashCommand: /changed") + body.replace("Notes", "Next"));
});

it("rejects stale or missing documents, redirects, and creation collisions without modifying either file", () => {
  const { service, put, open, cwd, other } = fixture();
  const initial = source("daily", "ORIGINAL");
  const file = put("daily", initial);
  const sibling = put("daily", initial, other);
  const { draft } = open(file);
  const edit = { ...draft, body: "replacement" };
  for (const override of [{ cwd: other }, { name: "other" }, { scope: "global" as const },
    { edit: { ...draft.edit, path: sibling } }, { edit: { ...draft.edit, revision: "" } },
    { edit: { ...draft.edit, id: "local.skill.workspace.missing" } },
    { format: "source" as const, body: source("other", "BAD") }]) {
    expect(() => service.saveCustomSkill({ ...edit, ...override })).toThrow();
  }
  expect(() => service.saveCustomSkill({ ...edit, edit: undefined, name: "DAILY" })).toThrow(/exists/);
  expect(text(file)).toBe(initial);
  expect(text(sibling)).toBe(initial);
  fs.writeFileSync(file, source("daily", "EXTERNAL"));
  expect(() => service.saveCustomSkill(edit)).toThrow(/changed/);
  expect(text(file)).toBe(source("daily", "EXTERNAL"));
  fs.unlinkSync(file);
  expect(() => service.saveCustomSkill(edit)).toThrow();
  expect(fs.existsSync(file)).toBe(false);
  const invalid = put("daily", "not discoverable");
  expect(() => service.saveCustomSkill({ ...edit, edit: undefined, cwd })).toThrow(/exists/);
  expect(text(invalid)).toBe("not discoverable");
});

it("edits native global, managed global and inherited project files in place", () => {
  const { service, put, open, home, cwd } = fixture();
  const native = put("global-folder", source("workspace_global", "USER"), home);
  const managed = service.saveCustomSkill({ scope: "global", name: "github-workflow", body: "LOCAL", description: "Test" });
  fs.mkdirSync(path.join(cwd, ".git"));
  const nested = path.join(cwd, "nested");
  fs.mkdirSync(nested);
  const project = put("folder", source("ancestor", "PARENT"));
  for (const file of [native, managed.path!, project]) {
    const { draft, item } = open(file, nested);
    expect(draft.scope).toBe(file === project ? "workspace" : "global");
    expect(service.saveCustomSkill({ ...draft, body: "CHANGED" }).id).toBe(item.id);
    expect(text(file).endsWith("CHANGED")).toBe(true);
  }
  expect(fs.existsSync(path.join(nested, ".zenshi"))).toBe(false);
  expect(fs.existsSync(path.join(service.getExtensionsDir(), "skills", "workspace_global"))).toBe(false);
});

it("never promotes shared, linked or partial previews into writable drafts", () => {
  const { service, put, open, cwd, other } = fixture();
  const file = put("link", source("link", "NORMAL"));
  const { item, snap, draft } = open(file);
  expect(() => skillDraft(item, { ...snap, editable: false })).toThrow();
  expect(() => skillDraft(item, { ...snap, skillEdit: undefined })).toThrow();
  expect(() => skillDraft(item, { ...snap, sourceText: "" })).toThrow();
  const external = put("link", source("link", "EXTERNAL"), other);
  fs.rmSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(path.dirname(external), path.dirname(file), "junction");
  expect(() => service.saveCustomSkill({ ...draft, body: "BAD" })).toThrow();
  expect(() => service.saveCustomSkill({ ...draft, edit: undefined, body: "BAD", cwd })).toThrow(/read-only/);
  expect(text(external)).toBe(source("link", "EXTERNAL"));
  const shared = put("demo", source("demo", "SHARED"), cwd, ".agents");
  const entry = service.listPlugins(cwd).find((s) => s.name === "demo")!;
  const preview = service.readExtensionSource(entry.id, cwd);
  expect(() => skillDraft(entry, preview)).toThrow();
  expect(() => service.saveCustomSkill({ ...draft, edit: { ...draft.edit, id: entry.id } })).toThrow();
  expect(text(shared)).toBe(source("demo", "SHARED"));
});

it("rechecks the file after staging and cleans up on conflict", () => {
  const { service, put, open } = fixture();
  const file = put("draft", source("draft", "BEFORE"));
  const { draft } = open(file);
  const sync = fs.fsyncSync;
  vi.spyOn(fs, "fsyncSync").mockImplementationOnce((fd) => {
    sync(fd);
    fs.writeFileSync(file, source("draft", "DURING"));
  });
  expect(() => service.saveCustomSkill({ ...draft, body: "AFTER" })).toThrow(/changed/);
  expect(text(file)).toBe(source("draft", "DURING"));
  expect(fs.readdirSync(path.dirname(file))).toEqual(["SKILL.md"]);
});

it("only adds and removes the explicit command, keeping a disabled slash policy and mixed header/body line endings", () => {
  const { service, put, open } = fixture();
  const header = "---\r\nname: review\r\nslash: false\r\ndescription: Review\r\n---\r\n";
  const file = put("review", header + "a\nb\n");
  service.saveCustomSkill({ ...open(file).draft, slash: "/new", body: "a\nc\n" });
  expect(text(file)).toBe(header.replace("Review\r\n", "Review\r\ncommand: /new\r\n") + "a\nc\n");
  service.saveCustomSkill({ ...open(file).draft, slash: "" });
  const { snap, draft } = open(file);
  service.saveCustomSkill({ ...draft, format: "source", body: snap.sourceText.replaceAll("\r\n", "\n").replace("a\nc", "a\nd") });
  expect(text(file)).toBe(header + "a\nd\n");
});

it("keeps complete preview drafts, scopes and revisions isolated", async () => {
  const client = createDesktopClient();
  const params = { name: "report_daily", description: "Review", scope: "workspace" as const, cwd: "/one", body: "a".repeat(70_000) + "TAIL" };
  const item = await client.invoke("plugins.saveSkill", params);
  await client.invoke("plugins.saveSkill", { ...params, cwd: "/two", body: "OTHER" });
  const read = (cwd: string) => client.invoke("plugins.readExtensionSource", { id: item.id, cwd });
  const draft = skillDraft(item, await read(params.cwd));
  expect(draft.body.endsWith("TAIL")).toBe(true);
  const edit = { ...draft, cwd: params.cwd, body: "updated" };
  await client.invoke("plugins.saveSkill", edit);
  await expect(client.invoke("plugins.saveSkill", edit)).rejects.toThrow(/changed/);
  await expect(client.invoke("plugins.saveSkill", params)).rejects.toThrow(/exists/);
  expect((await read("/two")).sourceText.endsWith("OTHER")).toBe(true);
  expect((await read("/one")).sourceText.endsWith("updated")).toBe(true);
});
