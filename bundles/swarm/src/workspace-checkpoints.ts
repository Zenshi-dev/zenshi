import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";

export interface WorkspaceCheckpoint {
  readonly id: string;
  readonly createdAt: number;
  readonly commit: string;
}

const exec = promisify(execFile);
const gitNull = process.platform === "win32" ? "NUL" : os.devNull;
const namespace = "refs/zenshi/checkpoints/";
const checkpointId = /^([a-f0-9]{32})-([1-9]\d{12})-([a-f0-9]{40}(?:[a-f0-9]{24})?)$/;
const managed = new Set([".git", ".zenshi", "node_modules", "target", ".venv", ".cache"]);

// Do not inherit a caller's repository, index, object store, identity or injected -c options.
async function git(cwd: string, args: string[], index?: string, input?: string): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^GIT_/i.test(key) || /^GIT_CONFIG_(GLOBAL|SYSTEM|NOSYSTEM)$/i.test(key)));
  const job = exec("git", [
    "-C", cwd, "--no-optional-locks", "--no-replace-objects", "-c", `core.hooksPath=${gitNull}`,
    "-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", "-c", "core.longpaths=true",
    "-c", "core.logAllRefUpdates=false", "-c", "commit.gpgSign=false", ...args,
  ], {
    // On Windows an untrusted checkout must never be searched for git.exe.
    cwd: path.dirname(process.execPath), windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    env: {
      ...env, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1",
      GIT_AUTHOR_NAME: "Zenshi", GIT_COMMITTER_NAME: "Zenshi",
      GIT_AUTHOR_EMAIL: "checkpoint@example.invalid", GIT_COMMITTER_EMAIL: "checkpoint@example.invalid",
      ...(index ? { GIT_INDEX_FILE: index } : {}),
    },
  });
  const stdin = job.child.stdin;
  const written = stdin && input !== undefined ? finished(stdin) : undefined;
  stdin?.end(input);
  const [{ stdout, stderr }] = await Promise.all([job, written]);
  // A warning about an unreadable ignore file can otherwise turn a secret into an untracked candidate.
  if (stderr && args[0] === "ls-files") throw new Error("Cannot safely enumerate workspace files");
  return stdout;
}

async function entry(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

// The host must authorize the registered path first. Never discover an enclosing repository
// after a checkout disappears, or accept a copied .git pointer into another worktree.
async function workspace(cwd: string) {
  const invalid = new Error("Expected a Git workspace root");
  if (!path.isAbsolute(cwd) || /[\0\r\n\uFFFD]/.test(cwd) || cwd.split(/[\\/]/).includes("..")) throw invalid;
  if (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(cwd)) throw invalid;
  const absolute = path.resolve(cwd);
  let parent = path.parse(absolute).root;
  for (const part of absolute.slice(parent.length).split(path.sep)) {
    parent = path.join(parent, part);
    if (!(await entry(parent))?.isDirectory()) throw invalid;
  }
  const root = await fs.realpath(cwd);
  const marker = path.join(root, ".git");
  const kind = await entry(marker);
  if (!kind?.isDirectory() && !(kind?.isFile() && kind.nlink === 1)) throw invalid;
  const info = await git(root, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--path-format=absolute", "--git-common-dir"]);
  const fields = info.replace(/\r?\n$/, "").split(/\r?\n/);
  if (fields.length !== 3 || !fields.every((field) => path.isAbsolute(field))) throw invalid;
  const [top, dir, common] = await Promise.all(fields.map((field) => fs.realpath(field)));
  if (!top || !dir || !common || path.relative(root, top)) throw invalid;
  if (kind.isDirectory()) {
    if (path.relative(marker, dir) || path.relative(dir, common)) throw invalid;
  } else {
    if (path.relative(path.join(common, "worktrees"), path.dirname(dir))) throw invalid;
    const pointer = path.join(dir, "gitdir");
    if (!(await entry(pointer))?.isFile()) throw invalid;
    const back = (await fs.readFile(pointer, "utf8")).replace(/\r?\n$/, "");
    if (path.relative(marker, await fs.realpath(path.resolve(dir, back)))) throw invalid;
  }
  for (const name of ["objects", "refs", "refs/zenshi", "refs/zenshi/checkpoints"]) {
    const stat = await entry(path.join(common, name));
    if (stat && !stat.isDirectory()) throw invalid;
  }
  // Bind to the checkout's lifetime as well as its path, even if a worker name is reused.
  const stat = await fs.stat(dir, { bigint: true });
  const scope = createHash("sha256")
    .update(`${root}\0${dir}\0${stat.ino}\0${stat.birthtimeNs}`).digest("hex").slice(0, 32);
  return { root, scope };
}

function paths(output: string): string[] {
  if (output.includes("\ufffd") || (output && !output.endsWith("\0"))) throw new Error("Invalid Git path data");
  return output.split("\0").filter(Boolean);
}

// Only pass literal regular files to Git. Never follow a link, recurse into a nested
// checkout, or add a directory pathspec that could capture more than the approved files.
async function inspect(root: string, file: string) {
  const parts = file.split("/");
  if (parts.some((part) => !part || /[\\:]|[. ]$/.test(part) || managed.has(part.toLowerCase()) ||
    /^\.zenshi-(seed|clone|checkpoint)-|^\.env|\.env(?:\.|$)|^\.(npmrc|netrc)$|\.(key|pem|pfx|p12)$/i.test(part))) return;
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = await entry(current);
    if (!stat) return "remove";
    if (stat.isDirectory()) {
      if (await entry(path.join(current, ".git"))) return;
    } else if (stat.isFile() && stat.nlink === 1) {
      return current === path.join(root, file) ? "add" : "remove";
    } else {
      return;
    }
  }
  return "remove"; // a tracked file was replaced by a directory
}

// Even diff-index can invoke clean filters before we know which files need checking.
// Disable drivers for the scan and index update, then reject affected files explicitly.
async function disableFilters(root: string): Promise<string[]> {
  const keys = paths(await git(root, ["config", "--name-only", "--list", "-z"]));
  const options: string[] = [];
  for (const key of new Set(keys)) {
    if (!/^filter\..*\.(clean|process|required)$/is.test(key)) continue;
    if (!/^filter\.[a-z0-9_.+-]+\.(clean|process|required)$/i.test(key)) {
      throw new Error("Unsupported Git filter name");
    }
    options.push("-c", `${key}=${key.endsWith(".required") ? "false" : ""}`);
  }
  return options;
}

async function snapshotTree(root: string, head: string, index: string): Promise<string> {
  const filters = await disableFilters(root);
  await git(root, ["read-tree", head], index);
  // Compare the working files with a fresh HEAD index. Live index hints such as
  // assume-unchanged must never silently hide edits from a recovery point.
  const [changed, others, ignored, conflicts] = await Promise.all([
    git(root, [...filters, "diff-index", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all",
      "--diff-filter=DMUT", "--name-only", "-z", head, "--"], index),
    git(root, ["ls-files", "-z", "--others", "--exclude-standard", ...[...managed].map((dir) => `--exclude=${dir}/`)], index),
    git(root, ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"], index),
    git(root, ["ls-files", "-z", "--unmerged"]),
  ]);
  if (conflicts) throw new Error("Cannot checkpoint an unmerged workspace");
  const excluded = new Set(paths(ignored));
  const add: string[] = [];
  const remove: string[] = [];
  for (const file of new Set([...paths(changed), ...paths(others)])) {
    if (excluded.has(file)) continue;
    const action = await inspect(root, file);
    if (action === "remove") remove.push(file);
    if (action === "add") add.push(file);
  }
  if (remove.length) {
    await git(root, ["update-index", "--force-remove", "-z", "--stdin"], index, `${remove.join("\0")}\0`);
  }
  if (add.length) {
    const input = `${add.join("\0")}\0`;
    const attrs = paths(await git(root, ["check-attr", "-z", "--stdin", "filter"], index, input));
    if (attrs.length !== add.length * 3 || attrs.some((value, i) => i % 3 === 2 && !["unspecified", "unset"].includes(value))) {
      throw new Error("Cannot checkpoint files requiring Git filters");
    }
    await git(root, [...filters, "update-index", "--add", "-z", "--stdin"], index, input);
  }
  return (await git(root, ["write-tree"], index)).trim();
}

function subject(scope: string, createdAt: number) {
  return `Workspace checkpoint ${scope} ${createdAt}`;
}

/** Snapshot working contents atop HEAD. Never move HEAD, stash, or write to the user's index. */
export async function createWorkspaceCheckpoint(cwd: string): Promise<WorkspaceCheckpoint> {
  const { root, scope } = await workspace(cwd);
  const head = (await git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), ".zenshi-checkpoint-"));
  let tree: string;
  try {
    tree = await snapshotTree(root, head, path.join(temp, "index"));
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
  const createdAt = Date.now();
  const commit = (await git(root, ["commit-tree", tree, "-p", head, "-m", subject(scope, createdAt), "-m", randomUUID()])).trim();
  const id = `${scope}-${createdAt}-${commit}`;
  if (!checkpointId.test(id) || (await git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim() !== head ||
      (await workspace(root)).scope !== scope) throw new Error("Workspace changed during checkpoint");
  await git(root, ["update-ref", "--no-deref", namespace + id, commit, "0".repeat(commit.length)]);
  return { id, createdAt, commit };
}

async function readCheckpoints(cwd: string, requested?: string): Promise<readonly WorkspaceCheckpoint[]> {
  const { root, scope } = await workspace(cwd);
  if (requested !== undefined && checkpointId.exec(requested)?.[1] !== scope) return [];
  const output = await git(root, ["for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(symref)%00%(subject)",
    namespace + (requested ?? `${scope}-*`),
  ]);
  const checkpoints: WorkspaceCheckpoint[] = [];
  for (const line of output.split(/\r?\n/)) {
    const [ref, commit, type, symbolic, message] = line.split("\0");
    if (!ref?.startsWith(namespace) || !commit || type !== "commit" || symbolic !== "") continue;
    const id = ref.slice(namespace.length);
    const match = checkpointId.exec(id);
    if (!match || match[1] !== scope || match[3] !== commit) continue;
    const createdAt = Number(match[2]);
    if (message === subject(scope, createdAt)) checkpoints.push({ id, createdAt, commit });
  }
  return checkpoints.sort((a, b) => b.createdAt - a.createdAt);
}

export async function listWorkspaceCheckpoints(cwd: string): Promise<readonly WorkspaceCheckpoint[]> {
  return readCheckpoints(cwd);
}

/** Only the direct ref for an existing checkpoint in this checkout can supply a recovery SHA. */
export async function resolveWorkspaceCheckpoint(cwd: string, id: string): Promise<string> {
  if (typeof id === "string" && checkpointId.test(id)) {
    const checkpoint = (await readCheckpoints(cwd, id)).find((item) => item.id === id);
    if (checkpoint) return checkpoint.commit;
  }
  throw new Error("Unknown workspace checkpoint");
}
