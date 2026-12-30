/**
 * Declarative `zenshi.patch.yml` layered configuration & plugin patch loader.
 *
 * Layers (applied in deterministic precedence order):
 *   base -> profile -> user -> cli
 *
 * Features:
 * - Safe zero-code-eval YAML parsing (blocks `!!js` tags by default).
 * - Declarative conditional guards: `when.platform` and `when.env`.
 * - Plugin patch directives: override `disabled` / `config` by `id`, or `insert` new plugin entries.
 * - Full provenance tracking + `dumpConfig()` showing merged values and source layer per key.
 */

import fs from "node:fs";
import { parseSafeYaml } from "./yaml-parser.js";

export type PatchLayerName = "base" | "profile" | "user" | "cli";

export const PATCH_LAYER_ORDER: readonly PatchLayerName[] = [
  "base",
  "profile",
  "user",
  "cli",
] as const;

export interface PatchWhenCondition {
  /** Match OS platform (e.g. "win32", ["darwin", "linux"], or negated "!linux"). */
  readonly platform?: string | readonly string[];
  /** Match environment variables: string = exact equality, true = non-empty, false = unset/empty. */
  readonly env?: Readonly<Record<string, string | boolean>>;
}

export interface PatchDirectiveTarget {
  readonly id: string;
  readonly disabled?: boolean;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly when?: PatchWhenCondition;
}

export interface PatchInsertDirective {
  readonly insert: PatchDirectiveTarget;
  readonly when?: PatchWhenCondition;
}

export type PatchDirective = PatchDirectiveTarget | PatchInsertDirective;

export interface PatchLayerInput {
  readonly layer: PatchLayerName;
  readonly source: string;
  readonly yamlText?: string;
  readonly document?: Readonly<Record<string, unknown>>;
}

export interface PatchEvalEnvironment {
  readonly platform?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ConfigProvenance {
  readonly layer: PatchLayerName;
  readonly source: string;
}

export interface ResolvedPluginPatchState {
  readonly id: string;
  readonly disabled: boolean;
  readonly config: Readonly<Record<string, unknown>>;
  readonly inserted: boolean;
  readonly provenance: ConfigProvenance;
}

export interface SkippedPatchDiagnostic {
  readonly layer: PatchLayerName;
  readonly source: string;
  readonly pluginId: string;
  readonly reason: string;
}

export interface ConfigDumpEntry {
  readonly keyPath: string;
  readonly value: unknown;
  readonly layer: PatchLayerName;
  readonly source: string;
}

export interface ResolvedPatchConfig {
  readonly config: Readonly<Record<string, unknown>>;
  readonly plugins: Readonly<Record<string, ResolvedPluginPatchState>>;
  readonly provenance: Readonly<Record<string, ConfigProvenance>>;
  readonly skippedPatches: readonly SkippedPatchDiagnostic[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepClone(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item));
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepClone(v);
    }
    return out;
  }
  return value;
}

/**
 * Safely evaluate a declarative `when` condition (`when.platform` and `when.env`).
 */
export function evaluatePatchWhen(
  when: PatchWhenCondition | undefined,
  envCtx: PatchEvalEnvironment = {},
): { readonly matched: boolean; readonly reason?: string } {
  if (!when) {
    return { matched: true };
  }

  const currentPlatform = envCtx.platform ?? process.platform;
  const currentEnv = envCtx.env ?? process.env;

  if (when.platform !== undefined) {
    const patterns = Array.isArray(when.platform) ? when.platform : [when.platform];
    const positives = patterns.filter((p) => !p.startsWith("!"));
    const negatives = patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1));

    if (negatives.includes(currentPlatform)) {
      return {
        matched: false,
        reason: `when.platform excluded "${currentPlatform}"`,
      };
    }
    if (positives.length > 0 && !positives.includes(currentPlatform)) {
      return {
        matched: false,
        reason: `when.platform expected [${positives.join(", ")}], got "${currentPlatform}"`,
      };
    }
  }

  if (when.env !== undefined) {
    for (const [key, expected] of Object.entries(when.env)) {
      const actual = currentEnv[key];
      if (typeof expected === "boolean") {
        const isPresent = typeof actual === "string" && actual.length > 0;
        if (isPresent !== expected) {
          return {
            matched: false,
            reason: `when.env.${key} expected ${expected ? "non-empty" : "unset"}, got ${JSON.stringify(actual)}`,
          };
        }
      } else if (actual !== expected) {
        return {
          matched: false,
          reason: `when.env.${key} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
        };
      }
    }
  }

  return { matched: true };
}

function extractWhenCondition(raw: unknown): PatchWhenCondition | undefined {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const platformRaw = raw["platform"];
  const envRaw = raw["env"];

  let platform: string | readonly string[] | undefined;
  if (typeof platformRaw === "string") {
    platform = platformRaw;
  } else if (Array.isArray(platformRaw) && platformRaw.every((v) => typeof v === "string")) {
    platform = [...platformRaw];
  }

  let env: Record<string, string | boolean> | undefined;
  if (isPlainRecord(envRaw)) {
    env = {};
    for (const [k, v] of Object.entries(envRaw)) {
      if (typeof v === "string" || typeof v === "boolean") {
        env[k] = v;
      } else if (typeof v === "number") {
        env[k] = String(v);
      }
    }
  }

  if (platform === undefined && env === undefined) {
    return undefined;
  }
  return {
    ...(platform !== undefined ? { platform } : {}),
    ...(env !== undefined ? { env } : {}),
  };
}

function mergeWithProvenance(
  target: Record<string, unknown>,
  patch: Readonly<Record<string, unknown>>,
  provenanceMap: Record<string, ConfigProvenance>,
  prov: ConfigProvenance,
  prefix = "",
): void {
  for (const [key, value] of Object.entries(patch)) {
    // Patch directives arrays are processed by applyPatchDirectives rather than raw overwrite.
    if (prefix === "" && key === "patches") {
      continue;
    }
    if (prefix === "plugins" && key === "patches") {
      continue;
    }
    const keyPath = prefix ? `${prefix}.${key}` : key;
    if (isPlainRecord(value)) {
      const existing = target[key];
      const nextTarget: Record<string, unknown> = isPlainRecord(existing) ? existing : {};
      target[key] = nextTarget;
      mergeWithProvenance(nextTarget, value, provenanceMap, prov, keyPath);
    } else {
      target[key] = deepClone(value);
      provenanceMap[keyPath] = prov;
    }
  }
}

function applyPatchDirectives(
  rawDirectives: unknown,
  pluginStates: Map<
    string,
    {
      disabled: boolean;
      config: Record<string, unknown>;
      inserted: boolean;
      provenance: ConfigProvenance;
    }
  >,
  provenanceMap: Record<string, ConfigProvenance>,
  skipped: SkippedPatchDiagnostic[],
  prov: ConfigProvenance,
  envCtx: PatchEvalEnvironment,
): void {
  if (!Array.isArray(rawDirectives)) {
    return;
  }

  for (const item of rawDirectives) {
    if (!isPlainRecord(item)) {
      continue;
    }

    const isInsert = isPlainRecord(item["insert"]);
    const target = isInsert ? (item["insert"] as Record<string, unknown>) : item;
    const id = target["id"];
    if (typeof id !== "string" || id.trim().length === 0) {
      continue;
    }

    const outerWhen = extractWhenCondition(item["when"]);
    const innerWhen = isInsert ? extractWhenCondition(target["when"]) : undefined;

    const outerCheck = evaluatePatchWhen(outerWhen, envCtx);
    if (!outerCheck.matched) {
      skipped.push({
        layer: prov.layer,
        source: prov.source,
        pluginId: id,
        reason: outerCheck.reason ?? "when condition false",
      });
      continue;
    }
    const innerCheck = evaluatePatchWhen(innerWhen, envCtx);
    if (!innerCheck.matched) {
      skipped.push({
        layer: prov.layer,
        source: prov.source,
        pluginId: id,
        reason: innerCheck.reason ?? "when condition false",
      });
      continue;
    }

    const existing = pluginStates.get(id) ?? {
      disabled: false,
      config: {},
      inserted: isInsert,
      provenance: prov,
    };

    if (isInsert) {
      existing.inserted = true;
    }

    if (typeof target["disabled"] === "boolean") {
      existing.disabled = target["disabled"];
      provenanceMap[`plugins.entries.${id}.disabled`] = prov;
    } else if (isInsert && !pluginStates.has(id)) {
      provenanceMap[`plugins.entries.${id}.disabled`] = prov;
    }

    const cfg = target["config"];
    if (isPlainRecord(cfg)) {
      mergeWithProvenance(
        existing.config,
        cfg,
        provenanceMap,
        prov,
        `plugins.entries.${id}.config`,
      );
    }

    existing.provenance = prov;
    pluginStates.set(id, existing);
  }
}

/**
 * Load and merge declarative `zenshi.patch.yml` layers in deterministic `base -> profile -> user -> cli` order.
 */
export function loadPatchLayers(
  layers: readonly PatchLayerInput[],
  envCtx: PatchEvalEnvironment = {},
): ResolvedPatchConfig {
  // Sort stably by canonical layer precedence order.
  const rank = new Map<PatchLayerName, number>(
    PATCH_LAYER_ORDER.map((name, idx) => [name, idx]),
  );
  const ordered = [...layers].sort(
    (a, b) => (rank.get(a.layer) ?? 99) - (rank.get(b.layer) ?? 99),
  );

  const mergedConfig: Record<string, unknown> = {};
  const provenanceMap: Record<string, ConfigProvenance> = {};
  const pluginStates = new Map<
    string,
    {
      disabled: boolean;
      config: Record<string, unknown>;
      inserted: boolean;
      provenance: ConfigProvenance;
    }
  >();
  const skippedPatches: SkippedPatchDiagnostic[] = [];

  for (const input of ordered) {
    const prov: ConfigProvenance = { layer: input.layer, source: input.source };
    const parsed: unknown =
      input.document !== undefined
        ? input.document
        : input.yamlText !== undefined
          ? parseSafeYaml(input.yamlText, { allowJsTags: false })
          : {};

    if (!isPlainRecord(parsed)) {
      throw new Error(`Patch layer "${input.source}" must parse to a YAML mapping object.`);
    }

    // Check optional document-level `when` condition.
    const docWhen = extractWhenCondition(parsed["when"]);
    const docWhenResult = evaluatePatchWhen(docWhen, envCtx);
    if (!docWhenResult.matched) {
      skippedPatches.push({
        layer: prov.layer,
        source: prov.source,
        pluginId: "*",
        reason: docWhenResult.reason ?? "document when condition false",
      });
      continue;
    }

    // Merge regular config keys with per-leaf provenance.
    mergeWithProvenance(mergedConfig, parsed, provenanceMap, prov);

    // Seed enabled list from `plugins.enabled` if present.
    const pluginsSection = parsed["plugins"];
    if (isPlainRecord(pluginsSection)) {
      const enabledList = pluginsSection["enabled"];
      if (Array.isArray(enabledList)) {
        for (const item of enabledList) {
          if (typeof item === "string" && item.trim().length > 0 && !pluginStates.has(item)) {
            pluginStates.set(item, {
              disabled: false,
              config: {},
              inserted: false,
              provenance: prov,
            });
            provenanceMap[`plugins.entries.${item}.disabled`] = prov;
          }
        }
      }
      if (pluginsSection["patches"] !== undefined) {
        applyPatchDirectives(
          pluginsSection["patches"],
          pluginStates,
          provenanceMap,
          skippedPatches,
          prov,
          envCtx,
        );
      }
    }

    // Apply top-level `patches` array if present.
    if (parsed["patches"] !== undefined) {
      applyPatchDirectives(
        parsed["patches"],
        pluginStates,
        provenanceMap,
        skippedPatches,
        prov,
        envCtx,
      );
    }
  }

  const resolvedPlugins: Record<string, ResolvedPluginPatchState> = {};
  for (const id of Array.from(pluginStates.keys()).sort()) {
    const state = pluginStates.get(id);
    if (state) {
      resolvedPlugins[id] = {
        id,
        disabled: state.disabled,
        config: deepClone(state.config) as Readonly<Record<string, unknown>>,
        inserted: state.inserted,
        provenance: state.provenance,
      };
    }
  }

  return {
    config: mergedConfig,
    plugins: resolvedPlugins,
    provenance: provenanceMap,
    skippedPatches,
  };
}

/**
 * Convenience helper reading `zenshi.patch.yml` files from disk across layers.
 */
export function loadPatchFiles(
  files: readonly { readonly layer: PatchLayerName; readonly filePath: string }[],
  envCtx: PatchEvalEnvironment = {},
): ResolvedPatchConfig {
  const inputs: PatchLayerInput[] = [];
  for (const item of files) {
    if (!fs.existsSync(item.filePath)) {
      continue;
    }
    inputs.push({
      layer: item.layer,
      source: item.filePath,
      yamlText: fs.readFileSync(item.filePath, "utf8"),
    });
  }
  return loadPatchLayers(inputs, envCtx);
}

function getValueAtPath(
  root: Readonly<Record<string, unknown>>,
  plugins: Readonly<Record<string, ResolvedPluginPatchState>>,
  keyPath: string,
): unknown {
  if (keyPath.startsWith("plugins.entries.")) {
    const rest = keyPath.slice("plugins.entries.".length);
    // Match against known plugin IDs longest-first so dotted IDs (e.g. "zenshi.search") resolve accurately.
    const candidateIds = Object.keys(plugins).sort((a, b) => b.length - a.length);
    for (const pluginId of candidateIds) {
      const pluginState = plugins[pluginId];
      if (!pluginState) continue;
      if (rest === `${pluginId}.disabled`) {
        return pluginState.disabled;
      }
      if (rest.startsWith(`${pluginId}.config.`)) {
        const cfgSegments = rest.slice(`${pluginId}.config.`.length).split(".");
        let cursor: unknown = pluginState.config;
        for (const seg of cfgSegments) {
          if (!isPlainRecord(cursor)) return undefined;
          cursor = cursor[seg];
        }
        return cursor;
      }
    }
    return undefined;
  }

  const segments = keyPath.split(".");
  let cursor: unknown = root;
  for (const seg of segments) {
    if (!isPlainRecord(cursor)) {
      return undefined;
    }
    cursor = cursor[seg];
  }
  return cursor;
}

/**
 * Return a deterministic sorted provenance dump of every effective configuration key.
 */
export function dumpConfig(resolved: ResolvedPatchConfig): readonly ConfigDumpEntry[] {
  const keys = Object.keys(resolved.provenance).sort();
  const entries: ConfigDumpEntry[] = [];
  for (const keyPath of keys) {
    const prov = resolved.provenance[keyPath];
    if (!prov) continue;
    entries.push({
      keyPath,
      value: getValueAtPath(resolved.config, resolved.plugins, keyPath),
      layer: prov.layer,
      source: prov.source,
    });
  }
  return entries;
}

/**
 * Format `dumpConfig()` output into human-readable `--dump-config` text with source annotations.
 */
export function formatConfigDump(resolved: ResolvedPatchConfig): string {
  const entries = dumpConfig(resolved);
  const lines = ["# Zenshi Effective Configuration (--dump-config)"];
  for (const entry of entries) {
    lines.push(
      `${entry.keyPath}: ${JSON.stringify(entry.value)}  # [${entry.layer}] ${entry.source}`,
    );
  }
  if (resolved.skippedPatches.length > 0) {
    lines.push("# Skipped conditional patches:");
    for (const skip of resolved.skippedPatches) {
      lines.push(
        `#   - (${skip.layer}) ${skip.pluginId} from ${skip.source}: ${skip.reason}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
