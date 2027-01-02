import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readSkillFrontmatterFromFile } from "./frontmatter.js";
import type {
  DiscoveredRule,
  DiscoveredSkill,
  DiscoveryDiagnostic,
  DiscoveryOptions,
  DiscoveryResult,
  OverriddenSkillRecord,
  SkillFrontmatter,
  SkillSourceLayer,
  SkillSourcePriority,
  SkillsDeclaredConfig,
  SkillsDeclaredEntry,
} from "./types.js";

/**
 * Canonical list of built-in Zenshi skills.
 * Built-ins are explicitly mounted by name and NEVER blind-scanned.
 */
export const BUILTIN_SKILL_NAMES = [
  "grill-me",
  "swarm",
  "goal",
  "zenshi-ui-craft",
  "plan",
  "workflow",
  "theme",
  "plugin-dev",
  "zenshi-development",
  "generative-ui",
  "learn-memory",
  "docx",
  "pptx",
  "xlsx",
  "pdf",
  "pdf-reading",
  "draft-design-system",
] as const;

export type BuiltinSkillName = (typeof BUILTIN_SKILL_NAMES)[number];

const RULE_FILE_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);
const ROOT_INSTRUCTION_FILENAMES = ["AGENTS.md", "ZENSHI.md", "CLAUDE.md"] as const;

function normalizeDedupKey(filePath: string): string {
  const resolved = safeRealpath(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function safeRealpath(targetPath: string): string {
  try {
    return typeof fs.realpathSync.native === "function"
      ? fs.realpathSync.native(targetPath)
      : fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function expandHome(inputPath: string, homeDir: string): string {
  if (inputPath === "~") return homeDir;
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(homeDir, inputPath.slice(2));
  }
  return inputPath;
}

function directoryExists(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function fileExists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the default built-in `skills/` directory located at the repository root
 * relative to this package (`packages/skills/{src,dist}/discovery.*` -> `../../../skills`).
 */
export function resolveDefaultBuiltinSkillsDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const repoDefault = path.resolve(currentDir, "..", "..", "..", "skills");
  // The desktop main bundle lives one directory deeper than the skills package.
  for (const root of [repoDefault, path.resolve(currentDir, "../../../../skills")]) {
    if (fileExists(path.join(root, "plugin-dev", "SKILL.md"))) return root;
  }
  const resourcesPath = process.env["ZENSHI_RESOURCES_PATH"] ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const candidates = [
      path.resolve(resourcesPath, "skills"),
      path.resolve(resourcesPath, "app.asar.unpacked", "skills"),
    ];
    for (const candidate of candidates) {
      if (directoryExists(candidate)) {
        return candidate;
      }
    }
  }
  return repoDefault;
}

/**
 * Walk upward from `startDir` looking for a `.git` directory or `.git` file
 * (supporting both standard repositories and git worktrees).
 */
export function findGitRoot(startDir: string): string | undefined {
  let current = safeRealpath(startDir);
  while (true) {
    const gitMarker = path.join(current, ".git");
    if (fs.existsSync(gitMarker)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function buildWorkspaceWalkDirs(cwd: string, repoRoot?: string): string[] {
  const start = safeRealpath(cwd);
  const boundary = repoRoot ? safeRealpath(repoRoot) : findGitRoot(start);
  const dirs: string[] = [];

  let current = start;
  const boundaryKey = boundary
    ? process.platform === "win32"
      ? boundary.toLowerCase()
      : boundary
    : undefined;

  while (true) {
    dirs.push(current);
    const currentKey = process.platform === "win32" ? current.toLowerCase() : current;
    if (boundaryKey !== undefined && currentKey === boundaryKey) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    // If no .git root exists, stop at startDir to avoid scanning arbitrary parent trees.
    if (boundaryKey === undefined) {
      break;
    }
    current = parent;
  }

  return dirs;
}

function deriveSlashTriggers(frontmatter: SkillFrontmatter): {
  slashCommand?: string;
  slashTriggers: readonly string[];
} {
  if (!frontmatter.slash) {
    return { slashTriggers: [] };
  }

  const triggers = new Set<string>();
  const primaryRaw =
    frontmatter.command?.trim() || frontmatter.metadata?.command?.trim() || frontmatter.name;
  const primary = primaryRaw.startsWith("/") ? primaryRaw : `/${primaryRaw}`;
  triggers.add(primary);
  triggers.add(`/${frontmatter.name}`);

  const aliasesRaw = frontmatter.metadata?.aliases;
  if (aliasesRaw) {
    for (const part of aliasesRaw.split(",")) {
      const cleaned = part.trim();
      if (cleaned.length === 0) continue;
      triggers.add(cleaned.startsWith("/") ? cleaned : `/${cleaned}`);
    }
  }

  return {
    slashCommand: primary,
    slashTriggers: Array.from(triggers),
  };
}

function skillCatalogId(skill: DiscoveredSkill, sourcePath: string, fileKey: string): string {
  const { name, sourceLayer } = skill;
  if (sourceLayer === "builtin") return `zenshi.skill.${name === "zenshi-ui-craft" ? "ui-craft" : name}`;
  // Preserve native IDs for existing installations. Follow links by canonical file identity.
  if (!path.relative(sourcePath, skill.filePath)) {
    const dirName = path.basename(skill.dirPath);
    if (sourceLayer === "workspace-hierarchical") return `local.skill.workspace.${dirName}`;
    if (sourceLayer === "global-discovery") return `local.skill.user.${dirName}`;
  }
  const key = createHash("sha256").update(fileKey).digest("hex");
  return `local.skill.file.${key}`;
}

interface DiscoveryState {
  readonly options: DiscoveryOptions;
  readonly skillsByName: Map<string, DiscoveredSkill>;
  readonly seenSkillFileKeys: Set<string>;
  readonly overriddenSkills: OverriddenSkillRecord[];
  readonly rules: DiscoveredRule[];
  readonly seenRuleFileKeys: Set<string>;
  readonly diagnostics: DiscoveryDiagnostic[];
}

function registerSkillFile(
  state: DiscoveryState,
  skillFilePath: string,
  sourceLayer: SkillSourceLayer,
  priority: SkillSourcePriority,
  filter?: {
    readonly dirBasename: string;
    readonly includeOnly?: ReadonlySet<string>;
    readonly exclude?: ReadonlySet<string>;
  },
): void {
  if (!fileExists(skillFilePath)) {
    return;
  }

  const realFile = safeRealpath(skillFilePath);
  const fileKey = normalizeDedupKey(realFile);

  if (state.seenSkillFileKeys.has(fileKey)) {
    return;
  }

  let frontmatter: SkillFrontmatter;
  try {
    const shared = sourceLayer === "workspace-agents" || sourceLayer === "global-agents";
    frontmatter = readSkillFrontmatterFromFile(realFile, undefined, shared);
  } catch (err) {
    state.diagnostics.push({
      level: "error",
      code: "SKILL_FRONTMATTER_INVALID",
      message: err instanceof Error ? err.message : String(err),
      path: realFile,
    });
    return;
  }

  if (filter) {
    const matchesLiteral = (set: ReadonlySet<string>): boolean =>
      set.has(frontmatter.name) || set.has(filter.dirBasename);

    if (filter.includeOnly && filter.includeOnly.size > 0 && !matchesLiteral(filter.includeOnly)) {
      return;
    }
    if (filter.exclude && matchesLiteral(filter.exclude)) {
      return;
    }
  }

  state.seenSkillFileKeys.add(fileKey);

  const { slashCommand, slashTriggers } = deriveSlashTriggers(frontmatter);

  const discovered: DiscoveredSkill = {
    name: frontmatter.name,
    description: frontmatter.description,
    invoke: frontmatter.invoke,
    slash: frontmatter.slash,
    ...(frontmatter.allowedTools !== undefined ? { allowedTools: frontmatter.allowedTools } : {}),
    ...(frontmatter.metadata !== undefined ? { metadata: frontmatter.metadata } : {}),
    ...(frontmatter.maxContextTokens !== undefined
      ? { maxContextTokens: frontmatter.maxContextTokens }
      : {}),
    dirPath: path.dirname(realFile),
    filePath: realFile,
    sourceLayer,
    priority,
    ...(slashCommand !== undefined ? { slashCommand } : {}),
    slashTriggers,
  };

  const id = skillCatalogId(discovered, skillFilePath, fileKey);
  state.options.onSkillCandidate?.(discovered, id, skillFilePath);
  if (state.options.disabledSkillIds?.has(id)) return;

  const existing = state.skillsByName.get(frontmatter.name);
  if (existing) {
    state.overriddenSkills.push({
      name: frontmatter.name,
      shadowedFilePath: realFile,
      shadowedLayer: sourceLayer,
      shadowedPriority: priority,
      winnerFilePath: existing.filePath,
      winnerLayer: existing.sourceLayer,
      winnerPriority: existing.priority,
    });
    return;
  }
  state.skillsByName.set(frontmatter.name, discovered);
}

/**
 * Perform a strict 1-level scan of a skills directory (`<dir>/<child>/SKILL.md`
 * or direct `<dir>/SKILL.md`). Never recurses deeper than 1 level.
 */
function scanSkillsDirOneLevel(
  state: DiscoveryState,
  targetDir: string,
  sourceLayer: SkillSourceLayer,
  priority: SkillSourcePriority,
  literalFilter?: {
    readonly includeOnly?: readonly string[];
    readonly exclude?: readonly string[];
  },
): void {
  if (!directoryExists(targetDir)) {
    return;
  }

  const includeOnlySet =
    literalFilter?.includeOnly && literalFilter.includeOnly.length > 0
      ? new Set(literalFilter.includeOnly)
      : undefined;
  const excludeSet =
    literalFilter?.exclude && literalFilter.exclude.length > 0
      ? new Set(literalFilter.exclude)
      : undefined;

  const directSkillFile = path.join(targetDir, "SKILL.md");
  if (fileExists(directSkillFile)) {
    registerSkillFile(state, directSkillFile, sourceLayer, priority, {
      dirBasename: path.basename(targetDir),
      includeOnly: includeOnlySet,
      exclude: excludeSet,
    });
    return;
  }

  let dirEntries: fs.Dirent[];
  try {
    dirEntries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch (err) {
    state.diagnostics.push({
      level: "warn",
      code: "SKILL_DIR_UNREADABLE",
      message: err instanceof Error ? err.message : String(err),
      path: targetDir,
    });
    return;
  }

  dirEntries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of dirEntries) {
    const childPath = path.join(targetDir, entry.name);
    // Support both real directories and symlinks pointing to directories
    if (!entry.isDirectory() && !(entry.isSymbolicLink() && directoryExists(childPath))) {
      continue;
    }
    const candidateFile = path.join(childPath, "SKILL.md");
    if (!fileExists(candidateFile)) {
      continue;
    }
    registerSkillFile(state, candidateFile, sourceLayer, priority, {
      dirBasename: entry.name,
      includeOnly: includeOnlySet,
      exclude: excludeSet,
    });
  }
}

function registerSingleRuleFile(
  state: DiscoveryState,
  candidatePath: string,
  sourceLayer: SkillSourceLayer,
  priority: SkillSourcePriority,
  explicitId?: string,
): void {
  if (!fileExists(candidatePath)) {
    return;
  }
  const ext = path.extname(candidatePath).toLowerCase();
  if (!RULE_FILE_EXTENSIONS.has(ext)) {
    return;
  }
  const realFile = safeRealpath(candidatePath);
  const dedupKey = normalizeDedupKey(realFile);
  if (state.seenRuleFileKeys.has(dedupKey)) {
    return;
  }
  state.seenRuleFileKeys.add(dedupKey);

  let byteSize = 0;
  try {
    byteSize = fs.statSync(realFile).size;
  } catch {
    byteSize = 0;
  }

  state.rules.push({
    id: explicitId ?? path.basename(candidatePath, ext),
    filePath: candidatePath,
    realPath: realFile,
    sourceLayer,
    priority,
    byteSize,
  });
}

function scanRulesDir(
  state: DiscoveryState,
  rulesDir: string,
  sourceLayer: SkillSourceLayer,
  priority: SkillSourcePriority,
): void {
  if (!directoryExists(rulesDir)) {
    return;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rulesDir, { withFileTypes: true });
  } catch (err) {
    state.diagnostics.push({
      level: "warn",
      code: "RULES_DIR_UNREADABLE",
      message: err instanceof Error ? err.message : String(err),
      path: rulesDir,
    });
    return;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const candidate = path.join(rulesDir, entry.name);
    if (!entry.isFile() && !(entry.isSymbolicLink() && fileExists(candidate))) {
      continue;
    }
    registerSingleRuleFile(state, candidate, sourceLayer, priority);
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseDeclaredConfigObject(
  raw: unknown,
  configPath: string,
  diagnostics: DiscoveryDiagnostic[],
): SkillsDeclaredConfig | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    diagnostics.push({
      level: "error",
      code: "SKILLS_CONFIG_INVALID",
      message: "Declared skills.json must be a JSON object.",
      path: configPath,
    });
    return undefined;
  }

  const obj = raw as Record<string, unknown>;
  let inherits: string[] | undefined;
  if (obj["inherits"] !== undefined) {
    if (!isStringArray(obj["inherits"])) {
      diagnostics.push({
        level: "error",
        code: "SKILLS_CONFIG_INVALID_INHERITS",
        message: "'inherits' in skills.json must be an array of file paths.",
        path: configPath,
      });
      return undefined;
    }
    inherits = obj["inherits"];
  }

  let entries: (string | SkillsDeclaredEntry)[] | undefined;
  if (obj["entries"] !== undefined) {
    if (!Array.isArray(obj["entries"])) {
      diagnostics.push({
        level: "error",
        code: "SKILLS_CONFIG_INVALID_ENTRIES",
        message: "'entries' in skills.json must be an array.",
        path: configPath,
      });
      return undefined;
    }
    entries = [];
    for (const item of obj["entries"]) {
      if (typeof item === "string") {
        entries.push(item);
        continue;
      }
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (typeof rec["path"] !== "string" || rec["path"].trim().length === 0) {
          diagnostics.push({
            level: "warn",
            code: "SKILLS_CONFIG_INVALID_ENTRY",
            message: "Skipped skills.json entry missing a non-empty 'path' string.",
            path: configPath,
          });
          continue;
        }
        const includeOnly = rec["include_only"];
        const exclude = rec["exclude"];
        if (includeOnly !== undefined && !isStringArray(includeOnly)) {
          diagnostics.push({
            level: "warn",
            code: "SKILLS_CONFIG_INVALID_FILTER",
            message: "'include_only' must be a string array; entry skipped.",
            path: configPath,
          });
          continue;
        }
        if (exclude !== undefined && !isStringArray(exclude)) {
          diagnostics.push({
            level: "warn",
            code: "SKILLS_CONFIG_INVALID_FILTER",
            message: "'exclude' must be a string array; entry skipped.",
            path: configPath,
          });
          continue;
        }
        entries.push({
          path: rec["path"],
          ...(includeOnly !== undefined ? { include_only: includeOnly } : {}),
          ...(exclude !== undefined ? { exclude } : {}),
        });
        continue;
      }
      diagnostics.push({
        level: "warn",
        code: "SKILLS_CONFIG_INVALID_ENTRY",
        message: "Skipped unsupported entry type in skills.json.",
        path: configPath,
      });
    }
  }

  return {
    ...(inherits !== undefined ? { inherits } : {}),
    ...(entries !== undefined ? { entries } : {}),
  };
}

function loadDeclaredConfigRecursive(
  state: DiscoveryState,
  configPath: string,
  sourceLayer: SkillSourceLayer,
  priority: SkillSourcePriority,
  homeDir: string,
  visitedConfigs: Set<string>,
): void {
  if (!fileExists(configPath)) {
    return;
  }

  const realConfig = safeRealpath(configPath);
  const configKey = normalizeDedupKey(realConfig);
  if (visitedConfigs.has(configKey)) {
    return;
  }
  visitedConfigs.add(configKey);

  let parsedRaw: unknown;
  try {
    const content = fs.readFileSync(realConfig, "utf8");
    parsedRaw = JSON.parse(content) as unknown;
  } catch (err) {
    state.diagnostics.push({
      level: "error",
      code: "SKILLS_CONFIG_PARSE_ERROR",
      message: err instanceof Error ? err.message : String(err),
      path: realConfig,
    });
    return;
  }

  const config = parseDeclaredConfigObject(parsedRaw, realConfig, state.diagnostics);
  if (!config) return;

  const baseDir = path.dirname(realConfig);

  // Own entries take priority over inherited configs
  for (const entry of config.entries ?? []) {
    const rawEntryPath = typeof entry === "string" ? entry : entry.path;
    const expanded = expandHome(rawEntryPath, homeDir);
    const resolvedDir = path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
    scanSkillsDirOneLevel(
      state,
      resolvedDir,
      sourceLayer,
      priority,
      typeof entry === "string"
        ? undefined
        : {
            includeOnly: entry.include_only,
            exclude: entry.exclude,
          },
    );
  }

  for (const parentRef of config.inherits ?? []) {
    const expanded = expandHome(parentRef, homeDir);
    const resolvedParent = path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
    loadDeclaredConfigRecursive(
      state,
      resolvedParent,
      sourceLayer,
      priority,
      homeDir,
      visitedConfigs,
    );
  }
}

/**
 * Execute the 5-level priority discovery engine for skills and rules:
 * 1. Workspace discovery (walk from `cwd` to Git root, `.zenshi/skills/` then `.agents/skills/` at each level)
 * 2. Workspace declared config (`.zenshi/skills.json` with `inherits` & literal `include_only`/`exclude`, 1-level scan)
 * 3. Global discovery (`~/.zenshi/skills/`, `~/.agents/skills/`, `~/.zenshi/rules/`)
 * 4. Built-in skills (explicitly mounted by name, never blind-scanned)
 * 5. Global declared configs (`~/.zenshi/skills.json`)
 *
 * Uses resolved canonical realpath deduplication; higher priority wins on conflict.
 */
export function discoverSkillsAndRules(options: DiscoveryOptions = {}): DiscoveryResult {
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? (options.globalDir
    ? path.dirname(path.resolve(options.globalDir))
    : os.homedir());
  const globalDir = options.globalDir ?? path.join(homeDir, ".zenshi");
  const resolvedRepoRoot = options.repoRoot
    ? safeRealpath(options.repoRoot)
    : findGitRoot(cwd);

  const state: DiscoveryState = {
    options,
    skillsByName: new Map(),
    seenSkillFileKeys: new Set(),
    overriddenSkills: [],
    rules: [],
    seenRuleFileKeys: new Set(),
    diagnostics: [],
  };

  const walkDirs = buildWorkspaceWalkDirs(cwd, resolvedRepoRoot);
  const homeKey = normalizeDedupKey(homeDir);

  // Level 1: Workspace hierarchical discovery (closest to cwd wins over parent dirs)
  for (const dir of walkDirs) {
    scanSkillsDirOneLevel(
      state,
      path.join(dir, ".zenshi", "skills"),
      "workspace-hierarchical",
      1,
    );
    if (normalizeDedupKey(dir) !== homeKey) {
      scanSkillsDirOneLevel(state, path.join(dir, ".agents", "skills"), "workspace-agents", 1);
    }
    for (const rootFile of ROOT_INSTRUCTION_FILENAMES) {
      registerSingleRuleFile(state, path.join(dir, rootFile), "workspace-hierarchical", 1);
    }
    scanRulesDir(state, path.join(dir, ".zenshi", "rules"), "workspace-hierarchical", 1);
  }

  // Level 2: Workspace declared configs (.zenshi/skills.json along workspace walk)
  const visitedConfigs = new Set<string>();
  for (const dir of walkDirs) {
    loadDeclaredConfigRecursive(
      state,
      path.join(dir, ".zenshi", "skills.json"),
      "workspace-declared",
      2,
      homeDir,
      visitedConfigs,
    );
  }

  // Level 3: Global discovery (~/.zenshi/skills/, ~/.zenshi/rules/, ~/.zenshi/AGENTS.md)
  scanSkillsDirOneLevel(state, path.join(globalDir, "skills"), "global-discovery", 3);
  scanSkillsDirOneLevel(state, path.join(homeDir, ".agents", "skills"), "global-agents", 3);
  for (const rootFile of ROOT_INSTRUCTION_FILENAMES) {
    registerSingleRuleFile(state, path.join(globalDir, rootFile), "global-discovery", 3);
  }
  scanRulesDir(state, path.join(globalDir, "rules"), "global-discovery", 3);

  // Level 4: Built-in skills (explicitly mounted by name, NEVER blind-scanned)
  if (options.includeBuiltins !== false) {
    const builtinDir = options.builtinSkillsDir ?? resolveDefaultBuiltinSkillsDir();
    const builtinNames = options.builtinSkillNames ?? BUILTIN_SKILL_NAMES;
    for (const skillName of builtinNames) {
      const skillFile = path.join(builtinDir, skillName, "SKILL.md");
      if (!fileExists(skillFile)) {
        state.diagnostics.push({
          level: "info",
          code: "BUILTIN_SKILL_NOT_FOUND",
          message: `Built-in skill '${skillName}' not present at '${skillFile}'.`,
          path: skillFile,
        });
        continue;
      }
      registerSkillFile(state, skillFile, "builtin", 4);
    }
  }

  // Level 5: Global declared configs
  const globalConfigs = options.globalConfigPaths ?? [path.join(globalDir, "skills.json")];
  for (const cfgPath of globalConfigs) {
    loadDeclaredConfigRecursive(state, cfgPath, "global-declared", 5, homeDir, visitedConfigs);
  }

  return {
    skills: Array.from(state.skillsByName.values()),
    overriddenSkills: state.overriddenSkills,
    rules: state.rules,
    diagnostics: state.diagnostics,
    ...(resolvedRepoRoot !== undefined ? { repoRoot: resolvedRepoRoot } : {}),
  };
}
