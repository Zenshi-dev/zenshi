# Workspace backends

Desktop worktrees and Swarm workers use Git by default. `share` creates a linked worktree, `branch` creates an independent local clone with `--no-hardlinks`, and `inherit` uses the original directory without calling a backend. The desktop command still creates a named branch under `~/.zenshi/worktrees` and opens it as a project.

## Project storage and dependency reuse

In the desktop project menu, choose **Manage worktrees**. The settings apply to new desktop worktrees and Swarm workers for that project. All four settings are off by default. The application keeps its policy and checkout registrations in a per-project directory under `~/.zenshi/workspace-storage`. A host can override the base with an absolute `ZENSHI_WORKSPACE_STORAGE_DIR` outside the checkout. Use the same base for the desktop and workers.

**Reuse dependencies** probes the target volume. `ZENSHI_WORKSPACE_BACKEND=auto` requests the same behavior for managed workspaces. `ZENSHI_WORKSPACE_BACKEND=reflink` requests cloning only when reuse is off. An injected backend takes precedence. Repository files and RPC arguments cannot specify executable backend code.

- Windows with the bundled native engine uses block cloning for supported same-volume ReFS checkouts. On NTFS volumes supporting compression it creates independent compressed copies, including across volumes. NTFS still needs a separate copy per workspace. Savings depend on compressibility, file size and cluster size. No drive settings or existing files are changed.
- Linux and macOS require a successful forced clone probe on the same device. Unsupported platforms and volumes fall back to Git.
- The reusable backend seeds top-level `node_modules`, `target`, `.venv` and `.cache` directories individually. It publishes a directory only after the private copy succeeds. Internal directory links are rebased to that copy. Unsafe links, nested Git metadata and unsupported files can cause a directory to be skipped. Existing destinations are left alone. Run the usual install or build for missing or incompatible caches. Some dependencies embed absolute paths.
- Git still checks out the requested commit. In reusable mode, files selected by `.worktreeinclude` use best-effort file cloning or compression with an ordinary copy fallback. Default desktop Git worktrees omit these files, while ordinary workers still copy them. Seeding a changing directory is not atomic. No writable cache is hardlinked to its source.
- `handle.backendId`, `handle.includedFiles`, `handle.rejectedIncludePatterns`, `handle.dependencyDirectories` and `handle.storageRegistered` describe the result. Use dependency reuse only in trusted projects. A writable copy provides file isolation, not process isolation.

## Accounting, retention and recovery

The project total covers isolated checkouts, excluding the main working directory. The UI distinguishes allocated bytes from logical file size. Shared blocks can count more than once. The numbers do not predict how much free space a removal will yield.

- The creation limit checks existing logical usage and an estimate of the next checkout before provisioning. Concurrent creations are serialized within the process, with a project lock for other processes. Git metadata, line-ending conversions, extra include files and subsequent build output can increase usage beyond the estimate. It is an admission check, not a filesystem quota. Empty or zero means unlimited.
- A registered, unchanged worktree can be removed after confirmation. Branches are kept. Worktrees with uncertain ownership, active sessions, unmerged history, changed files (including ignored files), locks or unexpected links are protected. Older unregistered worktrees are visible for inspection. A changed checkout is never adopted as a new baseline during a refresh.
- A nonzero idle period enables bounded maintenance at desktop startup. Only expired worker directories with a confirmed dead owner, no resumable roster entry and unchanged contents are eligible. Desktop worktrees are never automatically removed. If an operation was interrupted, inspect the remaining data before taking manual action.
- Use **Checkpoints** on a registered worktree to capture its working contents and open a previous point on a new branch. Automatic checkpoints can be enabled on turn completion. Checkpoints use a temporary index and private Git refs under `refs/zenshi/checkpoints/`. The current checkout, branch and staging area remain in place. Ignored and managed paths, links, known secret filenames and nested repositories are excluded. Content exclusions are not a secret scanner. Only use in projects whose contents may safely be retained in local Git history. Checkpoints do not back up dependencies, running processes or staged and unstaged versions separately. Required filters, unresolved merges or unsafe paths can prevent a capture. Restore before removing the source checkout if you want to use the original checkout’s history in the UI.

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

Ordinary Git diff, merge, cherry-pick and explicit cleanup continue to work without a backend loaded. Backends must require no separate unmount or teardown. Exceptions propagate without automatically retrying another backend or deleting a possibly useful checkout. Inspect a failed checkout before removing it or retrying. Existing workspaces are never migrated by selecting a new backend. Host integrations enable policy and registration by setting `manageStorage: true` on `SwarmRuntime`, `GitWorktreeIsolator` or the host options of `createProjectWorktree`.
