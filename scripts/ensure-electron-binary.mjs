#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verify that the local Electron runtime binary is present under
 * `node_modules/electron/dist/`, running `node_modules/electron/install.js`
 * automatically when `--install` is passed.
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, "..");
const ELECTRON_PKG_CANDIDATES = [
  path.join(ROOT_DIR, "packages", "desktop", "node_modules", "electron"),
  path.join(ROOT_DIR, "node_modules", "electron"),
];
const ELECTRON_PKG_DIR =
  ELECTRON_PKG_CANDIDATES.find((dir) => fs.existsSync(path.join(dir, "package.json"))) ??
  ELECTRON_PKG_CANDIDATES[0];
const PATH_TXT = path.join(ELECTRON_PKG_DIR, "path.txt");

function resolveElectronBinaryPath() {
  if (!fs.existsSync(PATH_TXT)) return null;
  const rel = fs.readFileSync(PATH_TXT, "utf8").trim();
  if (!rel) return null;
  const full = path.join(ELECTRON_PKG_DIR, "dist", rel);
  return fs.existsSync(full) ? full : null;
}

const existing = resolveElectronBinaryPath();
if (existing) {
  console.log(`[electron-check] OK: ${existing}`);
  process.exit(0);
}

const shouldInstall = process.argv.includes("--install");
const installScript = path.join(ELECTRON_PKG_DIR, "install.js");

if (!shouldInstall) {
  console.warn(
    `[electron-check] Electron binary not downloaded yet in ${path.join(ELECTRON_PKG_DIR, "dist")}.\n` +
      `Run: node scripts/ensure-electron-binary.mjs --install`,
  );
  process.exit(0);
}

if (!fs.existsSync(installScript)) {
  console.error(`[electron-check] Missing ${installScript}. Run package install first.`);
  process.exit(1);
}

console.log("[electron-check] Downloading platform Electron runtime binary...");
const res = spawnSync(process.execPath, [installScript], {
  cwd: ELECTRON_PKG_DIR,
  stdio: "inherit",
});
if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const installed = resolveElectronBinaryPath();
if (!installed) {
  console.error("[electron-check] Electron install completed without producing binary.");
  process.exit(1);
}
console.log(`[electron-check] Installed: ${installed}`);
