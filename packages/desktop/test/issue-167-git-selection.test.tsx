import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import type { WorkspaceGitStatus } from "../src/shared/contracts.js";
import { gitHunkPatches } from "../src/shared/git-hunks.js";
import { FilesChangedTab, parseUnifiedDiff } from "../src/renderer/components/aux-pane/FilesChangedTab.js";
import type { ZenshiDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

let sandbox: string;
let root: string;
let app: string;
let service: WorkspaceService;
const git = (...args: string[]) => execFileSync("git", args, {
  cwd: root, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
});
const write = (name: string, text: string) => {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (name: string) => fs.readFileSync(path.join(root, name), "utf8");
function commit() {
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.invalid", "commit", "-qm", "baseline");
}
function row(status: WorkspaceGitStatus, name: string) {
  const file = status.files.find((f) => f.path === name);
  expect(file, name).toBeDefined();
  return file!;
}
function renderFile(status: WorkspaceGitStatus, name: string) {
  return renderToStaticMarkup(
    <I18nProvider mode="en-US">
      <FilesChangedTab gitStatus={{ ...status, files: [row(status, name)] }}
        client={{ invoke: vi.fn() } as unknown as ZenshiDesktopClient}
        onOpenInEditor={vi.fn()} onOpenInBrowser={vi.fn()} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  sandbox = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "git-selection-")));
  root = path.join(sandbox, "repo with spaces");
  app = path.join(root, "app");
  vi.stubEnv("HOME", sandbox);
  vi.stubEnv("USERPROFILE", sandbox);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(sandbox, "empty-config"));
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) vi.stubEnv(key, undefined);
  fs.mkdirSync(app, { recursive: true });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "diff.relative", "true");
  git("config", "diff.mnemonicPrefix", "true");
  service = new WorkspaceService({ dataDir: path.join(sandbox, "data"), defaultWorkspacePath: app,
    marketplaceFetch: vi.fn(async () => new Response("[]")) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

describe("#167 exact Git selections", () => {
  it("keeps the repository diff but prevents parent and sibling actions in a nested project", async () => {
    const names = ["notes.txt", "app/notes.txt", "app/app/notes.txt", "app-other/notes.txt"];
    for (const name of names) write(name, `base: ${name}\n`);
    commit();
    for (const name of names) write(name, `edit: ${name}\n`);
    const status = await service.getGitStatus(app);
    expect(status.cwd).toBe(app);
    expect(status.repositoryRoot).toBe(root);
    for (const name of names) expect(row(status, name).diff).toContain(`+edit: ${name}\n`);
    const selected = "app/notes.txt";
    expect(row(status, selected).openPath).toBe(path.join(app, "notes.txt"));
    expect(row(status, "notes.txt")).toMatchObject({ readOnly: true, openPath: null });
    const html = renderFile(status, "notes.txt");
    expect(html).toContain("Read-only");
    expect(html).not.toMatch(/Discard|Revert Hunk|Stage All|Open in Editor/);
    expect(renderFile(status, selected)).toContain("Discard");
    await expect(service.gitDiscard(app, { paths: ["notes.txt"] })).rejects.toThrow();
    await expect(service.gitStage(app, [selected, "app-other/notes.txt"], true)).rejects.toThrow();
    expect(git("diff", "--cached", "--name-only")).toBe("");
    const staged = await service.gitStage(app, [selected], true);
    expect(row(staged, selected).staged).toBe(true);
    expect(row(staged, selected).diff).toContain("+edit: app/notes.txt");
    expect(git("diff", "--cached", "--name-only")).toBe(`${selected}\n`);
    await service.gitStage(app, [selected], false);
    expect(git("diff", "--cached", "--name-only")).toBe("");
    await service.gitDiscard(app, { paths: [selected] });
    for (const name of names) expect(read(name)).toBe(`${name === selected ? "base" : "edit"}: ${name}\n`);
    await service.gitDiscard(root, { paths: ["notes.txt"] });
    expect(read("notes.txt")).toBe("base: notes.txt\n");
    expect(read("app/app/notes.txt")).toBe("edit: app/app/notes.txt\n");
  }, 20_000);

  it.runIf(process.platform === "win32")("recognizes a workspace opened via a Windows short path", async () => {
    write("app/notes.txt", "original\n");
    commit();
    write("app/notes.txt", "edited\n");
    // Volumes with 8.3 names disabled return the original name. Both forms must work.
    const alias = execFileSync("cmd.exe", ["/d", "/c", "for %I in (.) do @echo %~fsI"], {
      cwd: app, windowsHide: true, encoding: "utf8",
    }).trim();
    const existing = await service.getGitStatus(alias);
    expect(existing.cwd).toBe(path.resolve(alias));
    expect(existing.repositoryRoot).toBe(root);
    expect(row(existing, "app/notes.txt").openPath).toBe(path.join(app, "notes.txt"));
    await service.gitStage(alias, ["app/notes.txt"], true);
    expect(git("diff", "--cached", "--name-only")).toBe("app/notes.txt\n");
  }, 20_000);

  it("#193 keeps deleted SQL comments in the preview, counts and complete reverse patch", async () => {
    const name = "migration.sql";
    const original = "-- retain this migration note\nSELECT 1;\n";
    write(name, original);
    commit();
    write(name, "SELECT 2;\n");
    const file = row(await service.getGitStatus(root), name);
    expect(file).toMatchObject({ additions: 1, deletions: 2 });
    const parsed = parseUnifiedDiff(file.diff);
    expect(parsed).toMatchObject({ additions: 1, deletions: 2 });
    expect(parsed.hunks[0]!.lines[0]).toMatchObject({ kind: "del", content: "-- retain this migration note" });
    const patches = gitHunkPatches(file.diff);
    expect(patches).toHaveLength(1);
    await service.gitDiscard(root, { paths: [name], patch: patches[0]!, reverse: true });
    expect(read(name)).toBe(original);
    expect(git("status", "--short")).toBe("");
  }, 20_000);

  it("#194 clears both rename entries when unstaging all visible rows", async () => {
    write("old.txt", "original\n");
    commit();
    git("mv", "old.txt", "new.txt");
    const status = await service.getGitStatus(root);
    const selected = status.files.filter((file) => file.staged && !file.readOnly).map((file) => file.path);
    expect(selected).toEqual(["new.txt"]);
    const after = await service.gitStage(root, selected, false);
    expect(after.files.filter((file) => file.staged)).toEqual([]);
    expect(git("diff", "--cached", "--name-status")).toBe("");
    expect(read("new.txt")).toBe("original\n");
    expect(fs.existsSync(path.join(root, "old.txt"))).toBe(false);
  }, 20_000);

  it("#195 commits only a selected bracketed route and leaves its sibling unstaged", async () => {
    const route = "pages/[id].tsx";
    const sibling = "pages/i.tsx";
    write(route, "dynamic base\n");
    write(sibling, "static base\n");
    commit();
    write(route, "dynamic edit\n");
    write(sibling, "static edit\n");
    const after = await service.gitStage(root, [route], true);
    expect(after.files.filter((f) => f.staged).map((f) => f.path)).toEqual([route]);
    expect(git("diff", "--cached", "--name-only")).toBe(`${route}\n`);
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.invalid", "commit", "-qm", "selected route");
    expect(git("show", `HEAD:${sibling}`)).toBe("static base\n");
    expect(read(sibling)).toBe("static edit\n");
  }, 20_000);

  it("validates a single literal hunk against the selected file and preserves the other hunk", async () => {
    const quote = process.platform === "win32" ? "'" : '"';
    const name = `app/ 前缀 ${quote} [ab].html`;
    const baseline = Array.from({ length: 21 }, (_, i) => `line ${i}  `).join("\n");
    const edited = baseline.replace("line 0", "first").replace("line 20", "last");
    for (const file of [name, "app/notes.txt", "notes.txt"]) write(file, baseline);
    commit();
    for (const file of [name, "app/notes.txt", "notes.txt"]) write(file, edited);
    const status = await service.getGitStatus(app);
    const file = row(status, name);
    expect(file.openPath).toBe(path.join(root, name));
    expect(renderFile(status, name)).toContain('data-testid="files-preview-in-browser"');
    const patches = gitHunkPatches(file.diff);
    expect(patches).toHaveLength(2);
    const patch = patches[0]!;
    await expect(service.gitDiscard(app, { paths: ["app/notes.txt"], patch })).rejects.toThrow();
    await expect(service.gitDiscard(app, { paths: [name], patch: patches.join("") })).rejects.toThrow();
    await expect(service.gitDiscard(app, { patch })).rejects.toThrow();
    await expect(service.gitDiscard(app, { paths: [name], reverse: true })).rejects.toThrow();
    expect(read(name)).toBe(edited);
    await service.gitDiscard(app, { paths: [name], patch, reverse: true });
    expect(read(name)).toBe(baseline.replace("line 20", "last"));
    expect(read("app/notes.txt")).toBe(edited);
    expect(read("notes.txt")).toBe(edited);
    await expect(service.gitDiscard(app, { paths: [name], patch })).rejects.toThrow();
  }, 20_000);

  it("uses literal pathspecs for staging, unstaging, discarding and deleted files", async () => {
    const name = "app/[ab].txt";
    const other = "app/a.txt";
    write(name, "literal\n");
    write(other, "other\n");
    commit();
    write(name, "changed\n");
    write(other, "untouched\n");
    await service.gitStage(app, [name], true);
    expect(git("diff", "--cached", "--name-only")).toBe(`${name}\n`);
    git("add", "--", other);
    await service.gitStage(app, [name], false);
    expect(git("diff", "--cached", "--name-only")).toBe(`${other}\n`);
    await service.gitDiscard(app, { paths: [name] });
    expect(read(name)).toBe("literal\n");
    fs.unlinkSync(path.join(root, name));
    expect(row(await service.getGitStatus(app), name).openPath).toBeNull();
    await service.gitDiscard(app, { paths: [name] });
    expect(read(name)).toBe("literal\n");
    expect(read(other)).toBe("untouched\n");
    expect(git("diff", "--cached", "--name-only")).toBe(`${other}\n`);
  }, 20_000);

  it("never interprets aliases, directories or traversal as selected untracked files", async () => {
    const name = "app/new/notes.txt";
    write(name, "child");
    write("new/notes.txt", "root");
    write("app/new/keep.txt", "keep");
    write("app/.gitignore", "ignored\n");
    write("app/new/ignored", "ignored");
    const status = await service.getGitStatus(app);
    expect(row(status, name).diff).toContain("+child");
    expect(row(status, "new/notes.txt")).toMatchObject({ readOnly: true, diff: "" });
    for (const invalid of ["app/new", "app/new/", "app/new/ignored", "../new/notes.txt", "app/../new/notes.txt",
      "app\\new\\notes.txt", path.join(root, name), ":(glob)**", "app/new/*", ` ${name}`, "new/notes.txt"]) {
      await expect(service.gitDiscard(app, { paths: [name, invalid] })).rejects.toThrow();
    }
    expect(read(name)).toBe("child");
    await service.gitDiscard(app, { paths: [name] });
    expect(fs.existsSync(path.join(root, name))).toBe(false);
    expect(read("new/notes.txt")).toBe("root");
    expect(read("app/new/keep.txt")).toBe("keep");
    expect(read("app/new/ignored")).toBe("ignored");
  }, 20_000);

  it("handles both endpoints of a rename and refuses cross-project or occupied sources", async () => {
    const from = "app/from '旧'.txt";
    const to = "app/to '新'.txt";
    write(from, "before\n");
    write("notes.txt", "outside\n");
    commit();
    git("mv", "--", from, to);
    git("mv", "--", "notes.txt", "app/notes.txt");
    const state = await service.getGitStatus(app);
    expect(row(state, to)).toMatchObject({ oldPath: from, status: "renamed", staged: true });
    expect(row(state, to).diff).toContain("rename from");
    expect(row(state, "app/notes.txt").readOnly).toBe(true);
    await expect(service.gitDiscard(app, { paths: ["app/notes.txt"] })).rejects.toThrow();
    await service.gitStage(app, [to], false);
    expect(git("show", `:${from}`)).toBe("before\n");
    expect(read(to)).toBe("before\n");
    git("add", "-A");
    write(from, "replacement\n");
    await expect(service.gitDiscard(app, { paths: [to] })).rejects.toThrow();
    expect(read(from)).toBe("replacement\n");
    fs.unlinkSync(path.join(root, from));
    await service.gitDiscard(app, { paths: [to] });
    expect(read(from)).toBe("before\n");
    expect(fs.existsSync(path.join(root, to))).toBe(false);
    expect(read("app/notes.txt")).toBe("outside\n");
  }, 20_000);

  it("blocks ambiguous staged deletions and file/directory swaps even with literal pathspecs", async () => {
    write("app/notes.txt", "base\n");
    write("app/folder/notes.txt", "inside\n");
    commit();
    git("rm", "--cached", "--", "app/notes.txt");
    write("app/notes.txt", "replacement\n");
    fs.renameSync(path.join(app, "folder"), path.join(sandbox, "moved"));
    write("app/folder", "new file\n");
    const status = await service.getGitStatus(app);
    expect(status.files.filter((f) => f.path === "app/notes.txt")).toHaveLength(1);
    expect(row(status, "app/notes.txt").readOnly).toBe(true);
    expect(row(status, "app/folder").readOnly).toBe(true);
    await expect(service.gitDiscard(app, { paths: ["app/notes.txt"] })).rejects.toThrow();
    await expect(service.gitStage(app, ["app/folder"], true)).rejects.toThrow();
    expect(git("show", ":app/folder/notes.txt")).toBe("inside\n");
    expect(read("app/notes.txt")).toBe("replacement\n");
    expect(read("app/folder")).toBe("new file\n");
  }, 20_000);

  it("refuses to restore a deleted file through a replacement directory link", async () => {
    write("app/sub/notes.txt", "baseline\n");
    commit();
    fs.renameSync(path.join(app, "sub"), path.join(sandbox, "outside"));
    fs.writeFileSync(path.join(sandbox, "outside", "notes.txt"), "keep\n");
    fs.symlinkSync(path.join(sandbox, "outside"), path.join(app, "sub"), "junction");
    await expect(service.gitDiscard(app, { paths: ["app/sub/notes.txt"] })).rejects.toThrow();
    expect(fs.readFileSync(path.join(sandbox, "outside", "notes.txt"), "utf8")).toBe("keep\n");
  }, 20_000);
});
