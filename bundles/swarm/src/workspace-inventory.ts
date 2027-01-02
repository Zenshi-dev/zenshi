import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { withPathQueue } from "./fs-utils.js";
import { windowsWorkspaceUsage } from "./windows-workspace.js";
import type { ProvisionedWorkspace } from "./worktree.js";

export interface WorkspaceInventoryOptions {
  readonly repoRoot: string;
  /** A trusted, per-project application directory outside the repository. */
  readonly stateDir: string;
  readonly desktopDir?: string;
  readonly protectedPaths?: readonly string[];
  readonly now?: number;
}

interface Location {
  readonly path: string;
  readonly source: "worker" | "desktop";
  readonly mode: "share" | "branch";
}

interface Usage {
  bytes: number;
  allocatedBytes?: number;
}

export interface WorkspaceStorageEntry extends Location, Usage {
  readonly id: string;
  readonly branch: string;
  readonly backendId: string;
  readonly lastUsedAt: number;
  readonly registered: boolean;
  readonly orphaned?: boolean;
  readonly dependencyDirectories?: readonly string[];
  readonly blocked?: string;
}

interface Registration extends Location {
  version: 1;
  id: string;
  repoRoot: string;
  branch: string;
  base: string;
  backendId: string;
  dependencyDirectories: readonly string[];
  ownerPid: number;
  host: string;
  lastUsedAt: number;
  identity: string;
  tree: string;
  admin: string;
}

const execute = promisify(execFile);
const windows = process.platform === "win32";
const gitNull = windows ? "NUL" : os.devNull;
const scope = /^[a-f0-9]{64}$/;
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const workerName = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const key = (p: string) => windows ? path.resolve(p).toLowerCase() : path.resolve(p);
const same = (a: string, b: string) => key(a) === key(b);
const within = (dir: string, p: string) => {
  const rel = path.relative(key(dir), key(p));
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

class Blocked extends Error {}
function check(condition: unknown, reason = "incomplete"): asserts condition {
  if (!condition) throw new Blocked(reason);
}

function local(p: string): string {
  check(path.isAbsolute(p) && !/[\0\r\n\uFFFD]/.test(p) && !p.split(path.sep).includes(".."));
  if (windows) {
    check(/^[a-z]:[\\/]/i.test(p) && !p.slice(2).split(/[\\/]/).some((part) =>
      /[:]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)));
  }
  return path.resolve(p);
}

async function stat(p: string) {
  return fs.lstat(p, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return undefined;
  });
}

// Inspect every component, including the managed parent and session scope. A
// junction in an ancestor is invisible to lstat on the checkout itself.
async function directory(p: string, create = false): Promise<boolean> {
  const resolved = local(p);
  let current = path.parse(resolved).root;
  for (const part of resolved.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let s = await stat(current);
    if (!s && create) {
      await fs.mkdir(current, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
      s = await stat(current);
    }
    if (!s) return false;
    check(s.isDirectory() && !s.isSymbolicLink());
  }
  check(same(resolved, await fs.realpath(resolved)));
  return true;
}

function roots(o: WorkspaceInventoryOptions) {
  const root = local(o.repoRoot);
  return {
    share: path.join(root, ".zenshi", "worktrees"),
    branch: path.join(root, ".zenshi", "branches"),
    desktop: local(o.desktopDir ?? path.join(os.homedir(), ".zenshi", "worktrees")),
  };
}

function location(o: WorkspaceInventoryOptions, input: string): Location {
  const p = local(input);
  const dirs = roots(o);
  check(!within(p, o.repoRoot) && !within(p, o.stateDir));
  for (const mode of ["share", "branch"] as const) {
    const parent = path.dirname(p);
    if (same(parent, dirs[mode]) || (same(path.dirname(parent), dirs[mode]) && scope.test(path.basename(parent)))) {
      check(workerName.test(path.basename(p)));
      return { path: p, source: "worker", mode };
    }
  }
  check(same(path.dirname(p), dirs.desktop) && !within(o.repoRoot, p));
  return { path: p, source: "desktop", mode: "share" };
}

function marker(o: WorkspaceInventoryOptions, p: string) {
  const state = local(o.stateDir);
  check(!within(o.repoRoot, state) && !within(state, p));
  return path.join(state, "workspace-inventory", `${digest(`${key(o.repoRoot)}\0${key(p)}`)}.json`);
}

async function readMarker(o: WorkspaceInventoryOptions, item: Location): Promise<Registration | undefined> {
  const file = marker(o, item.path);
  if (!(await directory(path.dirname(file)))) return;
  const info = await stat(file);
  if (!info) return;
  check(info.isFile() && info.nlink === 1n && info.size < 65536n);
  const r: Registration = JSON.parse(await fs.readFile(file, "utf8"));
  check(r?.version === 1 && typeof r.id === "string" && /^[0-9a-f-]{36}$/.test(r.id) &&
    r.path === item.path && r.repoRoot === key(o.repoRoot) && r.mode === item.mode && r.source === item.source &&
    typeof r.branch === "string" && r.branch && typeof r.backendId === "string" &&
    typeof r.base === "string" && objectId.test(r.base) &&
    typeof r.host === "string" && Number.isSafeInteger(r.ownerPid) && r.ownerPid > 0 &&
    Number.isSafeInteger(r.lastUsedAt) && r.lastUsedAt >= 0 && Array.isArray(r.dependencyDirectories) &&
    r.dependencyDirectories.every((d) => typeof d === "string") && scope.test(r.tree) && scope.test(r.identity) &&
    typeof r.admin === "string" && (item.mode === "branch" ? r.admin === "" : scope.test(r.admin)));
  return r;
}

// One file per checkout avoids losing concurrent registrations. A crashed
// writer can leave a lock, in which case future mutations must fail closed.
async function mutate<T>(o: WorkspaceInventoryOptions, item: Location, fn: (file: string, r?: Registration) => Promise<T>) {
  const file = marker(o, item.path);
  return withPathQueue(file, async () => {
    check(await directory(path.dirname(file), true));
    const lock = `${file}.lock`;
    await fs.mkdir(lock, { mode: 0o700 });
    try {
      return await fn(file, await readMarker(o, item));
    } finally {
      await fs.rmdir(lock);
    }
  });
}

async function publish(file: string, r: Registration) {
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  await fs.writeFile(temp, JSON.stringify(r), { flag: "wx", mode: 0o600 });
  try {
    await fs.rename(temp, file);
  } catch (error) {
    await fs.unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function git(root: string, ...args: string[]): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const { stdout, stderr } = await execute("git", ["--no-optional-locks", "-c", "core.fsmonitor=false",
    "-c", `core.hooksPath=${gitNull}`, "-c", "core.longpaths=true", "-C", root, ...args], {
    cwd: path.dirname(process.execPath), windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
    env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitNull,
      GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" },
  });
  check(!stderr && !stdout.includes("\uFFFD"));
  return stdout.replace(/\r?\n$/, "");
}

interface Linked { path: string; branch: string; head?: string; locked: boolean; prunable: boolean }
async function linked(o: WorkspaceInventoryOptions) {
  const result = new Map<string, Linked>();
  check(await directory(o.repoRoot));
  const dotGit = await stat(path.join(o.repoRoot, ".git"));
  check(dotGit?.isDirectory() || dotGit?.isFile());
  const data = await git(o.repoRoot, "worktree", "list", "--porcelain", "-z");
  for (const block of data.split("\0\0").filter(Boolean)) {
    const lines = block.split("\0");
    const value = (prefix: string) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length);
    const p = value("worktree ");
    check(p && path.isAbsolute(p) && !result.has(key(p)));
    result.set(key(p), { path: path.resolve(p), branch: value("branch refs/heads/") ?? "", head: value("HEAD "),
      locked: lines.some((l) => /^locked( |$)/.test(l)), prunable: lines.some((l) => /^prunable( |$)/.test(l)) });
  }
  check(result.has(key(o.repoRoot)));
  return result;
}

async function discover(o: WorkspaceInventoryOptions) {
  const dirs = roots(o);
  const worktrees = await linked(o).catch(() => new Map<string, Linked>());
  const entries = new Map<string, Location>();
  const add = (p: string) => {
    try { entries.set(key(p), location(o, p)); } catch { /* Outside the managed roots. */ }
  };
  // The desktop parent is shared across projects. Never inventory its other children.
  for (const w of worktrees.values()) add(w.path);
  for (const parent of [dirs.share, dirs.branch]) {
    if (!await directory(parent).catch(() => false)) continue;
    for (const child of await fs.readdir(parent, { withFileTypes: true })) {
      const p = path.join(parent, child.name);
      if (scope.test(child.name) && child.isDirectory()) {
        if (!await directory(p).catch(() => false)) continue;
        for (const nested of await fs.readdir(p, { withFileTypes: true })) {
          if (nested.isDirectory() || nested.isSymbolicLink()) add(path.join(p, nested.name));
        }
      } else if (child.isDirectory() || child.isSymbolicLink()) add(p);
    }
  }
  return { entries: [...entries.values()], worktrees };
}

function identity(s: BigIntStats) {
  check(s.ino !== 0n);
  return `${s.dev}:${s.ino}:${s.birthtimeNs}`;
}

function stamp(s: BigIntStats) {
  return `${identity(s)}:${s.mode}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}

async function hashFile(file: string, s: BigIntStats) {
  check(s.isFile() && s.nlink === 1n);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    check(stamp(await handle.stat({ bigint: true })) === stamp(s));
    const hash = createHash("sha256");
    if (s.size <= 65536n) hash.update(await handle.readFile());
    else for await (const data of handle.createReadStream({ autoClose: false })) hash.update(data);
    check(stamp(await handle.stat({ bigint: true })) === stamp(s));
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

// Modern Git rewrites both directions of a linked worktree on move. Resolve
// the pointer from the checkout itself, including when it is relative.
async function linkedTarget(file: string, s: BigIntStats) {
  check(s.isFile() && s.nlink === 1n && s.size <= 65536n);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    check(stamp(await handle.stat({ bigint: true })) === stamp(s));
    const pointer = /^gitdir: ([^\r\n\0]+)\r?\n?$/.exec(await handle.readFile("utf8"))?.[1];
    check(pointer && !pointer.includes("\uFFFD"));
    check(stamp(await handle.stat({ bigint: true })) === stamp(s));
    return key(local(path.resolve(path.dirname(file), pointer)));
  } finally {
    await handle.close();
  }
}

interface FileEntry { relative: string; stamp: string; directory: boolean }
interface Scan {
  allowed?: (relative: string, directory: boolean) => boolean;
  manifest?: FileEntry[];
  moved?: boolean;
  gitAdmin?: boolean;
}

// Record bytes as well as names and identities. Git status alone misses ignored
// outputs, empty directories, skip-worktree files and private clone metadata.
async function scan(root: string, snapshot?: Scan) {
  check(await directory(root));
  const rootInfo = await fs.lstat(root, { bigint: true });
  const hash = createHash("sha256");
  const links = new Set<string>();
  let bytes = 0, allocated = 0;
  let knownAllocation = !windows;
  async function visit(dir: string): Promise<void> {
    check(same(await fs.realpath(dir), dir));
    const names = (await fs.readdir(dir)).sort();
    for (let i = 0; i < names.length; i += 12) {
      const batch = await Promise.all(names.slice(i, i + 12).map(async (name) => {
        check(!name.includes("\uFFFD"));
        const file = path.join(dir, name);
        const s = await fs.lstat(file, { bigint: true });
        const relative = path.relative(root, file);
        let content = "";
        if (snapshot) {
          check(s.dev === rootInfo.dev && local(file) === file);
          const admin = snapshot.gitAdmin || relative.startsWith(`.git${path.sep}`);
          if (admin) check(!s.isSymbolicLink() && !name.endsWith(".lock"), "locked");
          if (relative !== ".git" && !admin) {
            check(!/^\.git[. ]*$/i.test(name) && snapshot.allowed?.(relative, s.isDirectory()) !== false, "dirty");
          }
          if (s.isSymbolicLink()) {
            content = await fs.readlink(file);
            if (!snapshot.moved) {
              check(within(root, local(path.resolve(dir, content))));
              const target = await fs.realpath(file);
              check(within(root, target) && !within(path.join(root, ".git"), target));
            }
          } else if (relative === ".git" && s.isFile()) content = await linkedTarget(file, s);
          else if (!s.isDirectory()) content = await hashFile(file, s);
        }
        return { file, s, relative, content };
      }));
      for (const { file, s, relative, content } of batch) {
        // The two link destinations are also validated against Git's worktree
        // registry. A rewrite can change .git size and timestamps, not its target.
        if (snapshot && !(snapshot.gitAdmin && relative === "gitdir")) {
          const state = relative === ".git" && s.isFile() ? `${identity(s)}:${s.mode}` : stamp(s);
          hash.update(JSON.stringify([relative, state, content]));
        }
        if (s.isDirectory()) await visit(file);
        else if (s.isFile()) {
          bytes += Number(s.size);
          if (knownAllocation && (s.blocks < 0n || (s.nlink > 1n && !s.ino))) knownAllocation = false;
          if (knownAllocation && (s.nlink === 1n || !links.has(identity(s)))) {
            allocated += Number(s.blocks) * 512;
            if (s.nlink > 1n) links.add(identity(s));
          }
        }
        snapshot?.manifest?.push({ relative, stamp: stamp(s), directory: s.isDirectory() });
      }
    }
  }
  await visit(root);
  check(Number.isSafeInteger(bytes));
  const usage = knownAllocation && Number.isSafeInteger(allocated) ? { bytes, allocatedBytes: allocated } : { bytes };
  return { usage, tree: hash.digest("hex") };
}

export async function measureWorkspace(root: string): Promise<Usage> {
  check(await directory(root));
  return (windows && await windowsWorkspaceUsage(root)) || (await scan(root)).usage;
}

async function checkoutIdentity(o: WorkspaceInventoryOptions, item: Location) {
  const root = item.path;
  check(await directory(root) && await directory(o.repoRoot));
  const repository = path.join(o.repoRoot, ".git");
  const dotGit = path.join(root, ".git");
  const markerInfo = await stat(dotGit);
  check(markerInfo && (item.mode === "branch" ? markerInfo.isDirectory() : markerInfo.isFile() && markerInfo.nlink === 1n));
  const repoInfo = await stat(repository);
  check(repoInfo && (repoInfo.isDirectory() || repoInfo.isFile()));
  const rootInfo = await fs.lstat(root, { bigint: true });
  const pointer = markerInfo.isFile() ? await linkedTarget(dotGit, markerInfo) : "";
  return digest([rootInfo, markerInfo, repoInfo].map(identity).join("/") + pointer);
}

async function binding(o: WorkspaceInventoryOptions, r: Registration, list: Map<string, Linked>) {
  const w = list.get(key(r.path));
  check(!w?.prunable && list.has(key(o.repoRoot)));
  const [root, gitDir, common, head, branch] = (await git(r.path, "rev-parse", "--path-format=absolute",
    "--show-toplevel", "--absolute-git-dir", "--git-common-dir", "HEAD", "--symbolic-full-name", "HEAD")).split(/\r?\n/);
  check(root && same(root, r.path) && gitDir && common && await directory(gitDir));
  check(head && objectId.test(head) && branch === `refs/heads/${r.branch}`, "unmerged");
  const dotGit = path.join(r.path, ".git");
  if (r.mode === "share") {
    check(w && w.branch === r.branch && w.head === head, "unmerged");
    const source = await git(o.repoRoot, "rev-parse", "--path-format=absolute", "--git-common-dir");
    check(same(common, source) && same(path.dirname(gitDir), path.join(source, "worktrees")));
    const forward = await stat(dotGit);
    check(forward && await linkedTarget(dotGit, forward) === key(gitDir));
    const back = path.join(gitDir, "gitdir");
    const info = await stat(back);
    check(info?.isFile() && info.nlink === 1n && info.size <= 65536n);
    const target = (await fs.readFile(back, "utf8")).replace(/\r?\n$/, "");
    check(same(local(path.resolve(gitDir, target)), dotGit));
  } else {
    check(!w && same(common, dotGit) && same(gitDir, dotGit));
    const origin = await git(r.path, "config", "--local", "--no-includes", "--get-all", "remote.origin.url");
    check(same(local(origin), o.repoRoot));
  }
  return { head, gitDir: path.resolve(gitDir) };
}

async function verifyGit(o: WorkspaceInventoryOptions, r: Registration, list: Map<string, Linked>, creating = false) {
  const { head, gitDir } = await binding(o, r, list);
  check(head === r.base, "unmerged");
  check(!list.get(key(r.path))?.locked && !await stat(path.join(gitDir, "locked")), "locked");
  // A restored checkpoint can start off the current branch. It can be registered
  // for subsequent checkpoints, but reclaim requires its base to be integrated.
  if (!creating) {
    await git(o.repoRoot, "merge-base", "--is-ancestor", r.base, "HEAD").catch(() => { throw new Blocked("unmerged"); });
  }
  if (r.mode === "share") return (await scan(gitDir, { gitAdmin: true })).tree;
  if (creating) return "";

  // A clone can retain a deleted source branch even if its own HEAD never moved.
  // Also reject all private namespaces, including stashes and checkpoints.
  const refs = await git(r.path, "for-each-ref", "--format=%(objectname) %(refname)");
  const objects = new Set<string>();
  for (const row of refs.split(/\r?\n/)) {
    const [oid, ref] = row.split(" ");
    check(oid && objectId.test(oid) && ref && /^refs\/(heads|tags|remotes\/origin)\//.test(ref), "unmerged");
    objects.add(oid);
  }
  const ids = [...objects];
  for (let i = 0; i < ids.length; i += 128) {
    const unique = await git(o.repoRoot, "rev-list", "--objects", "--no-object-names", "--max-count=1",
      ...ids.slice(i, i + 128), "--not", "--all");
    check(!unique, "unmerged");
  }
  return "";
}

async function creationFiles(handle: ProvisionedWorkspace) {
  const files = new Set<string>();
  const dirs = new Set<string>();
  const seeds = handle.dependencyDirectories ?? [];
  for (const d of seeds) check(d && d !== "." && d !== ".." && !/[\\/:]/.test(d) && !/^\.git[. ]*$/i.test(d));
  const tracked = await git(handle.workspacePath, "ls-files", "-v", "--stage", "-z");
  const rows = tracked.split("\0").filter(Boolean).map((row) => {
    check(/^H (?:100644|100755|120000) [a-f0-9]+ 0\t/.test(row));
    return row.slice(row.indexOf("\t") + 1);
  });
  for (const relative of [...rows, ...handle.includedFiles]) {
    const file = path.resolve(handle.workspacePath, relative);
    check(within(handle.workspacePath, file) && !same(handle.workspacePath, file));
    files.add(path.relative(handle.workspacePath, file));
    for (let dir = path.dirname(file); !same(dir, handle.workspacePath); dir = path.dirname(dir)) {
      dirs.add(path.relative(handle.workspacePath, dir));
    }
  }
  const settings = await git(handle.workspacePath, "config", "--name-only", "--null", "--list");
  check(!settings.split("\0").some((k) => /^filter\./i.test(k)));
  // Git for Windows commonly checks out LF blobs as CRLF. Carry only this
  // conversion setting into the isolated status command, never global hooks or filters.
  const conversion = await execute("git", ["-C", handle.workspacePath, "config", "--get", "core.autocrlf"], {
    cwd: path.dirname(process.execPath), windowsHide: true, timeout: 10_000,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^GIT_/i.test(key) || /^GIT_CONFIG_(GLOBAL|SYSTEM|NOSYSTEM)$/i.test(key))),
  }).then(({ stdout }) => stdout.trim().toLowerCase(), (error: { code?: number }) => {
    if (error.code === 1) return "false";
    throw error;
  });
  check(["true", "false", "input", "yes", "no", "1", "0", "on", "off"].includes(conversion));
  check(!await git(handle.workspacePath, "-c", `core.autocrlf=${conversion}`, "status", "--porcelain=v1", "--untracked-files=no", "--ignore-submodules=none"), "dirty");
  return (rel: string, isDir: boolean) => (isDir ? dirs : files).has(rel) ||
    seeds.some((d) => (rel === d && isDir) || rel.startsWith(`${d}${path.sep}`));
}

/** Register a newly provisioned checkout once, after seeding and before handing it to a worker. */
export async function registerWorkspace(o: WorkspaceInventoryOptions, handle: ProvisionedWorkspace, source: Location["source"]): Promise<void> {
  if (handle.mode === "inherit") return;
  const item = location(o, handle.workspacePath);
  const { branchName: branch, baseCommit: base } = handle;
  check(item.source === source && item.mode === handle.mode && same(local(handle.repoRoot), o.repoRoot) &&
    path.basename(item.path) === handle.name && branch && base && objectId.test(base));
  await mutate(o, item, async (file, previous) => {
    check(!previous, "registered");
    const r: Registration = {
      ...item, version: 1, id: randomUUID(), repoRoot: key(o.repoRoot), branch, base,
      backendId: handle.backendId ?? "git", dependencyDirectories: handle.dependencyDirectories ?? [],
      ownerPid: process.pid, host: os.hostname(), lastUsedAt: o.now ?? Date.now(),
      identity: await checkoutIdentity(o, item), tree: "", admin: "",
    };
    r.admin = await verifyGit(o, r, await linked(o), true);
    r.tree = (await scan(item.path, { allowed: await creationFiles(handle) })).tree;
    check(r.identity === await checkoutIdentity(o, item));
    await publish(file, r);
  });
}

/** Resolve an ID for checkpoint operations. A matching branch may have new work or commits. */
export async function resolveRegisteredWorkspace(o: WorkspaceInventoryOptions, id: string): Promise<string> {
  const { entries, worktrees } = await discover(o);
  for (const item of entries) {
    const r = await readMarker(o, item).catch(() => undefined);
    if (!r || r.id !== id) continue;
    check(!await stat(`${marker(o, item.path)}.lock`), "locked");
    check(r.identity === await checkoutIdentity(o, item));
    await binding(o, r, worktrees);
    check(r.identity === await checkoutIdentity(o, item) && (await readMarker(o, item))?.id === id);
    check(!await stat(`${marker(o, item.path)}.lock`), "locked");
    return item.path;
  }
  throw new Blocked("unknown");
}

/** Reacquire a restored worker without ever blessing a new checkout or refreshing its baseline. */
export async function touchWorkspace(o: WorkspaceInventoryOptions, workspacePath: string): Promise<void> {
  const item = location(o, workspacePath);
  await mutate(o, item, async (file, r) => {
    if (!r || r.identity !== await checkoutIdentity(o, item)) return;
    check(r.ownerPid === process.pid || ownerExited(r), "active");
    await publish(file, { ...r, ownerPid: process.pid, host: os.hostname(), lastUsedAt: Math.max(o.now ?? Date.now(), r.lastUsedAt) });
  });
}

/** Normal lifecycle cleanup calls this only once its checkout has gone away. */
export async function unregisterWorkspace(o: WorkspaceInventoryOptions, workspacePath: string): Promise<void> {
  const item = location(o, workspacePath);
  await mutate(o, item, async (file, r) => {
    if (r && (!await directory(path.dirname(item.path)) || !await stat(item.path))) await fs.unlink(file);
  });
}

function ownerExited(r: Registration) {
  if (r.host !== os.hostname()) return false;
  try { process.kill(r.ownerPid, 0); return false; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ESRCH"; }
}

async function available(o: WorkspaceInventoryOptions, r: Registration, actual = r.path) {
  check(r.source !== "worker" || ownerExited(r), "active");
  for (const p of o.protectedPaths ?? []) {
    const lexical = local(p);
    const real = await fs.realpath(lexical).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return lexical;
    });
    for (const active of [lexical, real]) {
      check(!within(r.path, active) && (same(o.repoRoot, active) || !within(active, r.path)), "active");
    }
  }
  check(await checkoutIdentity(o, { ...r, path: actual }) === r.identity);
}

async function inspect(o: WorkspaceInventoryOptions, r: Registration, worktrees: Map<string, Linked>) {
  await available(o, r);
  check(r.admin === await verifyGit(o, r, worktrees), "dirty");
  const snapshot = await scan(r.path, {});
  check(r.tree === snapshot.tree, "dirty");
  return snapshot.usage;
}

// Read a legacy clone's display name without executing Git in an unregistered repository.
async function legacyBranch(item: Location) {
  const dotGit = path.join(item.path, ".git");
  if (item.mode !== "branch" || !await directory(dotGit)) return "";
  const head = path.join(dotGit, "HEAD");
  const s = await stat(head);
  if (!s?.isFile() || s.nlink !== 1n || s.size > 4096n) return "";
  return /^ref: refs\/heads\/([^\r\n\0]+)\r?\n?$/.exec(await fs.readFile(head, "utf8"))?.[1] ?? "";
}

export async function listWorkspaceStorage(o: WorkspaceInventoryOptions): Promise<readonly WorkspaceStorageEntry[]> {
  const { entries, worktrees } = await discover(o);
  const results: WorkspaceStorageEntry[] = [];
  for (const item of entries) {
    const r = await readMarker(o, item).catch(() => undefined);
    const linkedTree = worktrees.get(key(item.path));
    let usage: Usage | undefined;
    let blocked: string | undefined;
    let lastUsedAt = r?.lastUsedAt ?? 0;
    try {
      if (r) {
        check(!await stat(`${marker(o, item.path)}.lock`), "locked");
        usage = await inspect(o, r, worktrees);
      } else blocked = "unknown";
    } catch (e) { blocked = e instanceof Blocked ? e.message : "incomplete"; }
    try {
      if (!usage) usage = await measureWorkspace(item.path);
      else if (windows) usage = await windowsWorkspaceUsage(item.path) ?? usage;
      if (!r) lastUsedAt = Math.floor((await fs.lstat(item.path)).mtimeMs);
    } catch { blocked = "incomplete"; }
    results.push({ ...item, ...(usage ?? { bytes: 0 }), lastUsedAt, blocked, registered: !!r,
      id: r?.id ?? digest(`legacy\0${key(o.repoRoot)}\0${key(item.path)}`),
      branch: linkedTree?.branch ?? r?.branch ?? await legacyBranch(item).catch(() => ""),
      backendId: r?.backendId ?? "git",
      orphaned: !!r && item.source === "worker" && ownerExited(r) && blocked !== "active",
      dependencyDirectories: r?.dependencyDirectories });
  }
  return results;
}

class InterruptedCleanup extends Error {
  constructor(readonly recoveryPath: string) { super("Workspace cleanup interrupted"); }
}

// Move out of the published name before the final comparison. Remove only
// files in the verified manifest, without a recursive fallback for late arrivals.
async function retire(o: WorkspaceInventoryOptions, r: Registration) {
  check(await directory(path.dirname(r.path)));
  const stage = await fs.mkdtemp(path.join(path.dirname(r.path), ".retire-"));
  const held = path.join(stage, "checkout");
  const move = async (from: string, to: string) => {
    check(!await stat(to) && await directory(path.dirname(to)));
    if (r.mode === "share") await git(o.repoRoot, "worktree", "move", "--", from, to);
    else await fs.rename(from, to);
  };
  let removedAny = false;
  try {
    await available(o, r);
    await move(r.path, held);
    const manifest: FileEntry[] = [];
    check(r.tree === (await scan(held, { moved: true, manifest })).tree, "dirty");
    await available(o, r, held);
    const verified = { ...r, path: held };
    check(r.admin === await verifyGit(o, verified, await linked(o)), "dirty");
    // Leave the Git marker intact until the rest of the checkout is removed.
    const meta = (e: FileEntry) => Number(e.relative === ".git" || e.relative.startsWith(`.git${path.sep}`));
    let removingMetadata = false;
    for (const entry of manifest.sort((a, b) => meta(a) - meta(b))) {
      if (!removingMetadata && meta(entry)) {
        const remaining = await fs.readdir(held);
        check(remaining.length === 1 && remaining[0] === ".git", "dirty");
        await available(o, r, held);
        check(r.admin === await verifyGit(o, verified, await linked(o)), "dirty");
        removingMetadata = true;
      }
      const file = path.join(held, entry.relative);
      const s = await fs.lstat(file, { bigint: true });
      check(same(path.dirname(file), await fs.realpath(path.dirname(file))));
      if (entry.directory) {
        check(s.isDirectory() && entry.stamp.startsWith(`${identity(s)}:`));
        await fs.rmdir(file);
      } else {
        check(stamp(s) === entry.stamp);
        await fs.unlink(file);
      }
      removedAny = true;
    }
    await fs.rmdir(held);
    // Only address the missing private name. The original path may already be in use again.
    if (r.mode === "share") {
      const tree = (await linked(o)).get(key(held));
      check(tree?.prunable && !tree.locked && tree.branch === r.branch && tree.head === r.base && !await stat(held));
      await git(o.repoRoot, "worktree", "remove", "--", held);
    }
  } catch (e) {
    // Publishing a partially emptied tree at the original name would turn
    // interrupted cleanup into apparent user deletions on the next open.
    if (removedAny) throw new InterruptedCleanup(held);
    if (await stat(held)) {
      if (await stat(r.path)) throw new InterruptedCleanup(held);
      try { await move(held, r.path); } catch { throw new InterruptedCleanup(held); }
    }
    throw e;
  } finally {
    await fs.rmdir(stage).catch(() => undefined);
  }
}

export async function cleanupWorkspaceStorage(
  o: WorkspaceInventoryOptions, ids: readonly string[], idleDays?: number,
): Promise<{ removed: string[]; skipped: string[]; interrupted?: { id: string; recoveryPath: string }[] }> {
  const pending = new Set(ids);
  const interrupted: { id: string; recoveryPath: string }[] = [];
  const removed: string[] = [];
  if (pending.size && (idleDays === undefined || (Number.isSafeInteger(idleDays) && idleDays > 0))) {
    const { entries } = await discover(o);
    for (const item of entries) {
      if (!pending.size) break;
      let retiring: string | undefined;
      try {
        const selected = await readMarker(o, item);
        if (!selected || !pending.has(selected.id)) continue;
        await mutate(o, item, async (file, r) => {
          check(r && r.id === selected.id);
          if (idleDays !== undefined) {
            check(r.source === "worker" && (o.now ?? Date.now()) - r.lastUsedAt >= idleDays * 86_400_000);
          }
          await inspect(o, r, await linked(o));
          retiring = r.id;
          await retire(o, r);
          pending.delete(r.id);
          removed.push(r.id);
          await fs.unlink(file);
        });
      } catch (error) {
        if (retiring && error instanceof InterruptedCleanup) {
          pending.delete(retiring);
          interrupted.push({ id: retiring, recoveryPath: error.recoveryPath });
        }
      }
    }
  }
  return { removed, skipped: [...pending], ...(interrupted.length ? { interrupted } : {}) };
}
