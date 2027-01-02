import fs from "node:fs";
import path from "node:path";
import { validatePluginManifest, type ZenshiPluginManifest } from "@zenshi/plugin-sdk";

const manifestNames = ["zenshi-plugin.json", "plugin.json", "package.json"] as const;

export function findPluginManifest(dir: string): string | undefined {
  return manifestNames.map((name) => path.join(dir, name))
    .find((file) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined);
}

export interface PluginDirectory {
  readonly manifestPath: string;
  readonly manifest?: ZenshiPluginManifest;
  readonly raw: Record<string, unknown>;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly entryPath?: string;
  readonly legacyIds: readonly string[];
}

export class PluginDirectoryError extends Error {
  constructor(readonly code: "INVALID_MANIFEST" | "MISSING_ENTRY", readonly path: string, message: string) {
    super(`${message} (${path})`);
  }
}

function readObject(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as Record<string, unknown>;
}

function inside(dir: string, file: string): boolean {
  const relative = path.relative(fs.realpathSync(dir), fs.realpathSync(file));
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function legacyIds(dir: string, name: string): string[] {
  const names = new Set([name, path.basename(dir)]);
  // Previous desktop versions read the package name even in SDK directories.
  for (const file of manifestNames.slice(1)) {
    const candidate = path.join(dir, file);
    if (!fs.existsSync(candidate)) continue;
    try {
      if (!inside(dir, candidate) || !fs.statSync(candidate).isFile()) continue;
      const previous = readObject(candidate)["name"];
      if (typeof previous === "string" && previous.trim()) names.add(previous.trim());
    } catch { /* A shadowed manifest cannot invalidate the selected manifest. */ }
  }
  return [...names].flatMap((value) => {
    const slug = value.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
    return [`local.${slug}`, `local.pkg.${value}`, `local.plugin.${slug}`, `dev.plugin.${slug}`];
  });
}

/** Resolve metadata and the entry without importing code. Only an absent file permits fallback. */
export function readPluginDirectory(dir: string): PluginDirectory | undefined {
  const manifestPath = findPluginManifest(dir);
  if (!manifestPath) return undefined;
  let raw: Record<string, unknown>;
  try {
    if (!inside(dir, manifestPath) || !fs.statSync(manifestPath).isFile()) throw new Error("Expected a file inside the plugin directory");
    raw = readObject(manifestPath);
  } catch (error) {
    throw new PluginDirectoryError("INVALID_MANIFEST", manifestPath, `Invalid manifest: ${String(error)}`);
  }
  let manifest: ZenshiPluginManifest | undefined;
  if (path.basename(manifestPath) === manifestNames[0]) {
    const result = validatePluginManifest(raw);
    if (!result.ok) {
      const reason = result.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
      throw new PluginDirectoryError("INVALID_MANIFEST", manifestPath, `Invalid manifest: ${reason}`);
    }
    manifest = result.manifest;
  }
  const text = (key: string) => typeof raw[key] === "string" ? raw[key].trim() : "";
  const name = text("name") || path.basename(dir);
  const slug = name.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  const fallbackId = !text("name") && slug.startsWith("local.") ? slug : `local.${slug}`;
  const id = manifest?.id ?? (text("id") || fallbackId);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) || id.includes("..") || id.endsWith(".")) {
    throw new PluginDirectoryError("INVALID_MANIFEST", manifestPath, `Invalid plugin id: ${id}`);
  }
  const entry = manifest ? manifest.entry
    : "entry" in raw ? raw["entry"]
    : "main" in raw ? raw["main"]
    : ["index.ts", "index.mts", "index.mjs", "index.js", "index.cjs"].find((file) => fs.existsSync(path.join(dir, file)));
  let entryPath: string | undefined;
  if (entry !== undefined) {
    if (typeof entry !== "string" || !entry.trim() || path.isAbsolute(entry) || path.win32.isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) {
      throw new PluginDirectoryError("INVALID_MANIFEST", manifestPath, `Invalid plugin entry for ${id}`);
    }
    entryPath = path.resolve(dir, entry);
    if (!fs.existsSync(entryPath) || !inside(dir, entryPath) || !fs.statSync(entryPath).isFile()) {
      throw new PluginDirectoryError("MISSING_ENTRY", entryPath, `Plugin "${id}" entry is missing or escapes plugin directory`);
    }
  }
  return { id, name, version: text("version") || "0.1.0", raw, manifest, manifestPath, entryPath, legacyIds: legacyIds(dir, name) };
}

/** A repository may contain a single plugin or a set of plugins and skills. */
export function findPluginBundleEntries(root: string, filters: readonly string[] = []): string[] {
  const hasSkill = (dir: string) => fs.existsSync(path.join(dir, "SKILL.md"));
  const rootManifest = findPluginManifest(root);
  const hasRoot = rootManifest || hasSkill(root);
  if (!filters.length && hasRoot && rootManifest !== path.join(root, "package.json")) return [root];
  const entries: string[] = [];
  for (const sub of ["plugins", "skills"]) {
    const parent = path.join(root, sub);
    if (!fs.existsSync(parent) || !fs.lstatSync(parent).isDirectory()) continue;
    for (const ent of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!ent.isDirectory() || (filters.length && !filters.includes(ent.name))) continue;
      const child = path.join(parent, ent.name);
      if (findPluginManifest(child) || hasSkill(child)) entries.push(child);
    }
  }
  return entries.length || !hasRoot ? entries : [root];
}
