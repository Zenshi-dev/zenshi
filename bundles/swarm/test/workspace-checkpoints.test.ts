import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createWorkspaceCheckpoint,
  listWorkspaceCheckpoints,
  resolveWorkspaceCheckpoint,
} from "../src/workspace-checkpoints.js";

const exec = promisify(execFile);
const gitNull = process.platform === "win32" ? "NUL" : os.devNull;
const roots: string[] = [];

async function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const result = await exec("git", ["-c", "core.longpaths=true", "-c", `core.hooksPath=${gitNull}`, ...args], {
    cwd, windowsHide: true, env: { ...env, GIT_CONFIG_GLOBAL: gitNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
  return result.stdout.replace(/\r?\n$/, "");
}

async function write(root: string, file: string, data: string) {
  const dest = path.join(root, file);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, data);
}

async function fixture() {
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitNull);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zenshi-cp-")));
  roots.push(root);
  const repo = path.join(root, "项目 根");
  await fs.mkdir(repo);
  await git(repo, "init", "-q");
  await git(repo, "config", "user.name", "Workspace Test");
  await git(repo, "config", "user.email", "test@example.invalid");
  await git(repo, "config", "core.autocrlf", "false");
  await write(repo, ".gitignore", "local-only/\n*.ignored\n");
  await write(repo, "src/脚本 [1].ts", "base");
  await write(repo, "deleted.txt", "base");
  await git(repo, "add", "--", ".");
  await git(repo, "commit", "-qm", "base");
  const share = path.join(root, "工作 树");
  await git(repo, "worktree", "add", "-qb", "worker", share);
  return { root, repo, share };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("workspace checkpoints", () => {
  it("saves live edits hidden by assume-unchanged without changing the user's index", async () => {
    const { share } = await fixture();
    await git(share, "update-index", "--assume-unchanged", "deleted.txt");
    await write(share, "deleted.txt", "preserve a hidden edit");
    const before = await git(share, "ls-files", "-v", "deleted.txt");
    expect(before).toMatch(/^h /);
    const point = await createWorkspaceCheckpoint(share);
    expect(await git(share, "show", `${point.commit}:deleted.txt`)).toBe("preserve a hidden edit");
    expect(await git(share, "ls-files", "-v", "deleted.txt")).toBe(before);
  }, 20000);

  it("keeps the linked checkout, staged versions, HEAD and config untouched while saving the working version", async () => {
    const { root, share, repo } = await fixture();
    const script = "src/脚本 [1].ts";
    await write(share, script, "staged");
    await write(share, "added.ts", "staged addition");
    await git(share, "add", "--", "src", "added.ts");
    await write(share, script, "working");
    await write(share, "--new [1] 空白.md", "new file");
    await fs.unlink(path.join(share, "deleted.txt"));
    const head = await git(share, "rev-parse", "HEAD");
    const index = await git(share, "rev-parse", "--path-format=absolute", "--git-path", "index");
    const state = () => Promise.all([
      fs.readFile(index), fs.readFile(path.join(repo, ".git/config")), git(share, "symbolic-ref", "HEAD"),
      git(share, "rev-parse", "HEAD"), git(share, "--no-optional-locks", "status", "--porcelain=v1", "-z"),
    ]);
    const before = await state();
    const checkpoint = await createWorkspaceCheckpoint(share);
    expect(await state()).toEqual(before);
    expect(await fs.readFile(path.join(share, script), "utf8")).toBe("working");
    expect(await git(share, "show", `:${script}`)).toBe("staged");
    expect(await git(share, "rev-parse", `${checkpoint.commit}^`)).toBe(head);
    expect(await git(repo, "show", `${checkpoint.commit}:${script}`)).toBe("working");
    expect(await git(repo, "show", `${checkpoint.commit}:added.ts`)).toBe("staged addition");
    expect(await git(repo, "show", `${checkpoint.commit}:--new [1] 空白.md`)).toBe("new file");
    expect(await git(repo, "ls-tree", checkpoint.commit, "deleted.txt")).toBe("");
    expect(checkpoint.createdAt).toBeLessThanOrEqual(Date.now());
    vi.resetModules();
    const fresh = await import("../src/workspace-checkpoints.js");
    expect(await fresh.listWorkspaceCheckpoints(share)).toEqual([checkpoint]);
    const sha = await fresh.resolveWorkspaceCheckpoint(share, checkpoint.id);
    expect(sha).toBe(checkpoint.commit);
    const recovered = path.join(root, "recovered");
    await git(repo, "worktree", "add", "-qb", "recovered", recovered, sha);
    expect(await fs.readFile(path.join(recovered, script), "utf8")).toBe("working");
    expect(await fs.readFile(path.join(recovered, "--new [1] 空白.md"), "utf8")).toBe("new file");
    await expect(fs.stat(path.join(recovered, "deleted.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await state()).toEqual(before);
  }, 30_000);

  it("excludes managed, ignored, sensitive and linked content even when it has been staged", async () => {
    const { root, share } = await fixture();
    const blocked = [".env", "src/.ENV.local", "app/secret.env", ".zenshi/worktrees/w/leak", ".zenshi/branches/b/file",
      "a/.zenshi/state", "node_modules/pkg/item", "src/target/build", ".cache/temp", ".venv/lib/pkg", ".npmrc",
      "local-only/data", "force.ignored", "key.pem"];
    for (const file of blocked) await write(share, file, "excluded");
    await git(share, "add", "-f", "--", "force.ignored", ".env", ".zenshi/worktrees/w/leak");
    await write(share, "new.ignored", "ignored");
    await write(root, "excludes", "global-private\n");
    await git(share, "config", "--file", path.join(root, "global"), "core.excludesFile", path.join(root, "excludes"));
    vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(root, "global"));
    await write(share, "global-private", "excluded");
    await write(root, "outside/private", "outside");
    await fs.symlink(path.join(root, "outside"), path.join(share, "linked"), "junction");
    await write(share, "valid/ok", "safe");
    const result = await createWorkspaceCheckpoint(share);
    expect(await git(share, "diff", "--name-only", "-z", "HEAD", result.commit)).toBe("valid/ok\0");
    expect(await fs.readFile(path.join(root, "outside/private"), "utf8")).toBe("outside");
    expect(await git(share, "show", ":.env")).toBe("excluded");
  }, 30_000);

  it("scopes linked checkouts separately, and rejects revision expressions, fake, retargeted and stale IDs", async () => {
    const { root, share, repo } = await fixture();
    const sibling = path.join(root, "sibling");
    await git(repo, "worktree", "add", "-qb", "sibling", sibling);
    const first = await createWorkspaceCheckpoint(share);
    const second = await createWorkspaceCheckpoint(share);
    expect(await listWorkspaceCheckpoints(share)).toEqual([second, first]);
    expect(await listWorkspaceCheckpoints(sibling)).toEqual([]);
    await expect(resolveWorkspaceCheckpoint(sibling, first.id)).rejects.toThrow(/unknown/i);
    for (const id of ["HEAD", "../HEAD", "-h", first.commit, first.id + "^", first.id.replace(/.$/, "--")]) {
      await expect(resolveWorkspaceCheckpoint(share, id)).rejects.toThrow(/unknown/i);
    }
    const ref = `refs/zenshi/checkpoints/${first.id}`;
    await git(share, "update-ref", ref, "HEAD");
    await expect(resolveWorkspaceCheckpoint(share, first.id)).rejects.toThrow(/unknown/i);
    await git(share, "update-ref", "refs/zenshi/test-alias", first.commit);
    await git(share, "symbolic-ref", ref, "refs/zenshi/test-alias");
    await expect(resolveWorkspaceCheckpoint(share, first.id)).rejects.toThrow(/unknown/i);
    await git(share, "update-ref", "-d", `refs/zenshi/checkpoints/${second.id}`);
    expect(await listWorkspaceCheckpoints(share)).toEqual([]);
    await expect(resolveWorkspaceCheckpoint(share, second.id)).rejects.toThrow(/unknown/i);
  }, 30_000);

  it("isolates a branch clone's refs and ignores ambient repository and index overrides", async () => {
    const { root, repo } = await fixture();
    const branch = path.join(root, "clone");
    await git(repo, "clone", "-q", "--local", "--no-hardlinks", repo, branch);
    await write(branch, "src/脚本 [1].ts", "in clone");
    await git(branch, "config", "commit.gpgSign", "true");
    const index = path.join(repo, ".git/index");
    const before = await fs.readFile(index);
    vi.stubEnv("GIT_INDEX_FILE", index);
    vi.stubEnv("GIT_DIR", path.join(repo, ".git"));
    vi.stubEnv("GIT_WORK_TREE", repo);
    const checkpoint = await createWorkspaceCheckpoint(branch);
    expect(await resolveWorkspaceCheckpoint(branch, checkpoint.id)).toBe(checkpoint.commit);
    expect(await git(branch, "show", `${checkpoint.commit}:src/脚本 [1].ts`)).toBe("in clone");
    expect(await git(branch, "config", "commit.gpgSign")).toBe("true");
    expect(await fs.readFile(index)).toEqual(before);
    expect(await git(repo, "for-each-ref", "refs/zenshi/checkpoints/")).toBe("");
  }, 30_000);

  it("rejects filtered content without publishing a partial snapshot or leaving the alternate index", async () => {
    const { root, share } = await fixture();
    for (const key of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(key, root);
    await write(share, ".gitattributes", "*.ts filter=custom\n");
    await git(share, "config", "filter.custom.required", "true");
    await write(share, "src/脚本 [1].ts", "changed");
    const index = await git(share, "rev-parse", "--path-format=absolute", "--git-path", "index");
    const before = await fs.readFile(index);
    await expect(createWorkspaceCheckpoint(share)).rejects.toThrow(/Git filters/);
    expect(await fs.readFile(index)).toEqual(before);
    expect(await git(share, "config", "filter.custom.required")).toBe("true");
    expect(await listWorkspaceCheckpoints(share)).toEqual([]);
    expect((await fs.readdir(root)).filter((name) => name.startsWith(".zenshi-checkpoint-"))).toEqual([]);
  }, 30_000);

  it("leaves an unresolved merge and its index stages intact", async () => {
    const { repo, share } = await fixture();
    await write(repo, "deleted.txt", "one");
    await git(repo, "commit", "-qam", "first edit");
    await write(share, "deleted.txt", "two");
    await git(share, "commit", "-qam", "second edit");
    await expect(git(share, "merge", "--no-edit", await git(repo, "rev-parse", "HEAD"))).rejects.toThrow();
    const stages = await git(share, "ls-files", "--unmerged");
    expect(stages).toContain("deleted.txt");
    const content = await fs.readFile(path.join(share, "deleted.txt"));
    await expect(createWorkspaceCheckpoint(share)).rejects.toThrow(/unmerged/i);
    expect(await git(share, "ls-files", "--unmerged")).toBe(stages);
    expect(await fs.readFile(path.join(share, "deleted.txt"))).toEqual(content);
    expect(await listWorkspaceCheckpoints(share)).toEqual([]);
  }, 30_000);

  it("refuses subdirectories, redirected roots and copied worktree markers", async () => {
    const { root, share } = await fixture();
    await expect(createWorkspaceCheckpoint(path.join(share, "src"))).rejects.toThrow(/workspace root/i);
    const alias = path.join(root, "alias");
    await fs.symlink(share, alias, "junction");
    await expect(listWorkspaceCheckpoints(alias)).rejects.toThrow(/workspace root/i);
    const parentAlias = path.join(root, "parent-alias");
    await fs.symlink(root, parentAlias, "junction");
    await expect(listWorkspaceCheckpoints(path.join(parentAlias, path.basename(share)))).rejects.toThrow(/workspace root/i);
    const fake = path.join(root, "fake");
    await fs.mkdir(fake);
    await fs.copyFile(path.join(share, ".git"), path.join(fake, ".git"));
    await expect(createWorkspaceCheckpoint(fake)).rejects.toThrow(/workspace root/i);
    expect(await listWorkspaceCheckpoints(share)).toEqual([]);
  }, 30_000);
});
