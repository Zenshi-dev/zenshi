import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type PluginSourceKind = "github" | "npm" | "local";
export type CliPluginCategory = "plugin" | "skill" | "mcp";

export interface ParsedPluginSource {
  readonly kind: PluginSourceKind;
  readonly normalized: string;
}

export interface CliPluginRecord {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly category: CliPluginCategory;
  readonly source: PluginSourceKind | "dev-link";
  readonly path: string;
  readonly repository?: string;
  readonly installedAt: string;
}

interface ManifestMeta {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly category: CliPluginCategory;
}

/**
 * Pure source specifier classifier shared by `zenshi plugin add` / `import` and unit tests.
 */
export function parseCliPluginSource(raw: string): ParsedPluginSource {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Plugin source specification is required.");
  }
  if (/^github:/i.test(trimmed)) {
    return { kind: "github", normalized: trimmed.replace(/^github:/i, "").trim() };
  }
  if (/^npm:/i.test(trimmed)) {
    return { kind: "npm", normalized: trimmed.replace(/^npm:/i, "").trim() };
  }
  if (/^https?:\/\/github\.com\//i.test(trimmed)) {
    return { kind: "github", normalized: trimmed };
  }
  if (/^(?:[A-Za-z]:[\\/]|\/|\.\.?[\\/]|~[\\/])/.test(trimmed)) {
    return {
      kind: "local",
      normalized: trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed,
    };
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) && !trimmed.startsWith("@")) {
    return { kind: "github", normalized: trimmed };
  }
  return { kind: "npm", normalized: trimmed };
}

function getZenshiHome(): string {
  return path.join(os.homedir(), ".zenshi");
}

function getRegistryPath(): string {
  return path.join(getZenshiHome(), "cli-plugins.json");
}

function readRegistry(): CliPluginRecord[] {
  const file = getRegistryPath();
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as CliPluginRecord[]) : [];
  } catch {
    return [];
  }
}

function writeRegistry(records: readonly CliPluginRecord[]): void {
  const file = getRegistryPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`, "utf8");
}

function toSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "plugin";
}

function readManifestMeta(targetPath: string, forcedKind?: CliPluginCategory): ManifestMeta {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    const base = path.basename(targetPath, path.extname(targetPath));
    const lower = targetPath.toLowerCase();
    const category: CliPluginCategory =
      forcedKind ??
      (lower.endsWith("skill.md") ? "skill" : lower.endsWith(".json") ? "mcp" : "plugin");
    return { name: base, version: "0.1.0", description: targetPath, category };
  }

  const skillFile = path.join(targetPath, "SKILL.md");
  const pluginJson = path.join(targetPath, "plugin.json");
  const pkgJson = path.join(targetPath, "package.json");
  if (fs.existsSync(pluginJson) || fs.existsSync(pkgJson)) {
    const mPath = fs.existsSync(pluginJson) ? pluginJson : pkgJson;
    const raw = JSON.parse(fs.readFileSync(mPath, "utf8")) as Record<string, unknown>;
    return {
      name: typeof raw["name"] === "string" && raw["name"].trim() ? raw["name"].trim() : path.basename(targetPath),
      version: typeof raw["version"] === "string" && raw["version"].trim() ? raw["version"].trim() : "0.1.0",
      description: typeof raw["description"] === "string" ? raw["description"].trim() : "",
      category: forcedKind ?? "plugin",
    };
  }
  if (fs.existsSync(skillFile)) {
    const raw = fs.readFileSync(skillFile, "utf8");
    const nameMatch = /^name:\s*(.+)$/m.exec(raw);
    const descMatch = /^description:\s*(.+)$/m.exec(raw);
    return {
      name: nameMatch?.[1]?.trim() || path.basename(targetPath),
      version: "1.0.0",
      description: descMatch?.[1]?.trim() || "",
      category: forcedKind ?? "skill",
    };
  }
  throw new Error(`Directory must contain plugin.json, package.json, or SKILL.md: ${targetPath}`);
}

function findBundleEntries(rootDir: string, filterNames: readonly string[]): string[] {
  const hasRoot =
    fs.existsSync(path.join(rootDir, "plugin.json")) ||
    fs.existsSync(path.join(rootDir, "package.json")) ||
    fs.existsSync(path.join(rootDir, "SKILL.md"));
  if (hasRoot && filterNames.length === 0) {
    return [rootDir];
  }
  const found: string[] = [];
  for (const sub of ["plugins", "skills"]) {
    const subDir = path.join(rootDir, sub);
    if (!fs.existsSync(subDir)) continue;
    for (const ent of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (filterNames.length > 0 && !filterNames.includes(ent.name)) continue;
      const child = path.join(subDir, ent.name);
      if (
        fs.existsSync(path.join(child, "plugin.json")) ||
        fs.existsSync(path.join(child, "package.json")) ||
        fs.existsSync(path.join(child, "SKILL.md"))
      ) {
        found.push(child);
      }
    }
  }
  if (found.length === 0 && hasRoot) {
    return [rootDir];
  }
  return found;
}

async function confirmTrust(label: string, skipConfirm: boolean): Promise<boolean> {
  if (skipConfirm) return true;
  if (!process.stdin.isTTY) {
    process.stderr.write(`Refusing non-interactive install of "${label}" without --yes.\n`);
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Trust and install "${label}"? [y/N] `);
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function installLocalEntry(
  targetPath: string,
  options: {
    readonly devLink?: boolean;
    readonly forcedKind?: CliPluginCategory;
    readonly sourceLabel?: PluginSourceKind;
    readonly repository?: string;
  },
): CliPluginRecord {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Path does not exist: ${resolved}`);
  }
  const meta = readManifestMeta(resolved, options.forcedKind);
  const slug = toSlug(meta.name);
  const stat = fs.statSync(resolved);

  let finalPath = resolved;
  if (!options.devLink) {
    const destDir =
      meta.category === "skill"
        ? path.join(getZenshiHome(), "skills", slug)
        : meta.category === "mcp"
          ? path.join(getZenshiHome(), "extensions", "mcp", path.basename(resolved))
          : path.join(getZenshiHome(), "extensions", "plugins", slug);
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    if (stat.isFile() && meta.category === "skill") {
      fs.mkdirSync(destDir, { recursive: true });
      finalPath = path.join(destDir, "SKILL.md");
      fs.copyFileSync(resolved, finalPath);
    } else if (path.resolve(resolved) !== path.resolve(destDir)) {
      fs.cpSync(resolved, destDir, { recursive: true, force: true });
      finalPath = destDir;
    }
  }

  const record: CliPluginRecord = {
    id: `${options.devLink ? "dev" : "local"}.${meta.category}.${slug}`,
    name: meta.name,
    version: meta.version,
    category: meta.category,
    source: options.devLink ? "dev-link" : (options.sourceLabel ?? "local"),
    path: finalPath,
    ...(options.repository ? { repository: options.repository } : {}),
    installedAt: new Date().toISOString(),
  };

  const existing = readRegistry().filter((r) => r.id !== record.id);
  writeRegistry([record, ...existing]);
  return record;
}

async function cloneGitHubRepo(spec: string): Promise<{ readonly dir: string; readonly repoUrl: string }> {
  const ghMatch = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/.exec(spec);
  if (!ghMatch?.[1] || !ghMatch[2]) {
    throw new Error(`Invalid GitHub spec "${spec}". Expected owner/repo, github:owner/repo, or https://github.com/owner/repo.`);
  }
  const owner = ghMatch[1];
  const repo = ghMatch[2];
  const repoUrl = `https://github.com/${owner}/${repo}`;
  const cloneDir = path.join(getZenshiHome(), "extensions", "remote-github", toSlug(`${owner}-${repo}`));
  if (fs.existsSync(cloneDir)) {
    fs.rmSync(cloneDir, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(cloneDir), { recursive: true });
  await execFileAsync("git", ["clone", "--depth", "1", `${repoUrl}.git`, cloneDir], { timeout: 45_000 });
  return { dir: cloneDir, repoUrl };
}

async function unpackNpmPackage(spec: string): Promise<string> {
  if (!/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(?:@[a-z0-9-._^~]+)?$/i.test(spec)) {
    throw new Error(`Invalid npm package spec "${spec}".`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-npm-cli-"));
  try {
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const { stdout } = await execFileAsync(
      npmCmd,
      ["pack", spec, "--ignore-scripts", "--pack-destination", tmpDir],
      { timeout: 60_000 },
    );
    const tgzName =
      stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter((l) => l.endsWith(".tgz")).pop() ??
      fs.readdirSync(tmpDir).find((f) => f.endsWith(".tgz"));
    if (!tgzName) {
      throw new Error(`npm pack produced no archive for "${spec}".`);
    }
    const extractDir = path.join(getZenshiHome(), "extensions", "remote-npm", toSlug(spec));
    if (fs.existsSync(extractDir)) {
      fs.rmSync(extractDir, { recursive: true, force: true });
    }
    fs.mkdirSync(extractDir, { recursive: true });
    await execFileAsync(
      "tar",
      ["-xzf", path.join(tmpDir, tgzName), "-C", extractDir, "--strip-components=1"],
      { timeout: 30_000 },
    );
    return extractDir;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }
}

export async function runPluginCliCommand(argv: readonly string[]): Promise<number> {
  const sub = argv[0] ?? "list";
  const rest = argv.slice(1);
  const yes = rest.includes("--yes") || rest.includes("-y");
  const devLink = rest.includes("--link");
  let forcedKind: CliPluginCategory | undefined;
  let topic = "zenshi-plugin";
  const positional: string[] = [];

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === "--yes" || arg === "-y" || arg === "--link") continue;
    if (arg === "--kind" && rest[i + 1]) {
      const k = rest[i + 1]!;
      if (k === "plugin" || k === "skill" || k === "mcp") forcedKind = k;
      i += 1;
      continue;
    }
    if (arg === "--topic" && rest[i + 1]) {
      topic = rest[i + 1]!;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      process.stderr.write(`Unknown plugin flag: ${arg}\n`);
      return 2;
    }
    positional.push(arg);
  }

  switch (sub) {
    case "list":
    case "ls": {
      const records = readRegistry();
      if (records.length === 0) {
        process.stdout.write("No CLI-installed plugins yet. Try: zenshi plugin discover\n");
        return 0;
      }
      for (const r of records) {
        process.stdout.write(`${r.id}\t${r.category}\tv${r.version}\t${r.source}\t${r.path}\n`);
      }
      return 0;
    }

    case "remove":
    case "rm":
    case "uninstall": {
      const target = positional[0]?.trim();
      if (!target) {
        process.stderr.write("Usage: zenshi plugin remove <id-or-name>\n");
        return 2;
      }
      const records = readRegistry();
      const match = records.find(
        (r) => r.id === target || r.name.toLowerCase() === target.toLowerCase(),
      );
      if (!match) {
        process.stderr.write(`Plugin not found: ${target}\n`);
        return 1;
      }
      writeRegistry(records.filter((r) => r.id !== match.id));
      process.stdout.write(`Removed ${match.id}\n`);
      return 0;
    }

    case "discover":
    case "search": {
      const safeTopic = topic.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || "zenshi-plugin";
      const url = `https://api.github.com/search/repositories?q=topic:${encodeURIComponent(safeTopic)}&sort=stars&order=desc&per_page=30`;
      const res = await fetch(url, {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "Zenshi-CLI",
        },
      });
      if (!res.ok) {
        process.stderr.write(`GitHub topic search failed (HTTP ${res.status}).\n`);
        return 1;
      }
      const payload = (await res.json()) as {
        readonly items?: Array<{
          readonly full_name?: string;
          readonly stargazers_count?: number;
          readonly description?: string | null;
          readonly html_url?: string;
        }>;
      };
      const items = payload.items ?? [];
      if (items.length === 0) {
        process.stdout.write(
          `No public repositories tagged "${safeTopic}" found yet.\nAuthors can add topic "${safeTopic}" on GitHub to appear here.\n`,
        );
        return 0;
      }
      for (const item of items) {
        const name = item.full_name ?? "unknown";
        const stars = item.stargazers_count ?? 0;
        const desc = (item.description ?? "").replace(/\s+/g, " ").trim();
        process.stdout.write(`${name}\t★${stars}\t${desc}\n  install: zenshi plugin add github:${name}\n`);
      }
      return 0;
    }

    case "add":
    case "install": {
      const rawSpec = positional[0];
      if (!rawSpec) {
        process.stderr.write(
          "Usage: zenshi plugin add <github:owner/repo | owner/repo | npm:pkg | @scope/pkg | /local/path> [--link] [--kind plugin|skill|mcp] [--yes]\n",
        );
        return 2;
      }
      const parsed = parseCliPluginSource(rawSpec);
      if (parsed.kind === "local") {
        const installed = installLocalEntry(parsed.normalized, {
          devLink,
          ...(forcedKind ? { forcedKind } : {}),
          sourceLabel: "local",
        });
        process.stdout.write(`Installed ${installed.id} (${installed.source}) -> ${installed.path}\n`);
        return 0;
      }
      if (!(await confirmTrust(`${parsed.kind}:${parsed.normalized}`, yes))) {
        return 1;
      }
      if (parsed.kind === "github") {
        const { dir, repoUrl } = await cloneGitHubRepo(parsed.normalized);
        const entries = findBundleEntries(dir, []);
        if (entries.length === 0) {
          throw new Error(`No plugin.json, package.json, or SKILL.md found in ${repoUrl}`);
        }
        const installed = installLocalEntry(entries[0]!, {
          ...(forcedKind ? { forcedKind } : {}),
          sourceLabel: "github",
          repository: repoUrl,
        });
        process.stdout.write(`Installed ${installed.id} from ${repoUrl} -> ${installed.path}\n`);
        return 0;
      }
      const extractDir = await unpackNpmPackage(parsed.normalized);
      const installed = installLocalEntry(extractDir, {
        ...(forcedKind ? { forcedKind } : {}),
        sourceLabel: "npm",
      });
      process.stdout.write(`Installed ${installed.id} from npm:${parsed.normalized} -> ${installed.path}\n`);
      return 0;
    }

    case "import": {
      const rawSpec = positional[0];
      const filters = positional.slice(1);
      if (!rawSpec) {
        process.stderr.write("Usage: zenshi plugin import <dir | owner/repo> [plugin-name...] [--yes]\n");
        return 2;
      }
      const parsed = parseCliPluginSource(rawSpec);
      let rootDir = parsed.normalized;
      let repoUrl: string | undefined;
      if (parsed.kind === "github") {
        if (!(await confirmTrust(`github:${parsed.normalized}`, yes))) {
          return 1;
        }
        const cloned = await cloneGitHubRepo(parsed.normalized);
        rootDir = cloned.dir;
        repoUrl = cloned.repoUrl;
      } else if (parsed.kind === "npm") {
        if (!(await confirmTrust(`npm:${parsed.normalized}`, yes))) {
          return 1;
        }
        rootDir = await unpackNpmPackage(parsed.normalized);
      }
      const entries = findBundleEntries(path.resolve(rootDir), filters);
      if (entries.length === 0) {
        process.stderr.write(`No matching plugins or skills found in ${rootDir}.\n`);
        return 1;
      }
      for (const entry of entries) {
        const installed = installLocalEntry(entry, {
          ...(forcedKind ? { forcedKind } : {}),
          sourceLabel: parsed.kind,
          ...(repoUrl ? { repository: repoUrl } : {}),
        });
        process.stdout.write(`Imported ${installed.id} -> ${installed.path}\n`);
      }
      return 0;
    }

    default: {
      process.stdout.write(
        [
          "Usage:",
          "  zenshi plugin list",
          "  zenshi plugin discover [--topic zenshi-plugin]",
          "  zenshi plugin add <github:owner/repo | owner/repo | npm:pkg | /local/path> [--link] [--kind plugin|skill|mcp] [--yes]",
          "  zenshi plugin import <dir | owner/repo> [plugin-name...] [--yes]",
          "  zenshi plugin remove <id-or-name>",
        ].join("\n") + "\n",
      );
      return sub === "help" || sub === "--help" || sub === "-h" ? 0 : 2;
    }
  }
}
