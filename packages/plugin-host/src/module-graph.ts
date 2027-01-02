import { hash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

interface PluginGraph {
  readonly root: string;
  readonly entry: string;
  readonly revision: string;
  importsEntry: boolean;
  readonly files: Map<string, string>;
  readonly reloadingCjs: Set<string>;
  readonly syncAliases: Map<string, string>;
}

// Node retains ESM URLs for the life of the process. Keep just the latest graph
// per entry and reuse its dependency URLs until a module we actually loaded changes.
const graphs = new Map<string, PluginGraph>();
const commonJsCache = createRequire(import.meta.url).cache;
// require(esm) also interns an ESM namespace by the original filename.
const syncEsmRevisions = new Map<string, string>();
let sequence = 0;

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

export function pluginGraphFor(parentUrl: string): PluginGraph | undefined {
  if (!parentUrl.startsWith("file:")) return undefined;
  const url = new URL(parentUrl);
  const parent = fileURLToPath(url);
  const revision = url.searchParams.get("zenshi_reload");
  let scope: PluginGraph | undefined;
  for (const graph of graphs.values()) {
    if (graph.syncAliases.has(parent) || (graph.files.has(parent) && (!revision || graph.revision === revision))) {
      return graph;
    }
    // Private-import checks also cover untagged callers, including node_modules.
    if ((!scope || graph.root.length > scope.root.length) && inside(graph.root, parent)) scope = graph;
  }
  return scope;
}

export function resolvePluginDependency(
  graph: PluginGraph, parentUrl: string, resolved: string, isRequire: boolean,
): string {
  if (!resolved.startsWith("file:")) return resolved;
  const url = new URL(resolved);
  const file = fileURLToPath(url);
  if (!inside(graph.root, file) || path.extname(file).toLowerCase() === ".node") return resolved;
  const parts = path.relative(graph.root, file).split(path.sep);
  if (parts.some((part) => part.toLowerCase() === "node_modules")) return resolved;

  // Relative and dynamic imports drop the parent's query. CommonJS also drops
  // the query on its own filename, so use the owning graph for those parents.
  const parent = new URL(parentUrl);
  const token = parent.searchParams.get("zenshi_reload");
  const parentFile = fileURLToPath(parent);
  if (!token && !graph.files.has(parentFile) && !graph.syncAliases.has(parentFile)) return resolved;
  const revision = token ?? graph.revision;
  if (revision === graph.revision) {
    if (!isRequire && file === graph.entry) graph.importsEntry = true;
    if (!graph.files.has(file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      graph.files.set(file, hash("sha256", fs.readFileSync(file)));
    }
  }
  if (isRequire) {
    const firstRevision = syncEsmRevisions.get(file);
    if (!firstRevision || firstRevision === graph.revision) return resolved;
    // Node drops URL queries for require(esm). Give only previously required
    // ES modules a new filename in the same directory after a graph change.
    // The load hook below still reads the exact file returned by nextResolve.
    const alias = `${file}.zenshi-${graph.revision}${path.extname(file)}`;
    if (fs.existsSync(alias)) throw new Error(`Plugin module alias conflicts with an existing file: ${alias}`);
    graph.syncAliases.set(alias, resolved);
    return pathToFileURL(alias).href;
  }
  url.searchParams.set("zenshi_reload", revision);
  return url.href;
}

export function syncModuleSource(url: string): string {
  if (!url.startsWith("file:") || !url.includes(".zenshi-")) return url;
  return pluginGraphFor(url)?.syncAliases.get(fileURLToPath(url)) ?? url;
}

export function rememberSyncEsm(url: string): void {
  if (!url.startsWith("file:")) return;
  const file = fileURLToPath(url);
  const graph = pluginGraphFor(url);
  if (graph?.files.has(file) && !syncEsmRevisions.has(file)) syncEsmRevisions.set(file, graph.revision);
}

// On Node 24, importing an evicted CommonJS re-export from ESM can leave its
// child in require.cache with loaded=false and empty exports. Let native require
// populate it once before Node constructs the ESM namespace for this revision.
export function reloadCommonJs(url: string): void {
  if (!url.startsWith("file:") || !url.includes("zenshi_reload=")) return;
  const file = fileURLToPath(url);
  if (!commonJsCache[file] && pluginGraphFor(url)?.reloadingCjs.delete(file)) {
    createRequire(url)(file);
  }
}

function unchanged(graph: PluginGraph, entry: string, source: string): boolean {
  // Cycles back into the entry must bind to this mount's own entry instance.
  if (graph.importsEntry || !graph.files.has(entry)) return false;
  try {
    for (const [file, digest] of graph.files) {
      if (file !== entry && fs.realpathSync(file) !== file) return false;
      if (hash("sha256", file === entry ? source : fs.readFileSync(file)) !== digest) return false;
    }
    return true;
  } catch {
    // A removed dependency must be resolved again by Node.
    return false;
  }
}

export function beginPluginLoad(entry: string, root: string, source: string) {
  if (!inside(root, entry)) throw new Error(`Plugin entry escapes plugin directory: ${entry}`);
  const previous = graphs.get(entry);
  const instance = String(++sequence);
  const graph = previous?.root === root && unchanged(previous, entry, source) ? previous : {
    root,
    entry,
    revision: instance,
    importsEntry: false,
    files: new Map([[entry, hash("sha256", source)]]),
    reloadingCjs: new Set<string>(),
    syncAliases: new Map<string, string>(),
  };
  graphs.set(entry, graph);

  // CJS modules (including those imported from ESM) are cached by filename.
  // Only detach modules owned by this entry, retaining them until activation succeeds.
  const saved = new Map<string, NodeJS.Module>();
  if (graph !== previous) {
    const files = previous ? [...previous.files.keys(), ...previous.syncAliases.keys()] : [entry];
    for (const file of files) {
      const cached = commonJsCache[file];
      if (cached) {
        saved.set(file, cached);
        if (cached.children.length) graph.reloadingCjs.add(file);
        delete commonJsCache[file];
      }
    }
  }
  const url = pathToFileURL(entry);
  url.searchParams.set("zenshi_reload", graph.revision);
  // An entry may keep mutable session state even when its dependencies are unchanged.
  if (graph === previous) url.searchParams.set("zenshi_instance", instance);
  return {
    moduleUrl: url.href,
    restore() {
      if (graph === previous || graphs.get(entry) !== graph) return;
      for (const file of graph.files.keys()) delete commonJsCache[file];
      for (const alias of graph.syncAliases.keys()) delete commonJsCache[alias];
      for (const [file, cached] of saved) commonJsCache[file] = cached;
      // Keep the ABI guard in force for any callbacks scheduled by a failed import.
      if (previous) graphs.set(entry, previous);
      else graph.files.clear();
    },
  };
}
