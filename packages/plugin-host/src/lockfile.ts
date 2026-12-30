/**
 * Deterministic `plugins.lock.json` reader and atomic writer for offline verification,
 * rollback snapshots, and exact-pair version exemptions.
 */

import fs from "node:fs";
import path from "node:path";
import type { ApiVersionString } from "@zenshi/plugin-sdk";
import type { VersionExemptionRecord } from "./compat.js";

export type LockedPluginSource = "registry" | "local" | "link" | "lpkg";

export interface LockedPluginEntry {
  readonly version: string;
  readonly source: LockedPluginSource;
  readonly apiVersion: ApiVersionString;
  readonly quarantined: boolean;
  readonly registryUrl?: string;
  readonly resolvedPath?: string;
  readonly integrity?: string;
  readonly signatureKeyId?: string;
  readonly lastKnownGoodVersion?: string;
  readonly lastKnownGoodPath?: string;
  readonly installedAt?: string;
}

export interface PluginsLockfile {
  readonly lockfileVersion: 1;
  readonly plugins: Readonly<Record<string, LockedPluginEntry>>;
  readonly versionExemptions: Readonly<Record<string, VersionExemptionRecord>>;
}

export function createEmptyLockfile(): PluginsLockfile {
  return {
    lockfileVersion: 1,
    plugins: {},
    versionExemptions: {},
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const VALID_SOURCES = new Set<string>(["registry", "local", "link", "lpkg"]);

/**
 * Parse and validate raw `plugins.lock.json` JSON text.
 */
export function parseLockfile(rawJson: string): PluginsLockfile {
  const parsed: unknown = JSON.parse(rawJson);
  if (!isPlainRecord(parsed)) {
    throw new Error("Invalid plugins.lock.json: root must be a JSON object.");
  }
  if (parsed["lockfileVersion"] !== 1) {
    throw new Error(
      `Unsupported plugins.lock.json lockfileVersion: ${String(parsed["lockfileVersion"])}. Expected 1.`,
    );
  }

  const pluginsRaw = parsed["plugins"];
  const plugins: Record<string, LockedPluginEntry> = {};
  if (pluginsRaw !== undefined) {
    if (!isPlainRecord(pluginsRaw)) {
      throw new Error("Invalid plugins.lock.json: plugins must be an object.");
    }
    for (const id of Object.keys(pluginsRaw).sort()) {
      const item = pluginsRaw[id];
      if (!isPlainRecord(item)) {
        throw new Error(`Invalid plugins.lock.json entry for "${id}": must be an object.`);
      }
      const version = item["version"];
      const source = item["source"];
      const apiVersion = item["apiVersion"];
      const quarantined = item["quarantined"];
      if (typeof version !== "string" || version.length === 0) {
        throw new Error(`Invalid plugins.lock.json entry "${id}": missing version.`);
      }
      if (typeof source !== "string" || !VALID_SOURCES.has(source)) {
        throw new Error(`Invalid plugins.lock.json entry "${id}": invalid source "${String(source)}".`);
      }
      if (typeof apiVersion !== "string" || !/^\d+\.\d+$/.test(apiVersion)) {
        throw new Error(`Invalid plugins.lock.json entry "${id}": invalid apiVersion.`);
      }
      if (typeof quarantined !== "boolean") {
        throw new Error(`Invalid plugins.lock.json entry "${id}": quarantined must be boolean.`);
      }

      plugins[id] = {
        version,
        source: source as LockedPluginSource,
        apiVersion: apiVersion as ApiVersionString,
        quarantined,
        ...(typeof item["registryUrl"] === "string" ? { registryUrl: item["registryUrl"] } : {}),
        ...(typeof item["resolvedPath"] === "string" ? { resolvedPath: item["resolvedPath"] } : {}),
        ...(typeof item["integrity"] === "string" ? { integrity: item["integrity"] } : {}),
        ...(typeof item["signatureKeyId"] === "string"
          ? { signatureKeyId: item["signatureKeyId"] }
          : {}),
        ...(typeof item["lastKnownGoodVersion"] === "string"
          ? { lastKnownGoodVersion: item["lastKnownGoodVersion"] }
          : {}),
        ...(typeof item["lastKnownGoodPath"] === "string"
          ? { lastKnownGoodPath: item["lastKnownGoodPath"] }
          : {}),
        ...(typeof item["installedAt"] === "string" ? { installedAt: item["installedAt"] } : {}),
      };
    }
  }

  const exemptionsRaw = parsed["versionExemptions"];
  const versionExemptions: Record<string, VersionExemptionRecord> = {};
  if (exemptionsRaw !== undefined) {
    if (!isPlainRecord(exemptionsRaw)) {
      throw new Error("Invalid plugins.lock.json: versionExemptions must be an object.");
    }
    for (const key of Object.keys(exemptionsRaw).sort()) {
      const entry = exemptionsRaw[key];
      if (!isPlainRecord(entry)) {
        throw new Error(`Invalid versionExemption "${key}": must be an object.`);
      }
      const allowed = entry["allowedZenshiVersions"];
      const acceptedRiskAt = entry["acceptedRiskAt"];
      if (!Array.isArray(allowed) || !allowed.every((v) => typeof v === "string")) {
        throw new Error(
          `Invalid versionExemption "${key}": allowedZenshiVersions must be string[].`,
        );
      }
      if (typeof acceptedRiskAt !== "string") {
        throw new Error(`Invalid versionExemption "${key}": acceptedRiskAt must be ISO string.`);
      }
      versionExemptions[key] = {
        allowedZenshiVersions: [...allowed],
        acceptedRiskAt,
      };
    }
  }

  return {
    lockfileVersion: 1,
    plugins,
    versionExemptions,
  };
}

/**
 * Serialize a lockfile deterministically (sorted plugin IDs and sorted exemption keys).
 */
export function serializeLockfile(lockfile: PluginsLockfile): string {
  const sortedPlugins: Record<string, LockedPluginEntry> = {};
  for (const id of Object.keys(lockfile.plugins).sort()) {
    const entry = lockfile.plugins[id];
    if (entry) {
      sortedPlugins[id] = entry;
    }
  }

  const sortedExemptions: Record<string, VersionExemptionRecord> = {};
  for (const key of Object.keys(lockfile.versionExemptions).sort()) {
    const entry = lockfile.versionExemptions[key];
    if (entry) {
      sortedExemptions[key] = {
        allowedZenshiVersions: [...entry.allowedZenshiVersions].sort(),
        acceptedRiskAt: entry.acceptedRiskAt,
      };
    }
  }

  const canonical: PluginsLockfile = {
    lockfileVersion: 1,
    plugins: sortedPlugins,
    versionExemptions: sortedExemptions,
  };

  return `${JSON.stringify(canonical, null, 2)}\n`;
}

/**
 * Read `plugins.lock.json` from disk, returning an empty lockfile if it does not yet exist.
 */
export function readLockfile(lockfilePath: string): PluginsLockfile {
  if (!fs.existsSync(lockfilePath)) {
    return createEmptyLockfile();
  }
  const raw = fs.readFileSync(lockfilePath, "utf8");
  return parseLockfile(raw);
}

/**
 * Atomically write `plugins.lock.json` via temporary sibling file + rename.
 */
export function writeLockfile(lockfilePath: string, lockfile: PluginsLockfile): void {
  const dir = path.dirname(lockfilePath);
  fs.mkdirSync(dir, { recursive: true });
  const serialized = serializeLockfile(lockfile);
  const tempPath = `${lockfilePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, serialized, "utf8");
  fs.renameSync(tempPath, lockfilePath);
}

/**
 * Return an updated immutable lockfile with a single plugin entry inserted or replaced,
 * automatically preserving `lastKnownGoodVersion` when upgrading versions.
 */
export function upsertLockedPlugin(
  lockfile: PluginsLockfile,
  pluginId: string,
  entry: LockedPluginEntry,
): PluginsLockfile {
  const prev = lockfile.plugins[pluginId];
  const lastKnownGoodVersion =
    entry.lastKnownGoodVersion ??
    (prev && !prev.quarantined && prev.version !== entry.version
      ? prev.version
      : prev?.lastKnownGoodVersion);
  const lastKnownGoodPath =
    entry.lastKnownGoodPath ??
    (prev && !prev.quarantined && prev.version !== entry.version
      ? prev.resolvedPath
      : prev?.lastKnownGoodPath);

  const nextEntry: LockedPluginEntry = {
    ...entry,
    ...(lastKnownGoodVersion !== undefined ? { lastKnownGoodVersion } : {}),
    ...(lastKnownGoodPath !== undefined ? { lastKnownGoodPath } : {}),
  };

  return {
    lockfileVersion: 1,
    plugins: {
      ...lockfile.plugins,
      [pluginId]: nextEntry,
    },
    versionExemptions: lockfile.versionExemptions,
  };
}
