import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ToolGuard } from "@zenshi/core";

export interface FileSnapshotEntry {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly existedBefore: boolean;
  readonly beforeContent: Buffer | null;
  readonly beforeHash: string | null;
  postAgentHash: string | null;
}

export interface TurnCheckpointRecord {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly createdAt: number;
  readonly userEntryId?: string;
  readonly leafIdBefore: string | null;
  readonly files: Map<string, FileSnapshotEntry>;
}

export interface CheckpointSummary {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly createdAt: number;
  readonly userEntryId?: string;
  readonly leafIdBefore: string | null;
  readonly files: readonly {
    readonly relativePath: string;
    readonly existedBefore: boolean;
  }[];
}

export interface RevertFilePreview {
  readonly filePath: string;
  readonly actionType: "create" | "delete" | "modify";
  readonly additions: number;
  readonly deletions: number;
  readonly diff: string;
}

export interface RollbackPreviewResult {
  readonly unavailable?: boolean;
  readonly checkpointId: string | null;
  readonly files: readonly RevertFilePreview[];
}

export interface RollbackQueryOptions {
  /** Exact committed user entry. An optional checkpoint ID must agree with this boundary. */
  readonly userEntryId?: string;
  readonly count?: number;
  readonly checkpointId?: string;
  readonly sinceTimestamp?: number;
  readonly leafIdBefore?: string | null;
  readonly forceAll?: boolean;
}

export interface RollbackResult {
  readonly ok: boolean;
  readonly restoredFiles: readonly string[];
  readonly deletedNewFiles: readonly string[];
  readonly skippedHandEditedFiles: readonly string[];
  readonly checkpointsRewound: number;
  readonly targetLeafId: string | null;
}

const MAX_CHECKPOINT_FILE_BYTES = 8 * 1024 * 1024; // 8 MiB safety cap per file
const MAX_CHECKPOINTS_PER_SESSION = 40;

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function readDiskHash(absPath: string): string | null {
  try {
    if (!fs.existsSync(absPath)) return null;
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > MAX_CHECKPOINT_FILE_BYTES) return null;
    return sha256Buffer(fs.readFileSync(absPath));
  } catch {
    return null;
  }
}

function computeCompactUnifiedDiff(
  filePath: string,
  fromText: string,
  toText: string,
): { readonly additions: number; readonly deletions: number; readonly diff: string } {
  const fromLines = fromText.length > 0 ? fromText.replace(/\r\n/g, "\n").split("\n") : [];
  const toLines = toText.length > 0 ? toText.replace(/\r\n/g, "\n").split("\n") : [];
  const maxLines = 800;

  if (fromLines.length === 0) {
    const shown = toLines.slice(0, maxLines);
    const body = shown.map((l) => `+${l}`).join("\n");
    return {
      additions: toLines.length,
      deletions: 0,
      diff: `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${toLines.length} @@\n${body}`,
    };
  }
  if (toLines.length === 0) {
    const shown = fromLines.slice(0, maxLines);
    const body = shown.map((l) => `-${l}`).join("\n");
    return {
      additions: 0,
      deletions: fromLines.length,
      diff: `--- a/${filePath}\n+++ /dev/null\n@@ -1,${fromLines.length} +0,0 @@\n${body}`,
    };
  }

  // Trim common prefix and suffix for fast O(N) diff on large files
  let prefix = 0;
  const minLen = Math.min(fromLines.length, toLines.length);
  while (prefix < minLen && fromLines[prefix] === toLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    fromLines[fromLines.length - 1 - suffix] === toLines[toLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midFrom = fromLines.slice(prefix, fromLines.length - suffix);
  const midTo = toLines.slice(prefix, toLines.length - suffix);
  const deletions = midFrom.length;
  const additions = midTo.length;

  const ctxBefore = fromLines.slice(Math.max(0, prefix - 3), prefix).map((l) => ` ${l}`);
  const ctxAfter = fromLines
    .slice(fromLines.length - suffix, Math.min(fromLines.length, fromLines.length - suffix + 3))
    .map((l) => ` ${l}`);
  const hunkLines = [
    ...ctxBefore,
    ...midFrom.slice(0, maxLines / 2).map((l) => `-${l}`),
    ...midTo.slice(0, maxLines / 2).map((l) => `+${l}`),
    ...ctxAfter,
  ];
  const oldStart = Math.max(1, prefix - ctxBefore.length + 1);
  const newStart = oldStart;
  const oldCount = ctxBefore.length + deletions + ctxAfter.length;
  const newCount = ctxBefore.length + additions + ctxAfter.length;

  return {
    additions,
    deletions,
    diff: `--- a/${filePath}\n+++ b/${filePath}\n@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${hunkLines.join("\n")}`,
  };
}

/**
 * Per-session filesystem checkpoint time-machine.
 *
 * Captures pre-mutation snapshots before `write` and `edit` tool executions and
 * records post-mutation hashes so `/rollback` and `/undo` can restore modified
 * files while optionally preserving subsequent manual edits made by the user.
 */
export class FileCheckpointManager {
  private readonly cwd: string;
  private readonly checkpoints: TurnCheckpointRecord[] = [];
  private activeCheckpoint: TurnCheckpointRecord | null = null;
  // Empty turns are valid undo boundaries but must not consume file snapshot slots.
  private readonly turns = new Map<string, { index: number; leafIdBefore: string | null }>();
  private seq = 0;

  constructor(cwd: string, private readonly getBranchIds?: () => ReadonlySet<string>) {
    this.cwd = path.resolve(cwd);
  }

  /**
   * Open a new checkpoint turn window before running a user prompt.
   */
  beginTurn(label: string, leafIdBefore: string | null, userEntryId?: string): void {
    this.seq += 1;
    const cleanLabel = label.replace(/\s+/g, " ").trim().slice(0, 72) || `Turn ${this.seq}`;
    this.activeCheckpoint = {
      id: `cp-${this.seq}`,
      index: this.seq,
      label: cleanLabel,
      createdAt: Date.now(),
      ...(userEntryId ? { userEntryId } : {}),
      leafIdBefore,
      files: new Map(),
    };
  }

  /**
   * Commit the active checkpoint if at least one file was mutated during the turn.
   */
  commitTurn(): CheckpointSummary | null {
    const current = this.activeCheckpoint;
    this.activeCheckpoint = null;
    if (!current) return null;
    if (current.userEntryId) {
      this.turns.set(current.userEntryId, { index: current.index, leafIdBefore: current.leafIdBefore });
    }
    if (current.files.size === 0) return null;
    this.checkpoints.push(current);
    if (this.checkpoints.length > MAX_CHECKPOINTS_PER_SESSION) {
      const expired = this.checkpoints.shift()!;
      // Do not silently restore a partial range after losing its first snapshot.
      for (const [id, turn] of this.turns) {
        if (turn.index > expired.index) break;
        this.turns.delete(id);
      }
    }
    return this.toSummary(current);
  }

  private onBranch(ids: ReadonlySet<string> | undefined): TurnCheckpointRecord[] {
    return this.checkpoints.filter((cp) => !ids || !cp.userEntryId || ids.has(cp.userEntryId));
  }

  listCheckpoints(): readonly CheckpointSummary[] {
    return this.onBranch(this.getBranchIds?.()).map((cp) => this.toSummary(cp));
  }

  hasTurn(userEntryId: string): boolean {
    return this.turns.has(userEntryId);
  }

  private ensureActiveSlot(): TurnCheckpointRecord {
    if (!this.activeCheckpoint) {
      this.beginTurn("Ad-hoc tool edit", null);
    }
    return this.activeCheckpoint!;
  }

  captureBeforeMutation(rawTargetPath: string): void {
    const absPath = path.resolve(this.cwd, rawTargetPath);
    const slot = this.ensureActiveSlot();
    if (slot.files.has(absPath)) {
      // Keep the earliest pre-turn baseline for this file within the checkpoint
      return;
    }

    let existedBefore = false;
    let beforeContent: Buffer | null = null;
    let beforeHash: string | null = null;

    try {
      if (fs.existsSync(absPath)) {
        const st = fs.statSync(absPath);
        if (st.isFile() && st.size <= MAX_CHECKPOINT_FILE_BYTES) {
          existedBefore = true;
          beforeContent = fs.readFileSync(absPath);
          beforeHash = sha256Buffer(beforeContent);
        } else if (st.isFile()) {
          // Oversized file: skip tracking rather than holding huge buffers
          return;
        }
      }
    } catch {
      return;
    }

    const rel = path.relative(this.cwd, absPath).replace(/\\/g, "/");
    slot.files.set(absPath, {
      absolutePath: absPath,
      relativePath: rel.startsWith("..") ? absPath : rel,
      existedBefore,
      beforeContent,
      beforeHash,
      postAgentHash: beforeHash,
    });
  }

  recordAfterMutation(rawTargetPath: string): void {
    const absPath = path.resolve(this.cwd, rawTargetPath);
    const slot = this.activeCheckpoint;
    const entry = slot?.files.get(absPath);
    if (!entry) return;
    entry.postAgentHash = readDiskHash(absPath);
  }

  /**
   * Create a `ToolGuard` that automatically snapshots files touched by `write`, `edit`, or `notebook_edit`.
   */
  createToolGuard(): ToolGuard {
    const extractTargetPath = (
      toolName: string,
      args: Readonly<Record<string, unknown>>,
    ): string | null => {
      if (toolName === "write" || toolName === "edit") {
        return typeof args["path"] === "string" && args["path"].trim().length > 0
          ? args["path"].trim()
          : null;
      }
      if (toolName === "notebook_edit") {
        const raw = args["notebook_path"] ?? args["path"];
        return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
      }
      return null;
    };

    return {
      name: "filesystem-checkpoint-recorder",
      beforeToolCall: (ctx) => {
        const target = extractTargetPath(ctx.toolName, ctx.args);
        if (target) {
          this.captureBeforeMutation(target);
        }
        return { action: "allow" };
      },
      afterToolCall: (ctx) => {
        if (!ctx.result.isError) {
          const target = extractTargetPath(ctx.toolName, ctx.args);
          if (target) {
            this.recordAfterMutation(target);
          }
        }
        return undefined;
      },
    };
  }

  /** Undefined means unavailable. An empty array is a known turn with no file changes. */
  private resolveRange(options: RollbackQueryOptions): TurnCheckpointRecord[] | undefined {
    const branch = this.getBranchIds?.();
    const active = this.onBranch(branch);
    if (options.userEntryId !== undefined) {
      const turn = this.turns.get(options.userEntryId);
      if (!turn || (branch && !branch.has(options.userEntryId))) return undefined;
      const range = active.filter((cp) => cp.index >= turn.index);
      if (options.checkpointId !== undefined && options.checkpointId !== range[0]?.id) return undefined;
      return range;
    }
    if (!active.length) return undefined;
    if (options.checkpointId) {
      const index = active.findIndex((c) => c.id === options.checkpointId || String(c.index) === options.checkpointId);
      return index < 0 ? undefined : active.slice(index);
    }
    // Compatibility for clients without a user entry. Never choose the first sibling.
    const since = options.sinceTimestamp;
    if (options.leafIdBefore !== undefined) {
      const index = active.findLastIndex((c) => c.leafIdBefore === options.leafIdBefore &&
        (since === undefined || c.createdAt >= since));
      if (index >= 0) return active.slice(index);
      if (since === undefined) return undefined;
    }
    if (since !== undefined) {
      const index = active.findIndex((c) => c.createdAt >= since);
      return index < 0 ? undefined : active.slice(index);
    }
    const steps = Math.max(1, Math.floor(options.count ?? 1));
    return active.slice(-steps);
  }

  /**
   * Preview what workspace file changes will occur if we roll back to the given checkpoint/timestamp.
   */
  previewRollback(options: RollbackQueryOptions = {}): RollbackPreviewResult {
    const slice = this.resolveRange(options);
    if (!slice) {
      return { checkpointId: null, files: [], ...(options.userEntryId !== undefined ? { unavailable: true } : {}) };
    }

    const baselineByPath = new Map<string, FileSnapshotEntry>();
    for (const cp of slice) {
      for (const [absPath, snap] of cp.files.entries()) {
        if (!baselineByPath.has(absPath)) {
          baselineByPath.set(absPath, snap);
        }
      }
    }

    const files: RevertFilePreview[] = [];
    for (const [absPath, baseline] of baselineByPath.entries()) {
      const existsNow = fs.existsSync(absPath);
      if (!baseline.existedBefore) {
        if (!existsNow) continue;
        let currentText = "";
        try {
          const buf = fs.readFileSync(absPath);
          if (!buf.includes(0)) currentText = buf.toString("utf8");
        } catch {
          // Ignore binary/unreadable
        }
        const computed = computeCompactUnifiedDiff(baseline.relativePath, currentText, "");
        files.push({
          filePath: baseline.relativePath,
          actionType: "delete",
          additions: 0,
          deletions: computed.deletions,
          diff: computed.diff,
        });
        continue;
      }

      const beforeBuf = baseline.beforeContent ?? Buffer.alloc(0);
      const beforeIsText = !beforeBuf.includes(0);
      const beforeText = beforeIsText ? beforeBuf.toString("utf8") : "";

      if (!existsNow) {
        const computed = computeCompactUnifiedDiff(baseline.relativePath, "", beforeText);
        files.push({
          filePath: baseline.relativePath,
          actionType: "create",
          additions: computed.additions,
          deletions: 0,
          diff: computed.diff,
        });
        continue;
      }

      const diskHashNow = readDiskHash(absPath);
      if (diskHashNow === baseline.beforeHash) continue;

      let currentText = "";
      try {
        const buf = fs.readFileSync(absPath);
        if (!buf.includes(0)) currentText = buf.toString("utf8");
      } catch {
        // Ignore unreadable
      }
      const computed =
        beforeIsText && currentText !== beforeText
          ? computeCompactUnifiedDiff(baseline.relativePath, currentText, beforeText)
          : { additions: 0, deletions: 0, diff: "" };
      files.push({
        filePath: baseline.relativePath,
        actionType: "modify",
        additions: computed.additions,
        deletions: computed.deletions,
        diff: computed.diff,
      });
    }

    return {
      checkpointId: slice[0]?.id ?? null,
      files,
    };
  }

  /**
   * Roll back the most recent `count` checkpoints (or back to a named `checkpointId` / timestamp).
   * By default (`preserveHandEdits: true`), files modified on disk after the agent's
   * last write are left untouched unless `forceAll: true` (`--all`) is passed.
   */
  rollback(options: RollbackQueryOptions = {}): RollbackResult {
    const slice = this.resolveRange(options);
    if (!slice) {
      return {
        ok: false,
        restoredFiles: [],
        deletedNewFiles: [],
        skippedHandEditedFiles: [],
        checkpointsRewound: 0,
        targetLeafId: null,
      };
    }

    const targetLeafId = options.userEntryId !== undefined
      ? this.turns.get(options.userEntryId)!.leafIdBefore : slice[0]?.leafIdBefore ?? null;

    // For each file across the rewound range, the earliest snapshot in `slice` holds the true baseline,
    // while the latest snapshot in `slice` holds the final `postAgentHash` left by the agent.
    const baselineByPath = new Map<
      string,
      { readonly baseline: FileSnapshotEntry; latestAgentHash: string | null }
    >();

    for (const cp of slice) {
      for (const [absPath, snap] of cp.files.entries()) {
        const existing = baselineByPath.get(absPath);
        if (!existing) {
          baselineByPath.set(absPath, {
            baseline: snap,
            latestAgentHash: snap.postAgentHash,
          });
        } else {
          existing.latestAgentHash = snap.postAgentHash;
        }
      }
    }

    const restoredFiles: string[] = [];
    const deletedNewFiles: string[] = [];
    const skippedHandEditedFiles: string[] = [];

    for (const [absPath, { baseline, latestAgentHash }] of baselineByPath.entries()) {
      const diskHashNow = readDiskHash(absPath);
      if (!options.forceAll && latestAgentHash !== diskHashNow) {
        // User edited the file externally after the agent's write
        skippedHandEditedFiles.push(baseline.relativePath);
        continue;
      }

      try {
        if (!baseline.existedBefore) {
          if (fs.existsSync(absPath)) {
            fs.unlinkSync(absPath);
            deletedNewFiles.push(baseline.relativePath);
          }
        } else if (baseline.beforeContent !== null) {
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          fs.writeFileSync(absPath, baseline.beforeContent);
          restoredFiles.push(baseline.relativePath);
        }
      } catch {
        skippedHandEditedFiles.push(baseline.relativePath);
      }
    }

    // A forced restore only skips files on I/O failure. Keep its snapshots for retry.
    const failed = options.forceAll === true && skippedHandEditedFiles.length > 0;
    if (!failed) {
      // Sibling branches can be interleaved with the selected checkpoints.
      const rewound = new Set(slice);
      for (let i = this.checkpoints.length - 1; i >= 0; i--) {
        if (rewound.has(this.checkpoints[i]!)) this.checkpoints.splice(i, 1);
      }
    }

    return {
      ok: !failed,
      restoredFiles,
      deletedNewFiles,
      skippedHandEditedFiles,
      checkpointsRewound: failed ? 0 : slice.length,
      targetLeafId,
    };
  }

  private toSummary(cp: TurnCheckpointRecord): CheckpointSummary {
    return {
      id: cp.id,
      index: cp.index,
      label: cp.label,
      createdAt: cp.createdAt,
      ...(cp.userEntryId ? { userEntryId: cp.userEntryId } : {}),
      leafIdBefore: cp.leafIdBefore,
      files: [...cp.files.values()].map((f) => ({
        relativePath: f.relativePath,
        existedBefore: f.existedBefore,
      })),
    };
  }
}
