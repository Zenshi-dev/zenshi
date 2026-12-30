/**
 * Auto-quarantine manager and last-known-good plugin version rollback.
 */

import type { ZenshiPluginManifest, PluginModuleExport } from "@zenshi/plugin-sdk";

export type PluginHealthState = "healthy" | "degraded" | "quarantined" | "revoked";

export interface PluginFaultRecord {
  readonly pluginId: string;
  readonly operation: string;
  readonly message: string;
  readonly timedOut: boolean;
  readonly timestamp: number;
}

export interface PluginVersionSnapshot {
  readonly pluginId: string;
  readonly version: string;
  readonly entryPath?: string;
  readonly manifest?: ZenshiPluginManifest;
  readonly pluginExport?: PluginModuleExport;
  readonly integrity?: string;
  readonly recordedAt: number;
}

export interface PluginHealthRecord {
  readonly pluginId: string;
  readonly state: PluginHealthState;
  readonly consecutiveFailures: number;
  readonly totalFailures: number;
  readonly quarantineReason?: string;
  readonly quarantinedAt?: number;
  readonly lastFault?: PluginFaultRecord;
  readonly lastKnownGood?: PluginVersionSnapshot;
}

export interface RollbackResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly restoredVersion?: string;
  readonly error?: string;
}

export interface QuarantineManagerOptions {
  /** Number of consecutive failures before auto-quarantine triggers. Defaults to 3. */
  readonly maxConsecutiveFailures?: number;
  /** Optional callback triggered immediately when a plugin enters quarantine or revocation. */
  readonly onQuarantine?: (pluginId: string, reason: string, state: "quarantined" | "revoked") => void | Promise<void>;
}

interface MutableHealthRecord {
  state: PluginHealthState;
  consecutiveFailures: number;
  totalFailures: number;
  quarantineReason?: string;
  quarantinedAt?: number;
  lastFault?: PluginFaultRecord;
  lastKnownGood?: PluginVersionSnapshot;
}

/**
 * Tracks per-plugin runtime faults, auto-quarantines repeatedly crashing plugins,
 * blocks revoked plugins, and rolls back to last-known-good version snapshots.
 */
export class QuarantineManager {
  readonly maxConsecutiveFailures: number;
  private readonly records = new Map<string, MutableHealthRecord>();
  private readonly onQuarantine?: (
    pluginId: string,
    reason: string,
    state: "quarantined" | "revoked",
  ) => void | Promise<void>;

  constructor(options: QuarantineManagerOptions = {}) {
    this.maxConsecutiveFailures = Math.max(1, options.maxConsecutiveFailures ?? 3);
    if (options.onQuarantine) {
      this.onQuarantine = options.onQuarantine;
    }
  }

  private getOrCreate(pluginId: string): MutableHealthRecord {
    let rec = this.records.get(pluginId);
    if (!rec) {
      rec = {
        state: "healthy",
        consecutiveFailures: 0,
        totalFailures: 0,
      };
      this.records.set(pluginId, rec);
    }
    return rec;
  }

  isBlocked(pluginId: string): boolean {
    const rec = this.records.get(pluginId);
    return rec?.state === "quarantined" || rec?.state === "revoked";
  }

  getHealth(pluginId: string): PluginHealthRecord {
    const rec = this.records.get(pluginId);
    if (!rec) {
      return {
        pluginId,
        state: "healthy",
        consecutiveFailures: 0,
        totalFailures: 0,
      };
    }
    return {
      pluginId,
      state: rec.state,
      consecutiveFailures: rec.consecutiveFailures,
      totalFailures: rec.totalFailures,
      ...(rec.quarantineReason !== undefined ? { quarantineReason: rec.quarantineReason } : {}),
      ...(rec.quarantinedAt !== undefined ? { quarantinedAt: rec.quarantinedAt } : {}),
      ...(rec.lastFault !== undefined ? { lastFault: rec.lastFault } : {}),
      ...(rec.lastKnownGood !== undefined ? { lastKnownGood: rec.lastKnownGood } : {}),
    };
  }

  listHealth(): readonly PluginHealthRecord[] {
    return Array.from(this.records.keys()).map((id) => this.getHealth(id));
  }

  /**
   * Record a healthy execution to reset consecutive failure streaks for non-quarantined plugins.
   */
  recordSuccess(pluginId: string): void {
    const rec = this.getOrCreate(pluginId);
    if (rec.state === "quarantined" || rec.state === "revoked") {
      return;
    }
    rec.consecutiveFailures = 0;
    rec.state = "healthy";
  }

  /**
   * Record a verified healthy version snapshot as the rollback target for `rollbackPlugin(id)`.
   */
  recordKnownGood(snapshot: PluginVersionSnapshot): void {
    const rec = this.getOrCreate(snapshot.pluginId);
    rec.lastKnownGood = snapshot;
    if (rec.state !== "revoked") {
      rec.consecutiveFailures = 0;
      rec.state = "healthy";
      delete rec.quarantineReason;
      delete rec.quarantinedAt;
    }
  }

  /**
   * Record a plugin fault; transitions to `quarantined` automatically once consecutive
   * failures reach `maxConsecutiveFailures`.
   */
  async recordFailure(
    pluginId: string,
    operation: string,
    error: unknown,
    timedOut = false,
  ): Promise<PluginHealthRecord> {
    const rec = this.getOrCreate(pluginId);
    const message = error instanceof Error ? error.message : String(error);
    const fault: PluginFaultRecord = {
      pluginId,
      operation,
      message,
      timedOut,
      timestamp: Date.now(),
    };
    rec.lastFault = fault;
    rec.totalFailures += 1;
    rec.consecutiveFailures += 1;

    if (rec.state !== "revoked") {
      if (rec.consecutiveFailures >= this.maxConsecutiveFailures) {
        const reason = `Auto-quarantined after ${rec.consecutiveFailures} consecutive faults (last in ${operation}: ${message}).`;
        rec.state = "quarantined";
        rec.quarantineReason = reason;
        rec.quarantinedAt = Date.now();
        await this.onQuarantine?.(pluginId, reason, "quarantined");
      } else {
        rec.state = "degraded";
      }
    }

    return this.getHealth(pluginId);
  }

  /**
   * Manually quarantine or revoke a plugin immediately.
   */
  async quarantine(
    pluginId: string,
    reason: string,
    state: "quarantined" | "revoked" = "quarantined",
  ): Promise<void> {
    const rec = this.getOrCreate(pluginId);
    rec.state = state;
    rec.quarantineReason = reason;
    rec.quarantinedAt = Date.now();
    await this.onQuarantine?.(pluginId, reason, state);
  }

  /**
   * Release quarantine on a non-revoked plugin so it can be re-mounted.
   */
  releaseQuarantine(pluginId: string): boolean {
    const rec = this.records.get(pluginId);
    if (!rec || rec.state === "revoked") {
      return false;
    }
    rec.state = "healthy";
    rec.consecutiveFailures = 0;
    delete rec.quarantineReason;
    delete rec.quarantinedAt;
    return true;
  }

  /**
   * Roll back a broken/quarantined plugin to its recorded `lastKnownGood` version snapshot.
   */
  async rollbackPlugin(
    pluginId: string,
    restoreFn: (snapshot: PluginVersionSnapshot) => Promise<void>,
  ): Promise<RollbackResult> {
    const rec = this.records.get(pluginId);
    if (!rec) {
      return {
        ok: false,
        pluginId,
        error: `No health record exists for plugin "${pluginId}".`,
      };
    }
    if (rec.state === "revoked") {
      return {
        ok: false,
        pluginId,
        error: `Plugin "${pluginId}" is revoked and cannot be rolled back.`,
      };
    }
    const snapshot = rec.lastKnownGood;
    if (!snapshot) {
      return {
        ok: false,
        pluginId,
        error: `No last-known-good snapshot recorded for plugin "${pluginId}".`,
      };
    }

    const previousState = rec.state;
    const previousReason = rec.quarantineReason;
    const previousQuarantinedAt = rec.quarantinedAt;

    rec.state = "healthy";
    rec.consecutiveFailures = 0;
    delete rec.quarantineReason;
    delete rec.quarantinedAt;

    try {
      await restoreFn(snapshot);
      return {
        ok: true,
        pluginId,
        restoredVersion: snapshot.version,
      };
    } catch (err: unknown) {
      rec.state = previousState === "healthy" ? "quarantined" : previousState;
      rec.quarantineReason =
        previousReason ??
        `Rollback to ${snapshot.version} failed: ${err instanceof Error ? err.message : String(err)}`;
      rec.quarantinedAt = previousQuarantinedAt ?? Date.now();
      return {
        ok: false,
        pluginId,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
