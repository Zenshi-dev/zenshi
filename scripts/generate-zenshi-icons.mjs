#!/usr/bin/env node
/**
 * Zenshi 3-Variant Official App Icon Synchronizer & Apple macOS HIG Generator.
 *
 * Verifies all 3 official Zenshi logo variants under `packages/desktop/build/icons/`
 * and `packages/desktop/build/masters/`:
 *  1. `portrait-light`   (Default: White-background Zenshi portrait)
 *  2. `starflower-dark`  (Obsidian-background 9-petal starflower emblem)
 *  3. `starflower-light` (White-background 9-petal ink starflower emblem)
 *
 * Generates Apple macOS HIG-compliant padded squircle icons (824x824 continuous
 * superellipse centered in a 1024x1024 canvas with 100px transparent margin and
 * subtle drop shadow — 80.47% optical plate ratio):
 *  - `packages/desktop/build/icons/<id>-mac.png` (512x512 Retina Dock icon)
 *  - `packages/desktop/build/icon-mac.png`       (1024x1024 macOS bundle icon)
 *
 * Synchronizes the selected default variant (`--default <id>`, defaulting to
 * `portrait-light`) into `packages/desktop/build/icon-256.png`, `icon.ico`,
 * `icon-mac.png`, `tray.png`, and `icon.svg`.
 *
 * Copyright 2026 koko <kokozenshii0308@gmail.com> — Apache-2.0
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILD_DIR = path.join(ROOT_DIR, "packages", "desktop", "build");

// Apple macOS App Icon HIG geometry (824x824 continuous squircle on 1024x1024 canvas)
export const MAC_HIG_PLATE_RATIO = 824 / 1024;
const MAC_SQUIRCLE_EXPONENT = 4.9;

export const ZENSHI_ICON_VARIANTS = Object.freeze([
  { id: "portrait-light", isLight: true, bg: "#FFFFFF", border: "#D4D7DE" },
  { id: "starflower-dark", isLight: false, bg: "#0B0C0E", border: "#2E323C" },
  { id: "starflower-light", isLight: true, bg: "#FFFFFF", border: "#D4D7DE" },
]);

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgba(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Invalid PNG signature");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * stride;
    const rawRowStart = y * (stride + 1) + 1;
    for (let i = 0; i < stride; i += 1) {
      const x = raw[rawRowStart + i];
      const a = i >= bpp ? recon[rowStart + i - bpp] : 0;
      const b = y > 0 ? recon[rowStart - stride + i] : 0;
      const c = i >= bpp && y > 0 ? recon[rowStart - stride + i - bpp] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      recon[rowStart + i] = val;
    }
  }
  if (colorType === 6) {
    return { width, height, data: recon };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, data: rgba };
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    const srcStart = y * stride;
    raw.set(rgba.subarray(srcStart, srcStart + stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function sampleBilinear(src, fx, fy) {
  const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(fy)));
  const x1 = Math.min(src.width - 1, x0 + 1);
  const y1 = Math.min(src.height - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));

  const idx00 = (y0 * src.width + x0) * 4;
  const idx10 = (y0 * src.width + x1) * 4;
  const idx01 = (y1 * src.width + x0) * 4;
  const idx11 = (y1 * src.width + x1) * 4;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  return [
    src.data[idx00] * w00 + src.data[idx10] * w10 + src.data[idx01] * w01 + src.data[idx11] * w11,
    src.data[idx00 + 1] * w00 + src.data[idx10 + 1] * w10 + src.data[idx01 + 1] * w01 + src.data[idx11 + 1] * w11,
    src.data[idx00 + 2] * w00 + src.data[idx10 + 2] * w10 + src.data[idx01 + 2] * w01 + src.data[idx11 + 2] * w11,
    src.data[idx00 + 3] * w00 + src.data[idx10 + 3] * w10 + src.data[idx01 + 3] * w01 + src.data[idx11 + 3] * w11,
  ];
}

function squircleSdf(nx, ny, n) {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  return Math.pow(Math.pow(ax, n) + Math.pow(ay, n), 1 / n);
}

/**
 * Render an Apple macOS HIG-compliant padded squircle PNG from a square master image:
 * - Plate occupies exact 824/1024 (80.47%) centered on canvas (100px transparent margin @ 1024px)
 * - 4x4 supersampled continuous superellipse curve (n = 4.9)
 * - Subtle macOS Dock drop shadow inside the outer transparent margin
 * - Crisp 1px inner rim for legibility on both light and dark wallpapers
 */
export function renderMacHigSquirclePng(masterPngBuf, outSize, isLight) {
  const src = decodePngRgba(masterPngBuf);
  const out = new Uint8Array(outSize * outSize * 4);

  const halfPlate = (outSize * MAC_HIG_PLATE_RATIO) / 2;
  const cx = outSize / 2;
  const cy = outSize / 2;
  const shadowDy = outSize * (10 / 1024);
  const shadowBlur = outSize * (14 / 1024);
  const shadowMaxAlpha = 0.22;
  const rimWidthNorm = 1.25 / halfPlate;

  const ssOffsets = [-0.375, -0.125, 0.125, 0.375];

  for (let y = 0; y < outSize; y += 1) {
    for (let x = 0; x < outSize; x += 1) {
      let insideHits = 0;
      let rimHits = 0;
      for (let sy = 0; sy < 4; sy += 1) {
        const py = y + 0.5 + ssOffsets[sy];
        const ny = (py - cy) / halfPlate;
        for (let sx = 0; sx < 4; sx += 1) {
          const px = x + 0.5 + ssOffsets[sx];
          const nx = (px - cx) / halfPlate;
          const d = squircleSdf(nx, ny, MAC_SQUIRCLE_EXPONENT);
          if (d <= 1.0) {
            insideHits += 1;
            if (d >= 1.0 - rimWidthNorm) {
              rimHits += 1;
            }
          }
        }
      }

      const cov = insideHits / 16;

      // Subtle analytical drop shadow outside/beneath plate (strictly bounded inside 100px margin)
      const sNx = (x + 0.5 - cx) / halfPlate;
      const sNy = (y + 0.5 - (cy + shadowDy)) / halfPlate;
      const sDistPx = (squircleSdf(sNx, sNy, MAC_SQUIRCLE_EXPONENT) - 1.0) * halfPlate;
      let shA = 0;
      if (sDistPx <= shadowBlur * 2.2) {
        const t = Math.max(0, sDistPx) / shadowBlur;
        shA = shadowMaxAlpha * Math.exp(-t * t * 1.45);
        if (shA < 0.004) shA = 0;
      }

      const outIdx = (y * outSize + x) * 4;
      if (cov === 0 && shA === 0) {
        continue;
      }

      let r = 0;
      let g = 0;
      let b = 0;
      let fgA = 0;
      if (cov > 0) {
        const u = (x + 0.5 - (cx - halfPlate)) / (2 * halfPlate);
        const v = (y + 0.5 - (cy - halfPlate)) / (2 * halfPlate);
        const [sr, sg, sb] = sampleBilinear(src, u * (src.width - 1), v * (src.height - 1));
        r = sr;
        g = sg;
        b = sb;
        if (rimHits > 0) {
          const rimFactor = (rimHits / 16) * (isLight ? 0.08 : 0.14);
          const rimTarget = isLight ? 0 : 255;
          r = r * (1 - rimFactor) + rimTarget * rimFactor;
          g = g * (1 - rimFactor) + rimTarget * rimFactor;
          b = b * (1 - rimFactor) + rimTarget * rimFactor;
        }
        fgA = cov;
      }

      // Composite foreground over black drop shadow (Porter-Duff source-over)
      const finalA = fgA + shA * (1 - fgA);
      if (finalA > 0) {
        out[outIdx] = Math.round(Math.max(0, Math.min(255, (r * fgA) / finalA)));
        out[outIdx + 1] = Math.round(Math.max(0, Math.min(255, (g * fgA) / finalA)));
        out[outIdx + 2] = Math.round(Math.max(0, Math.min(255, (b * fgA) / finalA)));
        out[outIdx + 3] = Math.round(Math.max(0, Math.min(255, finalA * 255)));
      }
    }
  }

  return encodePngRgba(outSize, outSize, out);
}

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

    // Generate Apple macOS HIG 512x512 Dock variant (80.47% continuous squircle + 50px margin)
    const masterBuf = fs.readFileSync(path.join(mastersDir, `${item.id}.png`));
    const macDockPng = renderMacHigSquirclePng(masterBuf, 512, item.isLight);
    fs.writeFileSync(path.join(iconsDir, `${item.id}-mac.png`), macDockPng);
  }

  // Generate 1024x1024 macOS app bundle icon for the default variant (`build/icon-mac.png`)
  const defaultMasterBuf = fs.readFileSync(path.join(mastersDir, `${variant.id}.png`));
  fs.writeFileSync(
    path.join(buildDir, "icon-mac.png"),
    renderMacHigSquirclePng(defaultMasterBuf, 1024, variant.isLight),
  );

  fs.copyFileSync(
    path.join(iconsDir, `${variant.id}.png`),
    path.join(buildDir, "icon-256.png"),
  );
  fs.copyFileSync(path.join(iconsDir, `${variant.id}.ico`), path.join(buildDir, "icon.ico"));
  fs.copyFileSync(
    path.join(iconsDir, `${variant.id}-tray.png`),
    path.join(buildDir, "tray.png"),
  );

  const masterB64 = defaultMasterBuf.toString("base64");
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
    `[generate-zenshi-icons] Verified ${res.variantsVerified} variants + generated Apple HIG macOS icons; synced default="${res.defaultId}"`,
  );
}
