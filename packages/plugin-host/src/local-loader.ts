/**
 * Local zero-upload plugin & TypeScript extension loader.
 *
 * Features:
 * - Discovers plugins from deterministic precedence tiers:
 *     cli-dir > workspace (.zenshi/plugins/) > linked-dev (.links.json / symlinks)
 *     > global (~/.zenshi/plugins/) > registry-cache
 * - Discovers quick hot-reloadable `.ts` / `.mjs` extensions from `.zenshi/extensions/`.
 * - Enforces Project Trust gate on untrusted workspace code plugins.
 * - Static private-import scanner blocking imports of internal `@zenshi/*` packages
 *   (`@zenshi/core`, `@zenshi/ai`, `@zenshi/session`, etc.) while allowing `@zenshi/plugin-sdk`.
 * - Native Node 24 TypeScript strip-types + ESM dynamic `import()` with cache-busting `/reload`.
 */

import fs from "node:fs";
import moduleApi from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  normalizePluginExport,
  validatePluginManifest,
  type ZenshiPluginManifest,
  type PluginModuleExport,
} from "@zenshi/plugin-sdk";

export type LocalDiscoverySource =
  | "cli-dir"
  | "workspace"
  | "link"
  | "global"
  | "registry-cache"
  | "extension";

export interface DiscoveredPluginCandidate {
  readonly id: string;
  readonly source: LocalDiscoverySource;
  readonly directory: string;
  readonly realDirectory: string;
  readonly manifestPath?: string;
  readonly entryPath?: string;
  readonly manifest?: ZenshiPluginManifest;
  readonly isExtensionFile: boolean;
  readonly trusted: boolean;
}

export interface PluginCollisionDiagnostic {
  readonly pluginId: string;
  readonly winner: DiscoveredPluginCandidate;
  readonly losers: readonly DiscoveredPluginCandidate[];
}

export interface DiscoveryIssue {
  readonly path: string;
  readonly code:
    | "INVALID_MANIFEST"
    | "UNTRUSTED_WORKSPACE_CODE"
    | "MISSING_ENTRY"
    | "FORBIDDEN_IMPORT"
    | "BROKEN_LINK";
  readonly message: string;
}

export interface LocalDiscoveryReport {
  readonly plugins: readonly DiscoveredPluginCandidate[];
  readonly extensions: readonly DiscoveredPluginCandidate[];
  readonly collisions: readonly PluginCollisionDiagnostic[];
  readonly issues: readonly DiscoveryIssue[];
}

export interface LocalDiscoveryOptions {
  readonly workspaceDir?: string;
  readonly homeDir?: string;
  readonly cliPluginDirs?: readonly string[];
  readonly linkPaths?: readonly string[];
  readonly workspaceTrusted?: boolean;
}

export const FORBIDDEN_INTERNAL_PACKAGES: readonly string[] = [
  "@zenshi/core",
  "@zenshi/ai",
  "@zenshi/session",
  "@zenshi/cli",
  "@zenshi/desktop",
  "@zenshi/plugin-host",
];

export interface ForbiddenImportMatch {
  readonly specifier: string;
  readonly filePath: string;
}

export class ForbiddenImportError extends Error {
  readonly code = "FORBIDDEN_INTERNAL_IMPORT" as const;
  readonly matches: readonly ForbiddenImportMatch[];

  constructor(matches: readonly ForbiddenImportMatch[]) {
    const detail = matches.map((m) => `"${m.specifier}" in ${m.filePath}`).join(", ");
    super(
      `Plugin violates ABI boundary by importing private internal package(s): ${detail}. Import only "@zenshi/plugin-sdk".`,
    );
    this.name = "ForbiddenImportError";
    this.matches = matches;
  }
}

/**
 * Remove JS/TS comments while preserving quoted strings and template literals.
 */
function stripCommentsPreservingStrings(source: string): string {
  let out = "";
  let i = 0;
  const len = source.length;
  let state: "code" | "single" | "double" | "template" | "line-comment" | "block-comment" = "code";

  while (i < len) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    if (state === "line-comment") {
      if (ch === "\n") {
        state = "code";
        out += "\n";
      }
      i += 1;
      continue;
    }

    if (state === "block-comment") {
      if (ch === "*" && next === "/") {
        state = "code";
        i += 2;
        continue;
      }
      if (ch === "\n") {
        out += "\n";
      }
      i += 1;
      continue;
    }

    if (state === "single" || state === "double" || state === "template") {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (
        (state === "single" && ch === "'") ||
        (state === "double" && ch === '"') ||
        (state === "template" && ch === "`")
      ) {
        state = "code";
      }
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      state = "line-comment";
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "block-comment";
      i += 2;
      continue;
    }
    if (ch === "'") state = "single";
    else if (ch === '"') state = "double";
    else if (ch === "`") state = "template";

    out += ch;
    i += 1;
  }

  return out;
}

function isForbiddenSpecifier(
  specifier: string,
  forbiddenPackages: readonly string[],
): boolean {
  for (const pkg of forbiddenPackages) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * Scan plugin TypeScript/JavaScript source text for forbidden imports of internal Zenshi packages.
 */
export function scanForbiddenImports(
  sourceCode: string,
  filePath: string,
  forbiddenPackages: readonly string[] = FORBIDDEN_INTERNAL_PACKAGES,
): readonly ForbiddenImportMatch[] {
  const cleaned = stripCommentsPreservingStrings(sourceCode);
  const matches: ForbiddenImportMatch[] = [];
  const seen = new Set<string>();

  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];

  for (const regex of patterns) {
    let hit = regex.exec(cleaned);
    while (hit) {
      const specifier = hit[1];
      if (specifier && isForbiddenSpecifier(specifier, forbiddenPackages) && !seen.has(specifier)) {
        seen.add(specifier);
        matches.push({ specifier, filePath });
      }
      hit = regex.exec(cleaned);
    }
  }

  return matches;
}

// Optional Node 24 synchronous module hook so external `.ts`/`.mjs` plugins outside the workspace
// resolve `@zenshi/plugin-sdk` cleanly to the single host SDK copy and are blocked from private packages.
const activePluginRootUrls = new Set<string>();
let moduleHookInstalled = false;

interface NodeModuleResolveContext {
  readonly parentURL?: string;
}

interface NodeModuleResolveResult {
  readonly url: string;
  readonly shortCircuit?: boolean;
}

type NodeResolveHook = (
  specifier: string,
  context: NodeModuleResolveContext,
  nextResolve: (specifier: string, context?: NodeModuleResolveContext) => NodeModuleResolveResult,
) => NodeModuleResolveResult;

interface RegisterHooksHostApi {
  registerHooks?: (hooks: { resolve: NodeResolveHook }) => unknown;
}

function resolveSdkEntryUrl(subpath: "" | "/test-kit"): string {
  // Resolve relative to this package's workspace sibling or installed node_modules.
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const targetName = subpath === "/test-kit" ? "test-kit" : "index";
  const candidates = [
    path.resolve(thisDir, "../../plugin-sdk/dist", `${targetName}.js`),
    path.resolve(thisDir, "../../plugin-sdk/src", `${targetName}.ts`),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  return subpath === "/test-kit" ? "@zenshi/plugin-sdk/test-kit" : "@zenshi/plugin-sdk";
}

function normalizeUrlForPrefixMatch(url: string): string {
  const withoutQuery = url.split("?")[0] ?? url;
  return process.platform === "win32" ? withoutQuery.toLowerCase() : withoutQuery;
}

function ensureScopedPluginModuleHook(pluginRootDir: string): void {
  const normalizedRootUrl = normalizeUrlForPrefixMatch(
    pathToFileURL(fs.realpathSync(pluginRootDir)).href.replace(/\/?$/, "/"),
  );
  activePluginRootUrls.add(normalizedRootUrl);

  if (moduleHookInstalled) {
    return;
  }

  const hostModuleApi = moduleApi as unknown as RegisterHooksHostApi;
  if (typeof hostModuleApi.registerHooks !== "function") {
    return;
  }

  moduleHookInstalled = true;
  hostModuleApi.registerHooks({
    resolve(specifier, context, nextResolve) {
      const parentUrl = context.parentURL;
      if (parentUrl) {
        const cleanParent = normalizeUrlForPrefixMatch(parentUrl);
        let insidePlugin = false;
        for (const rootUrl of activePluginRootUrls) {
          if (cleanParent.startsWith(rootUrl)) {
            insidePlugin = true;
            break;
          }
        }
        if (insidePlugin) {
          if (isForbiddenSpecifier(specifier, FORBIDDEN_INTERNAL_PACKAGES)) {
            throw new ForbiddenImportError([{ specifier, filePath: parentUrl }]);
          }
          if (specifier === "@zenshi/plugin-sdk") {
            const sdkUrl = resolveSdkEntryUrl("");
            if (sdkUrl.startsWith("file:")) {
              return { url: sdkUrl, shortCircuit: true };
            }
          }
          if (specifier === "@zenshi/plugin-sdk/test-kit") {
            const testKitUrl = resolveSdkEntryUrl("/test-kit");
            if (testKitUrl.startsWith("file:")) {
              return { url: testKitUrl, shortCircuit: true };
            }
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function readLinkRegistry(linksFile: string): readonly string[] {
  if (!fs.existsSync(linksFile)) {
    return [];
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(linksFile, "utf8"));
    if (Array.isArray(raw)) {
      return raw.filter((v): v is string => typeof v === "string");
    }
    if (typeof raw === "object" && raw !== null) {
      return Object.values(raw as Record<string, unknown>).filter(
        (v): v is string => typeof v === "string",
      );
    }
  } catch {
    return [];
  }
  return [];
}

function inspectPluginDirectory(
  dirPath: string,
  source: LocalDiscoverySource,
  trusted: boolean,
  issues: DiscoveryIssue[],
): DiscoveredPluginCandidate | null {
  const manifestPath = path.join(dirPath, "zenshi-plugin.json");
  if (!fs.existsSync(manifestPath)) {
    return null;
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err: unknown) {
    issues.push({
      path: manifestPath,
      code: "INVALID_MANIFEST",
      message: `Failed to parse JSON in ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  }

  const validation = validatePluginManifest(parsedRaw);
  if (!validation.ok) {
    issues.push({
      path: manifestPath,
      code: "INVALID_MANIFEST",
      message: `Invalid manifest in ${manifestPath}: ${validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
    });
    return null;
  }

  const manifest = validation.manifest;
  const realDir = safeRealpath(dirPath);
  let entryPath: string | undefined;

  if (manifest.entry) {
    const resolvedEntry = path.resolve(dirPath, manifest.entry);
    const realEntry = safeRealpath(resolvedEntry);
    const relative = path.relative(realDir, realEntry);
    if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.existsSync(resolvedEntry)) {
      issues.push({
        path: resolvedEntry,
        code: "MISSING_ENTRY",
        message: `Plugin "${manifest.id}" entry "${manifest.entry}" is missing or escapes plugin directory.`,
      });
      return null;
    }
    entryPath = resolvedEntry;
  }

  if (!trusted && (manifest.kind === "code" || manifest.kind === "hybrid")) {
    issues.push({
      path: dirPath,
      code: "UNTRUSTED_WORKSPACE_CODE",
      message: `Workspace code plugin "${manifest.id}" skipped because workspace is not trusted.`,
    });
    return null;
  }

  return {
    id: manifest.id,
    source,
    directory: path.resolve(dirPath),
    realDirectory: realDir,
    manifestPath,
    ...(entryPath ? { entryPath } : {}),
    manifest,
    isExtensionFile: false,
    trusted,
  };
}

function scanPluginContainerDir(
  containerDir: string,
  source: LocalDiscoverySource,
  trusted: boolean,
  out: DiscoveredPluginCandidate[],
  issues: DiscoveryIssue[],
): void {
  if (!fs.existsSync(containerDir)) {
    return;
  }
  const entries = fs.readdirSync(containerDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const childPath = path.join(containerDir, entry.name);
    let stats: fs.Stats;
    try {
      stats = fs.statSync(childPath);
    } catch {
      issues.push({
        path: childPath,
        code: "BROKEN_LINK",
        message: `Broken symlink or unreadable plugin path: ${childPath}`,
      });
      continue;
    }
    if (!stats.isDirectory()) {
      continue;
    }
    const candidate = inspectPluginDirectory(childPath, source, trusted, issues);
    if (candidate) {
      out.push(candidate);
    }
  }
}

function scanExtensionFilesDir(
  extDir: string,
  trusted: boolean,
  out: DiscoveredPluginCandidate[],
  issues: DiscoveryIssue[],
): void {
  if (!fs.existsSync(extDir)) {
    return;
  }
  const entries = fs.readdirSync(extDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (ext !== ".ts" && ext !== ".mts" && ext !== ".mjs" && ext !== ".js") {
      continue;
    }
    if (entry.name.endsWith(".d.ts")) {
      continue;
    }
    const absPath = path.join(extDir, entry.name);
    const id = `ext.${path.basename(entry.name, ext)}`;
    if (!trusted) {
      issues.push({
        path: absPath,
        code: "UNTRUSTED_WORKSPACE_CODE",
        message: `Workspace extension "${entry.name}" skipped because workspace is not trusted.`,
      });
      continue;
    }
    out.push({
      id,
      source: "extension",
      directory: path.resolve(extDir),
      realDirectory: safeRealpath(extDir),
      entryPath: absPath,
      isExtensionFile: true,
      trusted,
    });
  }
}

/**
 * Discover local plugins and `.ts`/`.mjs` extensions across all zero-upload tiers
 * with deterministic precedence and explicit collision diagnostics.
 */
export function discoverLocalPlugins(options: LocalDiscoveryOptions = {}): LocalDiscoveryReport {
  const homeDir = options.homeDir ?? os.homedir();
  const workspaceTrusted = options.workspaceTrusted ?? false;
  const issues: DiscoveryIssue[] = [];
  const rawCandidates: DiscoveredPluginCandidate[] = [];
  const extensions: DiscoveredPluginCandidate[] = [];

  // 1. CLI explicit plugin directories (highest precedence, trusted).
  for (const dir of options.cliPluginDirs ?? []) {
    if (!fs.existsSync(dir)) continue;
    const direct = inspectPluginDirectory(dir, "cli-dir", true, issues);
    if (direct) {
      rawCandidates.push(direct);
    } else {
      scanPluginContainerDir(dir, "cli-dir", true, rawCandidates, issues);
    }
  }

  // 2. Workspace `.zenshi/plugins/` (subject to workspaceTrusted for code/hybrid).
  if (options.workspaceDir) {
    scanPluginContainerDir(
      path.join(options.workspaceDir, ".zenshi", "plugins"),
      "workspace",
      workspaceTrusted,
      rawCandidates,
      issues,
    );
    scanExtensionFilesDir(
      path.join(options.workspaceDir, ".zenshi", "extensions"),
      workspaceTrusted,
      extensions,
      issues,
    );
  }

  // 3. Linked developer paths (`.links.json` + explicit `linkPaths`, trusted).
  const globalPluginsDir = path.join(homeDir, ".zenshi", "plugins");
  const linkedPaths = [
    ...(options.linkPaths ?? []),
    ...readLinkRegistry(path.join(globalPluginsDir, ".links.json")),
  ];
  for (const linkPath of linkedPaths) {
    if (!fs.existsSync(linkPath)) {
      issues.push({
        path: linkPath,
        code: "BROKEN_LINK",
        message: `Linked plugin path does not exist: ${linkPath}`,
      });
      continue;
    }
    const candidate = inspectPluginDirectory(linkPath, "link", true, issues);
    if (candidate) {
      rawCandidates.push(candidate);
    }
  }

  // 4. Global user plugins (`~/.zenshi/plugins/`) and extensions (`~/.zenshi/extensions/`).
  scanPluginContainerDir(globalPluginsDir, "global", true, rawCandidates, issues);
  scanExtensionFilesDir(path.join(homeDir, ".zenshi", "extensions"), true, extensions, issues);

  // 5. Deduplicate by plugin id keeping highest-precedence winner and recording collisions.
  const winners = new Map<string, DiscoveredPluginCandidate>();
  const loserBuckets = new Map<string, DiscoveredPluginCandidate[]>();

  for (const candidate of rawCandidates) {
    const existing = winners.get(candidate.id);
    if (!existing) {
      winners.set(candidate.id, candidate);
    } else if (existing.realDirectory !== candidate.realDirectory) {
      const bucket = loserBuckets.get(candidate.id) ?? [];
      bucket.push(candidate);
      loserBuckets.set(candidate.id, bucket);
    }
  }

  const collisions: PluginCollisionDiagnostic[] = [];
  for (const [pluginId, losers] of loserBuckets.entries()) {
    const winner = winners.get(pluginId);
    if (winner && losers.length > 0) {
      collisions.push({ pluginId, winner, losers });
    }
  }

  // Deduplicate extensions by id keeping first (workspace beats global when trusted).
  const extWinners = new Map<string, DiscoveredPluginCandidate>();
  for (const ext of extensions) {
    if (!extWinners.has(ext.id)) {
      extWinners.set(ext.id, ext);
    }
  }

  return {
    plugins: Array.from(winners.values()),
    extensions: Array.from(extWinners.values()),
    collisions,
    issues,
  };
}

export interface LoadedModuleResult {
  readonly entryPath: string;
  readonly moduleUrl: string;
  readonly reloadEpoch: number;
  readonly plugin: PluginModuleExport;
}

/**
 * Load a local `.ts`, `.mts`, `.mjs`, or `.js` plugin/extension using Node 24's native
 * TypeScript execution and cache-busting ESM `import()` for zero-build `/reload`.
 */
export async function loadLocalPluginModule(
  entryPath: string,
  reloadEpoch = 1,
): Promise<LoadedModuleResult> {
  const absPath = path.resolve(entryPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Plugin entry file does not exist: ${absPath}`);
  }

  // Static ABI boundary check BEFORE executing any plugin code.
  const source = fs.readFileSync(absPath, "utf8");
  const forbidden = scanForbiddenImports(source, absPath);
  if (forbidden.length > 0) {
    throw new ForbiddenImportError(forbidden);
  }

  const realPath = safeRealpath(absPath);
  ensureScopedPluginModuleHook(path.dirname(realPath));

  const baseUrl = pathToFileURL(realPath).href;
  const moduleUrl = `${baseUrl}?zenshi_reload=${reloadEpoch}_${Date.now()}`;

  const mod = (await import(/* @vite-ignore */ moduleUrl)) as Record<string, unknown>;
  const rawExport =
    mod["default"] ??
    mod["plugin"] ??
    (typeof mod["activate"] === "function" ? { activate: mod["activate"] } : undefined);

  const normalized = normalizePluginExport(rawExport);

  return {
    entryPath: absPath,
    moduleUrl,
    reloadEpoch,
    plugin: normalized,
  };
}
