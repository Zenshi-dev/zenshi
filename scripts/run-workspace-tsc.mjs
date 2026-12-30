#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TSC_BIN = path.join(ROOT_DIR, "node_modules", "typescript", "bin", "tsc");

const ORDERED_WORKSPACE_PACKAGES = [
  "packages/ai",
  "packages/session",
  "packages/plugin-sdk",
  "packages/core",
  "packages/plugin-host",
  "packages/skills",
  "packages/cli",
  "packages/desktop",
];

function parseArgs(argv) {
  let mode = "typecheck";
  let pkg = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--mode" && argv[i + 1]) {
      mode = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--pkg" && argv[i + 1]) {
      pkg = argv[i + 1];
      i += 1;
    }
  }
  return { mode, pkg };
}

function hasTsSourceFiles(dir) {
  if (!fs.existsSync(dir)) return false;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (hasTsSourceFiles(full)) return true;
    } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))) {
      return true;
    }
  }
  return false;
}

function discoverBundlePackages() {
  const bundlesDir = path.join(ROOT_DIR, "bundles");
  if (!fs.existsSync(bundlesDir)) return [];
  return fs
    .readdirSync(bundlesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(bundlesDir, d.name, "tsconfig.json")))
    .map((d) => `bundles/${d.name}`);
}

function runTsc(args, cwd) {
  const result = spawnSync(process.execPath, [TSC_BIN, ...args], {
    cwd,
    stdio: "inherit",
  });
  return result.status ?? 1;
}

function main() {
  if (!fs.existsSync(TSC_BIN)) {
    console.error("[workspace-tsc] TypeScript compiler not found. Run pnpm install first.");
    process.exit(1);
  }

  const { mode, pkg } = parseArgs(process.argv.slice(2));
  if (mode !== "build" && mode !== "typecheck") {
    console.error(`[workspace-tsc] Invalid --mode "${mode}". Use "build" or "typecheck".`);
    process.exit(1);
  }

  const candidates = pkg
    ? [pkg]
    : [...ORDERED_WORKSPACE_PACKAGES, ...discoverBundlePackages()];

  let checked = 0;
  let skipped = 0;

  for (const relPkg of candidates) {
    const pkgDir = path.resolve(ROOT_DIR, relPkg);
    const tsconfigPath = path.join(pkgDir, "tsconfig.json");
    const srcDir = path.join(pkgDir, "src");

    if (!fs.existsSync(tsconfigPath)) continue;
    if (!hasTsSourceFiles(srcDir)) {
      skipped += 1;
      console.log(`[workspace-tsc] skipped ${relPkg} (no src/*.ts files yet)`);
      continue;
    }

    const tscArgs = mode === "build" ? ["-b", "tsconfig.json"] : ["-b", "tsconfig.json"];
    console.log(`[workspace-tsc] ${mode} ${relPkg}`);
    const status = runTsc(tscArgs, pkgDir);
    if (status !== 0) {
      process.exit(status);
    }
    if (mode === "typecheck") {
      // Also run --noEmit check to guarantee diagnostics are re-verified even if tsbuildinfo is warm.
      const checkStatus = runTsc(["-p", "tsconfig.json", "--noEmit"], pkgDir);
      if (checkStatus !== 0) {
        process.exit(checkStatus);
      }
    }
    checked += 1;
  }

  console.log(`[workspace-tsc] PASS (${mode}): ${checked} package(s) checked, ${skipped} skipped.`);
}

main();
