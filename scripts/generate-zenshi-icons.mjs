#!/usr/bin/env node
/**
 * Zenshi 3-Variant Official App Icon Synchronizer & Verifier.
 *
 * Verifies all 3 official Zenshi logo variants under `packages/desktop/build/icons/`
 * and `packages/desktop/build/masters/`:
 *  1. `portrait-light`   (Default: White-background Zenshi portrait)
 *  2. `starflower-dark`  (Obsidian-background 9-petal starflower emblem)
 *  3. `starflower-light` (White-background 9-petal ink starflower emblem)
 *
 * Synchronizes the selected default variant (`--default <id>`, defaulting to
 * `portrait-light`) into `packages/desktop/build/icon-256.png`, `icon.ico`,
 * `tray.png`, and `icon.svg`.
 *
 * Copyright 2026 koko <kokozenshii0308@gmail.com> — Apache-2.0
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILD_DIR = path.join(ROOT_DIR, "packages", "desktop", "build");
const ICONS_DIR = path.join(BUILD_DIR, "icons");
const MASTERS_DIR = path.join(BUILD_DIR, "masters");

export const ZENSHI_ICON_VARIANTS = Object.freeze([
  { id: "portrait-light", isLight: true, bg: "#FFFFFF", border: "#D4D7DE" },
  { id: "starflower-dark", isLight: false, bg: "#0B0C0E", border: "#2E323C" },
  { id: "starflower-light", isLight: true, bg: "#FFFFFF", border: "#D4D7DE" },
]);

export function syncDefaultZenshiIcons(defaultId = "portrait-light", buildDir = BUILD_DIR) {
  const variant =
    ZENSHI_ICON_VARIANTS.find((v) => v.id === defaultId) ?? ZENSHI_ICON_VARIANTS[0];
  const iconsDir = path.join(buildDir, "icons");
  const mastersDir = path.join(buildDir, "masters");

  for (const item of ZENSHI_ICON_VARIANTS) {
    for (const reqFile of [
      path.join(mastersDir, `${item.id}.png`),
      path.join(iconsDir, `${item.id}.png`),
      path.join(iconsDir, `${item.id}.ico`),
      path.join(iconsDir, `${item.id}-tray.png`),
    ]) {
      if (!fs.existsSync(reqFile)) {
        throw new Error(`Missing required Zenshi logo asset: ${reqFile}`);
      }
    }
  }

  fs.copyFileSync(
    path.join(iconsDir, `${variant.id}.png`),
    path.join(buildDir, "icon-256.png"),
  );
  fs.copyFileSync(path.join(iconsDir, `${variant.id}.ico`), path.join(buildDir, "icon.ico"));
  fs.copyFileSync(
    path.join(iconsDir, `${variant.id}-tray.png`),
    path.join(buildDir, "tray.png"),
  );

  const masterB64 = fs
    .readFileSync(path.join(mastersDir, `${variant.id}.png`))
    .toString("base64");
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 24 24" role="img" aria-label="Zenshi">',
    "  <defs>",
    '    <clipPath id="zenshi-squircle">',
    '      <rect x="1" y="1" width="22" height="22" rx="5" />',
    "    </clipPath>",
    "  </defs>",
    `  <rect x="1" y="1" width="22" height="22" rx="5" fill="${variant.bg}" />`,
    `  <image href="data:image/png;base64,${masterB64}" x="1" y="1" width="22" height="22" clip-path="url(#zenshi-squircle)" preserveAspectRatio="xMidYMid slice" />`,
    `  <rect x="1" y="1" width="22" height="22" rx="5" fill="none" stroke="${variant.border}" stroke-width="0.6" />`,
    "</svg>",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(buildDir, "icon.svg"), svg, "utf8");

  return {
    defaultId: variant.id,
    variantsVerified: ZENSHI_ICON_VARIANTS.length,
  };
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const defIdx = process.argv.indexOf("--default");
  const targetDefault =
    defIdx !== -1 && process.argv[defIdx + 1] ? process.argv[defIdx + 1] : "portrait-light";
  const res = syncDefaultZenshiIcons(targetDefault);
  console.log(
    `[generate-zenshi-icons] Verified ${res.variantsVerified} variants; synced default="${res.defaultId}"`,
  );
}
