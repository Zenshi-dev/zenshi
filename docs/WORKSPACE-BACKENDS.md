# Workspace backends

Desktop worktrees and Swarm workers use Git by default. `share` creates a linked worktree, `branch` creates an independent local clone with `--no-hardlinks`, and `inherit` uses the original directory without calling a backend. The desktop command still creates a named branch under `~/.zenshi/worktrees` and opens it as a project.

## Opt in to file cloning

Start the desktop or CLI process with `ZENSHI_WORKSPACE_BACKEND=reflink`. Unset it to restore the default. The value is a fixed selector. No repository files or RPC parameters load backend code.

- On Linux and macOS, the backend checks that the repository and destination parent are on the same device and tests a forced file clone there. Filesystem and Node support are both required. Windows, other platforms, cross-device checkouts and unsupported filesystems use Git. No mounts, elevated access or extra packages are needed.
- When supported, Git still checks out the requested commit. Files matched by `.worktreeinclude` use best-effort file clones with a normal copy as fallback. Ordinary desktop Git worktrees continue to omit these files. Ordinary Swarm worktrees keep copying them.
- The backend also tries to seed existing top-level `node_modules`, `target`, `.venv` and `.cache` directories. Each regular file must support a forced clone. The checkout gets a separately writable view whose unchanged data blocks can be shared by the filesystem. Only links that resolve within the same dependency tree are recreated, using relative targets. A directory with an external link, unsupported file type or unavailable clone is skipped as a unit. Existing destinations are left alone. Run the usual install or build step for missing or incompatible caches. Some tools embed absolute paths in files.
- `handle.backendId`, `handle.includedFiles`, `handle.rejectedIncludePatterns` and `handle.dependencyDirectories` report what was provisioned. File cloning still takes time proportional to the number of files. It does not deduplicate Git checkouts, create an atomic snapshot of a changing source tree, or measure physical bytes saved.

Use the opt-in only for trusted projects whose local dependencies and build outputs are suitable for reuse. The workspaces provide filesystem isolation for seeded files, not a sandbox for processes.

## Host API

```ts
import {
  createProjectWorktree, GitWorktreeIsolator, reflinkWorkspaceBackend,
  SwarmRuntime, type WorkspaceBackend,
} from "@zenshi/bundle-swarm";

const backend: WorkspaceBackend = {
  id: "project-policy",
  supports: (request) => request.mode === "share" && reflinkWorkspaceBackend.supports(request),
  provision: (request, provisionGit) => reflinkWorkspaceBackend.provision(request, provisionGit),
};

const runtime = new SwarmRuntime({ repoRoot, stateDir, workspaceBackend: backend });
const isolator = new GitWorktreeIsolator({ repoRoot, backend });
const { handle } = await createProjectWorktree({ cwd: repoRoot, branchName }, { backend });
```

An injected strategy takes priority over the environment. Pass `gitWorkspaceBackend` to require Git. Desktop host options (including an optional `worktreesDir`) are separate from the renderer's `cwd` and `branchName`. Only trusted host code can supply a strategy.

`supports(request)` runs before creation. Return `false` to select Git. `provision(request, provisionGit)` can call `await provisionGit()` to obtain the normal checkout and include results, optionally requesting `{ cloneIncludes: true }`. A replacement implementation must return `{ copied, rejectedPatterns }` and leave a persistent Git workspace at `request.workspacePath` on the requested `branchName` and `baseCommit`. Use a linked Git worktree for `share` and an independent clone for `branch`. The host validates the Git marker, commit and branch. `request.source` distinguishes `desktop` and `worker`.

Ordinary Git diff, merge, cherry-pick and explicit cleanup continue to work without a backend loaded. Backends must require no separate unmount or teardown. Exceptions propagate without automatically retrying another backend or deleting a possibly useful checkout. Inspect a failed checkout before removing it or retrying. Existing workspaces are never migrated by selecting a new backend. There is no background workspace deletion, storage quota or automatic checkpoint service.
