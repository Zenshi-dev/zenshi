import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  seedWindowsDirectory,
  seedWindowsFile,
  windowsWorkspaceMode,
  windowsWorkspaceUsage,
} from "../src/windows-workspace.js";

const native = fileURLToPath(new URL("../../../crates/zenshi-native/target/release/zenshi-native.exe", import.meta.url));
const roots: string[] = [];

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zenshi-win-workspace-"));
  roots.push(root);
  const source = path.join(root, "sample project", "node_modules");
  const worker = path.join(root, "worker");
  await fs.mkdir(source, { recursive: true });
  await fs.mkdir(worker);
  return { root, source, worker };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, maxRetries: 4 });
});

it("declines relative binary overrides, missing binaries and unsupported platforms", async () => {
  const { source, worker } = await fixture();
  for (const override of ["zenshi-native.exe", path.join(worker, "missing.exe")]) {
    vi.stubEnv("ZENSHI_NATIVE_BIN", override);
    expect(await windowsWorkspaceMode(source, worker)).toBeUndefined();
    expect(await windowsWorkspaceUsage(source)).toBeUndefined();
    expect(await seedWindowsDirectory(source, path.join(worker, "deps"), "compact")).toBe(false);
    expect(await seedWindowsFile(source, path.join(worker, "data"), "compact")).toBe(false);
  }
  expect(await fs.readdir(worker)).toEqual([]);
});

describe.runIf(process.platform === "win32" && existsSync(native))("Windows native workspace", () => {
  it("measures allocation and keeps the source and two staged workers independent through pnpm junctions", async () => {
    vi.stubEnv("ZENSHI_NATIVE_BIN", "");
    const { root, source, worker } = await fixture();
    const mode = await windowsWorkspaceMode(source, worker);
    expect(await fs.readdir(worker)).toEqual([]);
    if (!mode) return;
    const pkg = path.join(source, ".pnpm", "sample@1", "node_modules", "sample");
    await fs.mkdir(pkg, { recursive: true });
    const payload = Buffer.alloc(4 * 1024 * 1024 + 17, 0x42);
    await fs.writeFile(path.join(pkg, "data.bin"), payload);
    await fs.symlink(pkg, path.join(source, "sample"), "junction");
    const initial = await windowsWorkspaceUsage(source);
    expect(initial?.bytes).toBe(payload.byteLength);
    const workspaces = [worker, path.join(root, "worker 2")];
    await fs.mkdir(workspaces[1]!);
    for (const workspace of workspaces) {
      const stage = await fs.mkdtemp(path.join(workspace, ".zenshi-seed-"));
      const tree = path.join(stage, "node_modules");
      const dest = path.join(workspace, "node_modules");
      expect(await seedWindowsDirectory(source, tree, mode, dest)).toBe(true);
      await fs.rename(tree, dest);
      const usage = await windowsWorkspaceUsage(dest);
      expect(usage?.bytes).toBe(payload.byteLength);
      if (mode === "compact") expect(usage!.allocatedBytes).toBeLessThan(payload.byteLength);
      expect(await fs.realpath(path.join(dest, "sample"))).toBe(await fs.realpath(path.join(dest, path.relative(source, pkg))));
    }
    const file = path.join("node_modules", "sample", "data.bin");
    await fs.writeFile(path.join(worker, file), "worker change");
    expect((await fs.readFile(path.join(workspaces[1]!, file))).equals(payload)).toBe(true);
    expect((await fs.readFile(path.join(pkg, "data.bin"))).equals(payload)).toBe(true);
    expect(await windowsWorkspaceUsage(source)).toEqual(initial);
  }, 30_000);

  it("creates include files exclusively and refuses a mismatched mode without copying", async () => {
    vi.stubEnv("ZENSHI_NATIVE_BIN", native);
    const { source, worker } = await fixture();
    const mode = await windowsWorkspaceMode(source, worker);
    if (!mode) return;
    const from = path.join(source, "data.bin");
    const dest = path.join(worker, "data.bin");
    const data = Buffer.alloc(1024 * 1024 + 39, 0x73);
    await fs.writeFile(from, data);
    expect(await seedWindowsFile(from, dest, mode === "compact" ? "reflink" : "compact")).toBe(false);
    expect(existsSync(dest)).toBe(false);
    expect(await seedWindowsFile(from, dest, mode)).toBe(true);
    expect((await fs.readFile(dest)).equals(data)).toBe(true);
    await fs.writeFile(dest, "hold");
    expect(await seedWindowsFile(from, dest, mode)).toBe(false);
    expect(await fs.readFile(dest, "utf8")).toBe("hold");
    expect((await fs.readFile(from)).equals(data)).toBe(true);
  });

  it("rejects junction ancestors, external links, Git metadata and overlapping or occupied destinations", async () => {
    vi.stubEnv("ZENSHI_NATIVE_BIN", native);
    const { root, source, worker } = await fixture();
    const outside = path.join(root, "outside");
    const redirect = path.join(worker, "redirect");
    await fs.mkdir(outside);
    await fs.mkdir(path.join(outside, "nested"));
    await fs.writeFile(path.join(outside, "nested", "keep"), "keep");
    await fs.symlink(outside, redirect, "junction");
    expect(await windowsWorkspaceUsage(worker)).toEqual({ bytes: 0, allocatedBytes: 0 });
    expect(await windowsWorkspaceUsage(redirect)).toBeUndefined();
    expect(await windowsWorkspaceUsage(path.join(redirect, "nested"))).toBeUndefined();
    expect(await windowsWorkspaceMode(source, redirect)).toBeUndefined();
    const mode = await windowsWorkspaceMode(source, worker);
    if (!mode) return;
    await fs.writeFile(path.join(source, "data"), "test");
    expect(await seedWindowsDirectory(source, path.join(source, "nested"), mode)).toBe(false);
    expect(await seedWindowsDirectory(source, worker, mode)).toBe(false);
    expect(await seedWindowsDirectory(source, path.join(redirect, "nested", "copy"), mode)).toBe(false);
    expect(await seedWindowsFile(path.join(source, "data"), path.join(redirect, "file"), mode)).toBe(false);
    expect(await seedWindowsFile(path.join(redirect, "nested", "keep"), path.join(worker, "copy"), mode)).toBe(false);
    await fs.mkdir(path.join(source, ".GiT"));
    expect(await seedWindowsDirectory(source, path.join(worker, "git"), mode)).toBe(false);
    await fs.rmdir(path.join(source, ".GiT"));
    await fs.symlink(outside, path.join(source, "link"), "junction");
    expect(await seedWindowsDirectory(source, path.join(worker, "external"), mode)).toBe(false);
    expect(await windowsWorkspaceUsage(source)).toMatchObject({ bytes: 4 });
    expect(await fs.readdir(outside)).toEqual(["nested"]);
    expect(await fs.readdir(path.join(outside, "nested"))).toEqual(["keep"]);
  });
});
