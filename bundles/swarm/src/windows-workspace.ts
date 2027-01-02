import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
type Mode = "reflink" | "compact";
const binaryName = "zenshi-native.exe";
const localPath = /^[a-z]:[\\/]/i;

// The host may explicitly configure an executable. Never search PATH, the current
// directory, a checkout supplied by a caller, or arbitrary ancestors of a bundle.
async function nativeBinary(): Promise<string | undefined> {
  const override = process.env.ZENSHI_NATIVE_BIN;
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? process.env.ZENSHI_RESOURCES_PATH;
  const candidates: string[] = [];
  if (override) {
    candidates.push(override);
  } else {
    if (resources && localPath.test(resources)) {
      candidates.push(
        path.join(resources, "native", binaryName),
        path.join(resources, "app.asar.unpacked", "native", binaryName),
        path.join(resources, binaryName),
      );
    }
    const here = import.meta.url?.startsWith("file:") ? path.dirname(fileURLToPath(import.meta.url)) : "";
    if (/[\\/]bundles[\\/]swarm[\\/](?:src|dist)$/i.test(here)) {
      candidates.push(path.join(here, "../../../crates/zenshi-native/target/release", binaryName));
    }
  }
  for (const candidate of candidates) {
    if (!localPath.test(candidate) || path.extname(candidate).toLowerCase() !== ".exe") continue;
    if ((await lstat(candidate).catch(() => undefined))?.isFile()) return candidate;
  }
  return undefined;
}

async function invoke(args: string[], timeout = 300_000): Promise<unknown> {
  if (process.platform !== "win32" || args.some((arg) => /[\uD800-\uDFFF]/u.test(arg))) return undefined;
  try {
    const binary = await nativeBinary();
    if (!binary) return undefined;
    const { stdout } = await execFileAsync(binary, ["workspace", ...args], {
      cwd: path.dirname(binary), windowsHide: true, shell: false, timeout, maxBuffer: 4096,
    });
    return JSON.parse(stdout) as unknown;
  } catch {
    // Old binaries, inaccessible trees, and unsupported volumes all decline the operation.
    return undefined;
  }
}

export async function windowsWorkspaceMode(sourceRoot: string, destParent: string): Promise<Mode | undefined> {
  const value = await invoke(["probe", sourceRoot, destParent], 15_000);
  return value === "reflink" || value === "compact" ? value : undefined;
}

/** Supply the published name when staging. Junction targets are absolute on Windows.
 * On failure discard only the caller's private stage, never an existing destination. */
export async function seedWindowsDirectory(
  source: string, dest: string, mode: Mode, finalDest = dest,
): Promise<boolean> {
  return (await invoke(["seed", mode, source, dest, finalDest])) === true;
}

export async function seedWindowsFile(source: string, dest: string, mode: Mode): Promise<boolean> {
  return (await invoke(["file", mode, source, dest])) === true;
}

/** Allocated file bytes include shared extents. They are not a prediction of bytes freed. */
export async function windowsWorkspaceUsage(root: string): Promise<{ bytes: number; allocatedBytes: number } | undefined> {
  const value = await invoke(["usage", root], 120_000);
  if (!value || typeof value !== "object") return undefined;
  const { bytes, allocatedBytes } = value as Record<string, unknown>;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 ||
      typeof allocatedBytes !== "number" || !Number.isSafeInteger(allocatedBytes) || allocatedBytes < 0) return undefined;
  return { bytes, allocatedBytes };
}
