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
  readonly leafIdBefore: string | null;
  readonly files: Map<string, FileSnapshotEntry>;
}

export interface CheckpointSummary {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly createdAt: number;
  readonly leafIdBefore: string | null;
  readonly files: readonly {
    readonly relativePath: string;
    readonly existedBefore: boolean;
  }[];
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
  private seq = 0;

  constructor(cwd: string) {
    this.cwd = path.resolve(cwd);
  }

  /**
   * Open a new checkpoint turn window before running a user prompt.
   */
  beginTurn(label: string, leafIdBefore: string | null): void {
    this.seq += 1;
    const cleanLabel = label.replace(/\s+/g, " ").trim().slice(0, 72) || `Turn ${this.seq}`;
    this.activeCheckpoint = {
      id: `cp-${this.seq}`,
      index: this.seq,
      label: cleanLabel,
      createdAt: Date.now(),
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
    if (!current || current.files.size === 0) {
      return null;
    }
    this.checkpoints.push(current);
    if (this.checkpoints.length > MAX_CHECKPOINTS_PER_SESSION) {
      this.checkpoints.splice(0, this.checkpoints.length - MAX_CHECKPOINTS_PER_SESSION);
    }
    return this.toSummary(current);
  }

  listCheckpoints(): readonly CheckpointSummary[] {
    return this.checkpoints.map((cp) => this.toSummary(cp));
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

  /**
   * Roll back the most recent `count` checkpoints (or back to a named `checkpointId`).
   * By default (`preserveHandEdits: true`), files modified on disk after the agent's
   * last write are left untouched unless `forceAll: true` (`--all`) is passed.
   */
  rollback(options: {
    readonly count?: number;
    readonly checkpointId?: string;
    readonly forceAll?: boolean;
  } = {}): RollbackResult {
    if (this.checkpoints.length === 0) {
      return {
        ok: false,
        restoredFiles: [],
        deletedNewFiles: [],
        skippedHandEditedFiles: [],
        checkpointsRewound: 0,
        targetLeafId: null,
      };
    }

    let startIdx: number;
    if (options.checkpointId) {
      const foundIdx = this.checkpoints.findIndex(
        (c) => c.id === options.checkpointId || String(c.index) === options.checkpointId,
      );
      if (foundIdx === -1) {
        return {
          ok: false,
          restoredFiles: [],
          deletedNewFiles: [],
          skippedHandEditedFiles: [],
          checkpointsRewound: 0,
          targetLeafId: null,
        };
      }
      startIdx = foundIdx;
    } else {
      const steps = Math.max(1, Math.floor(options.count ?? 1));
      startIdx = Math.max(0, this.checkpoints.length - steps);
    }

    const slice = this.checkpoints.slice(startIdx);
    const targetLeafId = slice[0]?.leafIdBefore ?? null;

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

    this.checkpoints.splice(startIdx);

    return {
      ok: true,
      restoredFiles,
      deletedNewFiles,
      skippedHandEditedFiles,
      checkpointsRewound: slice.length,
      targetLeafId,
    };
  }

  private toSummary(cp: TurnCheckpointRecord): CheckpointSummary {
    return {
      id: cp.id,
      index: cp.index,
      label: cp.label,
      createdAt: cp.createdAt,
      leafIdBefore: cp.leafIdBefore,
      files: [...cp.files.values()].map((f) => ({
        relativePath: f.relativePath,
        existedBefore: f.existedBefore,
      })),
    };
  }
}
