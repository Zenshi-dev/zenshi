#!/usr/bin/env node
/**
 * Apache-2.0 Dependency License Auditor & THIRD-PARTY-NOTICES.md Generator.
 *
 * Walks installed third-party packages under `node_modules` (supporting pnpm's
 * `.pnpm` store layout as well as hoisted/nested `node_modules`), deduplicates
 * by `name@version`, evaluates SPDX license expressions for Apache-2.0
 * compatibility, blocks strong copyleft / non-permissive licenses (exit 1),
 * and optionally writes `THIRD-PARTY-NOTICES.md` (`--write-notices`).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Standard permissive licenses compatible with Apache-2.0 distribution. */
const ALLOWED_PERMISSIVE = new Set([
  "MIT",
  "MIT-0",
  "APACHE-2.0",
  "APACHE 2.0",
  "APACHE-2",
  "BSD-2-CLAUSE",
  "BSD-3-CLAUSE",
  "BSD-3-CLAUSE-CLEAR",
  "BSD-2-CLAUSE-FREEBSD",
  "BSD-2-CLAUSE-NETBSD",
  "BSD",
  "ISC",
  "0BSD",
  "CC0-1.0",
  "CC-BY-4.0",
  "CC-BY-3.0",
  "BLUEOAK-1.0.0",
  "PYTHON-2.0",
  "PSF-2.0",
  "UNLICENSE",
  "WTFPL",
  "ZLIB",
  "ARTISTIC-2.0",
  "POSTGRESQL",
  "HPND",
  "JSON",
  "PUBLIC DOMAIN",
  "PUBLIC-DOMAIN",
]);

/** Weak file-level copyleft and font licenses allowed with explicit notice annotation. */
const ALLOWED_WEAK_COPYLEFT = new Set([
  "MPL-2.0",
  "MPL-2.0-NO-COPYLEFT-EXCEPTION",
  "OFL-1.1",
]);

/** Strong copyleft, source-available, or non-commercial licenses blocked for Apache-2.0. */
const BLOCKED_PREFIXES = [
  "GPL",
  "AGPL",
  "SSPL",
  "BUSL",
  "EUPL",
  "CPL",
  "CC-BY-NC",
  "CC-BY-SA",
  "UNLICENSED",
  "PROPRIETARY",
  "COMMERCIAL",
];

const LICENSE_FILE_CANDIDATES = [
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
  "LICENSE.MIT",
  "LICENSE-MIT",
  "LICENSE-APACHE",
  "LICENCE",
  "LICENCE.md",
  "LICENCE.txt",
  "COPYING",
  "COPYING.txt",
];

function parseCliArgs(argv) {
  let writeNotices = false;
  let jsonOutput = false;
  let rootDir = DEFAULT_ROOT_DIR;
  let noticesPath = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--write-notices") {
      writeNotices = true;
    } else if (arg === "--json") {
      jsonOutput = true;
    } else if (arg === "--root" && argv[i + 1]) {
      rootDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--notices-path" && argv[i + 1]) {
      noticesPath = path.resolve(argv[i + 1]);
      i += 1;
    }
  }

  return {
    writeNotices,
    jsonOutput,
    rootDir,
    noticesPath: noticesPath ?? path.join(rootDir, "THIRD-PARTY-NOTICES.md"),
  };
}

/**
 * Normalize a single SPDX license identifier token.
 */
function normalizeLicenseId(raw) {
  const cleaned = raw
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/\s+/g, " ");
  const upper = cleaned.toUpperCase();

  if (upper === "MIT/X11" || upper === "MIT LICENSE" || upper === "THE MIT LICENSE") return "MIT";
  if (upper === "APACHE 2" || upper === "APACHE 2.0" || upper === "APACHE LICENSE 2.0" || upper === "APACHE-2") {
    return "Apache-2.0";
  }
  if (upper === "BSD 2-CLAUSE" || upper === "BSD-2") return "BSD-2-Clause";
  if (upper === "BSD 3-CLAUSE" || upper === "BSD-3") return "BSD-3-Clause";
  if (upper === "ISC LICENSE") return "ISC";
  return cleaned;
}

/**
 * Inspect LICENSE* text when `package.json` omits `license` or uses `SEE LICENSE IN ...`.
 */
function inferLicenseFromText(text) {
  const sample = text.slice(0, 6000);
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(sample)) return "AGPL-3.0";
  if (/GNU GENERAL PUBLIC LICENSE/i.test(sample)) {
    if (/Version 3/i.test(sample)) return "GPL-3.0";
    if (/Version 2/i.test(sample)) return "GPL-2.0";
    return "GPL";
  }
  if (/Server Side Public License/i.test(sample)) return "SSPL-1.0";
  if (/Business Source License/i.test(sample)) return "BUSL-1.1";
  if (/European Union Public Licen[cs]e/i.test(sample)) return "EUPL-1.2";
  if (/Common Public License/i.test(sample)) return "CPL-1.0";
  if (/Apache License[\s\S]{0,80}Version 2\.0/i.test(sample)) return "Apache-2.0";
  if (/Mozilla Public License[\s\S]{0,40}2\.0/i.test(sample)) return "MPL-2.0";
  if (/Permission is hereby granted, free of charge/i.test(sample)) return "MIT";
  if (/Permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee/i.test(sample)) {
    return "ISC";
  }
  if (/Redistribution and use in source and binary forms/i.test(sample)) {
    if (/Neither the name of/i.test(sample)) return "BSD-3-Clause";
    return "BSD-2-Clause";
  }
  if (/Blue Oak Model License/i.test(sample)) return "BlueOak-1.0.0";
  if (/This is free and unencumbered software released into the public domain/i.test(sample)) {
    return "Unlicense";
  }
  if (/Creative Commons Zero|CC0 1\.0/i.test(sample)) return "CC0-1.0";
  if (/DO WHAT THE FUCK YOU WANT TO PUBLIC LICENSE/i.test(sample)) return "WTFPL";
  if (/zlib\/libpng/i.test(sample) || /This software is provided 'as-is', without any express or implied warranty/i.test(sample)) {
    return "Zlib";
  }
  return null;
}

function readFallbackLicense(pkgDir, preferredFile) {
  const candidates = preferredFile
    ? [preferredFile, ...LICENSE_FILE_CANDIDATES]
    : LICENSE_FILE_CANDIDATES;

  for (const name of candidates) {
    const filePath = path.join(pkgDir, name);
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const text = fs.readFileSync(filePath, "utf8");
        const detected = inferLicenseFromText(text);
        if (detected) {
          return { license: detected, source: `file:${name}` };
        }
      }
    } catch {
      // Ignore unreadable candidate and continue fallback scan.
    }
  }
  return null;
}

function extractRawLicense(pkg, pkgDir) {
  let raw = "";
  let source = "package.json";

  if (typeof pkg.license === "string" && pkg.license.trim().length > 0) {
    raw = pkg.license.trim();
  } else if (pkg.license && typeof pkg.license === "object" && typeof pkg.license.type === "string") {
    raw = pkg.license.type.trim();
  } else if (Array.isArray(pkg.licenses) && pkg.licenses.length > 0) {
    const types = pkg.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry?.type))
      .filter((v) => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    if (types.length > 0) {
      raw = types.length === 1 ? types[0] : `(${types.join(" OR ")})`;
    }
  }

  const seeMatch = /^SEE LICEN[CS]E IN\s+(.+)$/i.exec(raw);
  if (seeMatch) {
    const referencedFile = seeMatch[1].trim();
    const inferred = readFallbackLicense(pkgDir, referencedFile);
    if (inferred) {
      return inferred;
    }
  }

  if (!raw) {
    const inferred = readFallbackLicense(pkgDir, null);
    if (inferred) {
      return inferred;
    }
    return { license: "UNKNOWN", source: "missing" };
  }

  return { license: raw, source };
}

/**
 * Evaluate a single leaf license identifier.
 * @returns {{ status: "allow" | "allow-note" | "block" | "unknown", id: string, note?: string }}
 */
function classifyAtomicLicense(rawToken) {
  // Strip SPDX `WITH <exception>` suffix for base evaluation, noting the base id.
  const withoutWith = rawToken.replace(/\s+WITH\s+[A-Za-z0-9.-]+$/i, "").trim();
  const normalized = normalizeLicenseId(withoutWith);
  const upper = normalized.toUpperCase();

  if (ALLOWED_PERMISSIVE.has(upper)) {
    return { status: "allow", id: normalized };
  }
  if (ALLOWED_WEAK_COPYLEFT.has(upper)) {
    return {
      status: "allow-note",
      id: normalized,
      note: "Weak file-level copyleft (MPL-2.0): unmodified dependency use is Apache-2.0 compatible; modifications to MPL files require source disclosure.",
    };
  }
  for (const blockedPrefix of BLOCKED_PREFIXES) {
    if (upper === blockedPrefix || upper.startsWith(`${blockedPrefix}-`) || upper.startsWith(`${blockedPrefix} `) || upper.startsWith(`${blockedPrefix}.`)) {
      return {
        status: "block",
        id: normalized,
        note: `Incompatible strong copyleft / non-permissive license (${normalized})`,
      };
    }
  }
  if (upper.includes("GPL") || upper.includes("AGPL") || upper.includes("SSPL") || upper.includes("BUSL") || upper.includes("CC-BY-NC")) {
    return {
      status: "block",
      id: normalized,
      note: `Incompatible strong copyleft / non-permissive license (${normalized})`,
    };
  }
  return {
    status: "unknown",
    id: normalized,
    note: `Unrecognized license identifier "${normalized}" requires manual Apache-2.0 review.`,
  };
}

/**
 * Tokenize and recursively evaluate an SPDX expression supporting `(`, `)`, `OR`, `AND`.
 */
function tokenizeSpdx(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push(ch);
      i += 1;
      continue;
    }
    let word = "";
    while (i < expr.length && !/\s/.test(expr[i]) && expr[i] !== "(" && expr[i] !== ")") {
      word += expr[i];
      i += 1;
    }
    tokens.push(word);
  }
  return tokens;
}

function evaluateSpdxExpression(expr) {
  const trimmed = expr.trim();
  if (!trimmed || trimmed.toUpperCase() === "UNKNOWN") {
    return {
      status: "block",
      notes: ["Missing or unrecognized license declaration on third-party dependency."],
    };
  }

  // Handle legacy slash-separated dual licenses like "MIT/Apache-2.0" (excluding "MIT/X11").
  const preprocessed =
    !/^MIT\/X11$/i.test(trimmed) && /^[A-Za-z0-9.-]+\/[A-Za-z0-9.-]+$/.test(trimmed)
      ? trimmed.split("/").join(" OR ")
      : trimmed;

  const tokens = tokenizeSpdx(preprocessed);
  let pos = 0;

  function parseOr() {
    let left = parseAnd();
    while (pos < tokens.length && tokens[pos].toUpperCase() === "OR") {
      pos += 1;
      const right = parseAnd();
      // In an OR expression, if at least one branch is permissive/allowed, the expression is allowed.
      if (left.status === "allow" || right.status === "allow") {
        left = { status: "allow", notes: [] };
      } else if (left.status === "allow-note" || right.status === "allow-note") {
        const chosen = left.status === "allow-note" ? left : right;
        left = { status: "allow-note", notes: chosen.notes };
      } else {
        left = { status: "block", notes: [...left.notes, ...right.notes] };
      }
    }
    return left;
  }

  function parseAnd() {
    let left = parsePrimary();
    while (pos < tokens.length && tokens[pos].toUpperCase() === "AND") {
      pos += 1;
      const right = parsePrimary();
      if (left.status === "block" || right.status === "block") {
        left = { status: "block", notes: [...left.notes, ...right.notes] };
      } else if (left.status === "unknown" || right.status === "unknown") {
        left = { status: "block", notes: [...left.notes, ...right.notes] };
      } else if (left.status === "allow-note" || right.status === "allow-note") {
        left = { status: "allow-note", notes: [...left.notes, ...right.notes] };
      } else {
        left = { status: "allow", notes: [] };
      }
    }
    return left;
  }

  function parsePrimary() {
    if (pos >= tokens.length) {
      return { status: "block", notes: ["Malformed SPDX expression"] };
    }
    if (tokens[pos] === "(") {
      pos += 1;
      const inner = parseOr();
      if (pos < tokens.length && tokens[pos] === ")") {
        pos += 1;
      }
      return inner;
    }

    // Accumulate contiguous words until OR, AND, or `)`.
    const parts = [];
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok === ")" || tok === "(") break;
      const upper = tok.toUpperCase();
      if ((upper === "OR" || upper === "AND") && parts.length > 0) break;
      parts.push(tok);
      pos += 1;
    }

    const atomic = classifyAtomicLicense(parts.join(" "));
    if (atomic.status === "allow") return { status: "allow", notes: [] };
    if (atomic.status === "allow-note") {
      return { status: "allow-note", notes: atomic.note ? [atomic.note] : [] };
    }
    return {
      status: "block",
      notes: [atomic.note ?? `Blocked or unrecognized license: ${atomic.id}`],
    };
  }

  return parseOr();
}

function isWorkspaceOwnedPackage(pkg, pkgDir, rootDir) {
  if (typeof pkg.name === "string" && pkg.name.startsWith("@zenshi/")) {
    return true;
  }
  const rel = path.relative(rootDir, pkgDir).replace(/\\/g, "/");
  if (rel.startsWith("packages/") || rel.startsWith("bundles/")) {
    return true;
  }
  return false;
}

/**
 * Scan a `node_modules` directory (handling scoped `@scope/pkg` subdirectories)
 * and record non-symlink concrete package directories.
 */
function scanNodeModulesContainer(nmDir, rootDir, registryMap) {
  if (!fs.existsSync(nmDir)) return;
  let entries;
  try {
    entries = fs.readdirSync(nmDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(nmDir, entry.name);

    if (entry.name.startsWith("@")) {
      let subEntries;
      try {
        subEntries = fs.readdirSync(fullPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sub of subEntries) {
        inspectPackageDir(path.join(fullPath, sub.name), rootDir, registryMap);
      }
    } else {
      inspectPackageDir(fullPath, rootDir, registryMap);
    }
  }
}

function inspectPackageDir(pkgDir, rootDir, registryMap) {
  let lstat;
  try {
    lstat = fs.lstatSync(pkgDir);
  } catch {
    return;
  }
  // Skip symlinks (pnpm virtual links / workspace links) to avoid double counting.
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    return;
  }

  const pkgJsonPath = path.join(pkgDir, "package.json");
  if (!fs.existsSync(pkgJsonPath)) return;

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  } catch {
    return;
  }

  if (typeof pkg.name !== "string" || typeof pkg.version !== "string") return;
  if (isWorkspaceOwnedPackage(pkg, pkgDir, rootDir)) return;

  const key = `${pkg.name}@${pkg.version}`;
  if (!registryMap.has(key)) {
    const { license, source } = extractRawLicense(pkg, pkgDir);
    const evaluation = evaluateSpdxExpression(license);
    registryMap.set(key, {
      name: pkg.name,
      version: pkg.version,
      license,
      source,
      status: evaluation.status,
      notes: evaluation.notes,
      repository:
        typeof pkg.repository === "string"
          ? pkg.repository
          : typeof pkg.repository?.url === "string"
            ? pkg.repository.url
            : undefined,
    });
  }

  // Also walk nested `node_modules` inside non-pnpm hoisted packages.
  const nestedNm = path.join(pkgDir, "node_modules");
  if (fs.existsSync(nestedNm)) {
    scanNodeModulesContainer(nestedNm, rootDir, registryMap);
  }
}

function collectInstalledPackages(rootDir) {
  const registryMap = new Map();
  const rootNm = path.join(rootDir, "node_modules");

  if (!fs.existsSync(rootNm)) {
    return [];
  }

  // 1. Walk pnpm virtual store (`node_modules/.pnpm/*/node_modules/*`).
  const pnpmStoreDir = path.join(rootNm, ".pnpm");
  if (fs.existsSync(pnpmStoreDir)) {
    let storeEntries = [];
    try {
      storeEntries = fs.readdirSync(pnpmStoreDir, { withFileTypes: true });
    } catch {
      storeEntries = [];
    }
    for (const storeEntry of storeEntries) {
      if (!storeEntry.isDirectory()) continue;
      const storeNm = path.join(pnpmStoreDir, storeEntry.name, "node_modules");
      scanNodeModulesContainer(storeNm, rootDir, registryMap);
    }
  }

  // 2. Also scan top-level `node_modules` for non-symlink packages (hoisted/npm fallback).
  scanNodeModulesContainer(rootNm, rootDir, registryMap);

  return Array.from(registryMap.values()).sort((a, b) => {
    const nameCmp = a.name.localeCompare(b.name);
    return nameCmp !== 0 ? nameCmp : a.version.localeCompare(b.version);
  });
}

function renderThirdPartyNoticesMarkdown(packages) {
  const byLicense = new Map();
  for (const pkg of packages) {
    const groupKey = pkg.license;
    if (!byLicense.has(groupKey)) {
      byLicense.set(groupKey, []);
    }
    byLicense.get(groupKey).push(pkg);
  }

  const sortedLicenseGroups = Array.from(byLicense.entries()).sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    return a[0].localeCompare(b[0]);
  });

  const weakCopyleftPkgs = packages.filter((p) => p.status === "allow-note");

  const lines = [
    "# Third-Party Notices",
    "",
    "Zenshi is licensed under the [Apache License, Version 2.0](./LICENSE).",
    "Copyright 2026 koko <kokozenshii0308@gmail.com>.",
    "",
    "This file lists installed third-party packages discovered in the workspace dependency tree and verified for Apache-2.0 compatibility via `node scripts/check-licenses.mjs --write-notices`.",
    "",
    "## License Summary",
    "",
    "| License | Package Count | Policy |",
    "| --- | ---: | --- |",
  ];

  for (const [licenseName, items] of sortedLicenseGroups) {
    const policy = items.some((i) => i.status === "allow-note")
      ? "Allowed (Weak File-Level Copyleft Notice)"
      : "Allowed (Permissive)";
    lines.push(`| \`${licenseName}\` | ${items.length} | ${policy} |`);
  }

  lines.push("");
  lines.push(`**Total unique third-party packages audited:** ${packages.length}`);

  if (weakCopyleftPkgs.length > 0) {
    lines.push("");
    lines.push("## Weak File-Level Copyleft Notes");
    lines.push("");
    lines.push(
      "The following dependencies are licensed under `MPL-2.0` (weak file-level copyleft). Using them unmodified as external dependencies is compatible with Apache-2.0; if any MPL-2.0 source file itself is modified, the modified file's source must be made available under MPL-2.0:",
    );
    lines.push("");
    for (const pkg of weakCopyleftPkgs) {
      lines.push(`- \`${pkg.name}@${pkg.version}\` (\`${pkg.license}\`)`);
    }
  }

  lines.push("");
  lines.push("## Packages by License");

  for (const [licenseName, items] of sortedLicenseGroups) {
    lines.push("");
    lines.push(`### ${licenseName} (${items.length})`);
    lines.push("");
    lines.push("| Package | Version | Source |");
    lines.push("| --- | --- | --- |");
    for (const pkg of items) {
      lines.push(`| \`${pkg.name}\` | \`${pkg.version}\` | ${pkg.source} |`);
    }
  }

  lines.push("");
  lines.push("## Native Rust Engine Dependencies (`crates/zenshi-native/Cargo.toml`)");
  lines.push("");
  lines.push("All native Rust crate dependencies used by `zenshi-native` are permissive and Apache-2.0 compatible:");
  lines.push("");
  lines.push("| Crate | Version Requirement | License |");
  lines.push("| --- | --- | --- |");
  lines.push("| `globset` | `0.4` | `Unlicense OR MIT` |");
  lines.push("| `grep-matcher` | `0.1` | `Unlicense OR MIT` |");
  lines.push("| `grep-regex` | `0.1` | `Unlicense OR MIT` |");
  lines.push("| `grep-searcher` | `0.1` | `Unlicense OR MIT` |");
  lines.push("| `ignore` | `0.4` | `Unlicense OR MIT` |");
  lines.push("| `regex` | `1` | `MIT OR Apache-2.0` |");
  lines.push("| `serde` | `1` | `MIT OR Apache-2.0` |");
  lines.push("| `serde_json` | `1` | `MIT OR Apache-2.0` |");
  lines.push("| `sha2` | `0.10` | `MIT OR Apache-2.0` |");
  lines.push("| `windows-sys` (Windows target) | `0.59` | `MIT OR Apache-2.0` |");
  lines.push("");
  lines.push("## Bundled Original Assets");
  lines.push("");
  lines.push(
    "All bundled desktop icon sets and master artwork under `packages/desktop/build/` (`portrait-light`, `starflower-dark`, `starflower-light`) are original Zenshi project assets licensed under Apache-2.0.",
  );
  lines.push("");
  return lines.join("\n");
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const packages = collectInstalledPackages(args.rootDir);

  if (packages.length === 0) {
    console.error(
      `[check-licenses] FAILED: No installed packages found under ${path.join(args.rootDir, "node_modules")}. Run "pnpm install" first.`,
    );
    process.exit(1);
  }

  const blocked = packages.filter((p) => p.status === "block");
  const noted = packages.filter((p) => p.status === "allow-note");
  const permissiveCount = packages.length - blocked.length - noted.length;

  const licenseBreakdown = {};
  for (const pkg of packages) {
    licenseBreakdown[pkg.license] = (licenseBreakdown[pkg.license] ?? 0) + 1;
  }

  if (args.writeNotices && blocked.length === 0) {
    const markdown = renderThirdPartyNoticesMarkdown(packages);
    fs.writeFileSync(args.noticesPath, markdown, "utf8");
  }

  if (args.jsonOutput) {
    console.log(
      JSON.stringify(
        {
          passed: blocked.length === 0,
          totalPackages: packages.length,
          permissiveCount,
          weakCopyleftCount: noted.length,
          blockedCount: blocked.length,
          licenseBreakdown,
          notes: noted.map((p) => ({
            package: `${p.name}@${p.version}`,
            license: p.license,
            notes: p.notes,
          })),
          blocked: blocked.map((p) => ({
            package: `${p.name}@${p.version}`,
            license: p.license,
            notes: p.notes,
          })),
          noticesWritten: args.writeNotices && blocked.length === 0 ? args.noticesPath : null,
        },
        null,
        2,
      ),
    );
    process.exit(blocked.length === 0 ? 0 : 1);
  }

  if (blocked.length > 0) {
    console.error(
      `[check-licenses] BLOCK: Found ${blocked.length} Apache-2.0 incompatible or unrecognized dependency license(s):`,
    );
    for (const pkg of blocked) {
      console.error(`  - ${pkg.name}@${pkg.version} [${pkg.license}] — ${pkg.notes.join("; ")}`);
    }
    process.exit(1);
  }

  console.log(
    `[check-licenses] PASS: Audited ${packages.length} unique third-party packages (${permissiveCount} permissive, ${noted.length} weak file-level copyleft with notice, 0 blocked).`,
  );
  if (noted.length > 0) {
    for (const pkg of noted) {
      console.log(`  [NOTE] ${pkg.name}@${pkg.version} (${pkg.license}): ${pkg.notes.join("; ")}`);
    }
  }
  if (args.writeNotices) {
    const relOut = path.relative(args.rootDir, args.noticesPath).replace(/\\/g, "/");
    console.log(`[check-licenses] Wrote ${relOut}`);
  }
}

main();
