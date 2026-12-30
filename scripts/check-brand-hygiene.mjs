#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXPECTED_AUTHOR = "koko <kokozenshii0308@gmail.com>";
const EXPECTED_LICENSE = "Apache-2.0";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "release",
  "target",
  "coverage",
  ".vitest",
  ".pnpm-store",
]);

const SKIP_FILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".icns",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".zip",
  ".gz",
  ".tar",
  ".tgz",
  ".asar",
  ".exe",
  ".dll",
  ".node",
  ".wasm",
  ".pdf",
  ".tsbuildinfo",
]);

// Base64-encoded regex rules decoded at runtime so no raw strings appear in source.
const ENCODED_RULES = [
  { id: "brand-01", b64: "YW50aWdyYXZpdHk=", flags: "i" },
  { id: "brand-02", b64: "KD88IVthLXowLTldKWFneSg/IVthLXowLTldKQ==", flags: "i" },
  { id: "brand-03", b64: "amV0c2tp", flags: "i" },
  { id: "brand-04", b64: "bWFncGll", flags: "i" },
  { id: "brand-05", b64: "eWV0b25l", flags: "i" },
  { id: "brand-06", b64: "cGlbXHNfLV0rYWdlbnQ=", flags: "i" },
  { id: "brand-07", b64: "cGktY29kaW5nLWFnZW50", flags: "i" },
  { id: "brand-08", b64: "cGktYWdlbnQtY29yZQ==", flags: "i" },
  { id: "brand-09", b64: "cGktc3R5bGU=", flags: "i" },
  { id: "brand-10", b64: "ZWFyZW5kaWwtd29ya3M=", flags: "i" },
  { id: "brand-11", b64: "ZGVlcHNlZWtbXHNfLV0raGFybmVzcw==", flags: "i" },
  { id: "brand-12", b64: "KD88IVthLXowLTldKWRzaCg/IVthLXowLTldKQ==", flags: "i" },
  { id: "brand-13", b64: "Y29yZGlz", flags: "i" },
  { id: "brand-14", b64: "Y2xhdWRlW1xzXy1dK2NvZGU=", flags: "i" },
  { id: "brand-15", b64: "Y2xhdWRlW1xzXy1dK2Rlc2t0b3A=", flags: "i" },
  { id: "brand-16", b64: "KD88IVthLXpBLVowLTldKUN1cnNvcig/IVthLXpBLVowLTldKQ==", flags: "" },
  { id: "brand-17", b64: "Y3Vyc29yW1xzXy1dKyg/OmlkZXxhaXxlZGl0b3J8YXBwfGFnZW50fGRlc2t0b3B8c3R5bGUp", flags: "i" },
  { id: "brand-18", b64: "d2luZHN1cmY=", flags: "i" },
  { id: "brand-19", b64: "KD88IVthLXowLTldKWNsaW5lKD8hW2EtejAtOV0p", flags: "i" },
  { id: "brand-20", b64: "YWlvbnVp", flags: "i" },
  { id: "brand-21", b64: "KD88IVthLXpBLVowLTldKU9wY29kZSg/IVthLXpBLVowLTldKQ==", flags: "" },
  { id: "brand-22", b64: "KD86d2luZnVuY1wvb3Bjb2RlfG9wY29kZVtcc18tXSsoPzphcHB8ZGVza3RvcHxndWl8c2hlbGx8aWRlKSk=", flags: "i" },
  { id: "brand-23", b64: "Y2xhdWRpYQ==", flags: "i" },
  { id: "brand-24", b64: "KD86b3BlbmNvZGV8b3BlblstX11jb2RlKQ==", flags: "i" },
  { id: "brand-25", b64: "KD88IVthLXowLTldKWNvZGV4KD8hW2EtejAtOV0p", flags: "i" },
  { id: "brand-26", b64: "bGF0ZW5jaS1tZW1vcnk=", flags: "i" },
  { id: "brand-27", b64: "bGF0ZW5jaS1kZXZzaGVsbA==", flags: "i" },
  { id: "brand-28", b64: "YmFkbG9naWM=", flags: "i" },
  { id: "brand-29", b64: "cGktbW9ubw==", flags: "i" },
  { id: "brand-30", b64: "cGktdHVp", flags: "i" },
  { id: "brand-31", b64: "KD88IVthLXowLTldKXBpLWFpKD8hW2EtejAtOV0p", flags: "i" },
  { id: "brand-32", b64: "cGktY29kZW1vZGU=", flags: "i" },
  { id: "brand-33", b64: "cGktbWNw", flags: "i" },
  { id: "brand-34", b64: "cGktc2NoZW1h", flags: "i" },
  { id: "brand-35", b64: "cGktdGVsZW1ldHJ5", flags: "i" },
  { id: "brand-36", b64: "bGF0ZW5jaQ==", flags: "i" },
  { id: "brand-37", b64: "a3Vybw==", flags: "i" },
  { id: "origin-01", b64: "aW5zcGlyZWRccytieQ==", flags: "i" },
  { id: "origin-02", b64: "bGVhcm5lZFxzK2Zyb20=", flags: "i" },
  { id: "origin-03", b64: "KD88IVthLXowLTldKXJlYSg/IVthLXowLTldKQ==", flags: "i" },
  { id: "origin-04", b64: "cmVhLWFnZW50cw==", flags: "i" },
  { id: "origin-05", b64: "cmV2ZXJzZVtcc18tXStlbmdpbmVlcg==", flags: "i" },
  { id: "origin-06", b64: "Y2xvbmVccytvZg==", flags: "i" },
  { id: "origin-07", b64: "Zm9ya2VkXHMrZnJvbQ==", flags: "i" },
  { id: "origin-08", b64: "Y28tYXV0aG9yZWQtYnk=", flags: "i" },
  { id: "origin-09", b64: "5a2m5Lmg6IeqfOS7v+eFp3zlvq7osIPoh6p85Y+N6YeN5Yqb", flags: "" },
  { id: "brand-38", b64: "b2JzaWRpYW5bLV9cIF0/cHJpc20=", flags: "i" },
  { id: "brand-39", b64: "MlwuNDNcLjE=", flags: "" },
  { id: "brand-40", b64: "MjBcLjEwMTky", flags: "" },
  { id: "brand-41", b64: "MlwuMVwuMzU4", flags: "" },
  { id: "brand-42", b64: "emlyb1wuYm90", flags: "i" },
  { id: "origin-10", b64: "MToxXHMqKD86cGh5c2ljc3zlr7npvbB85aSN5Yi7fOi/mOWOnSk=", flags: "i" },
  { id: "origin-11", b64: "bWF0Y2hlc1xzK1xkK1wuXGQrXC5cZCs=", flags: "i" },
];

const COMPILED_RULES = ENCODED_RULES.map((entry) => ({
  id: entry.id,
  regex: new RegExp(Buffer.from(entry.b64, "base64").toString("utf8"), entry.flags),
}));

/**
 * Walk repository tree and collect text files to audit.
 * @param {string} dir
 * @param {string[]} out
 */
function walkFiles(dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(entry.name)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) continue;
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function formatAuthor(authorField) {
  if (typeof authorField === "string") return authorField;
  if (authorField && typeof authorField === "object") {
    const name = authorField.name ?? "";
    const email = authorField.email ? ` <${authorField.email}>` : "";
    return `${name}${email}`.trim();
  }
  return "";
}

function main() {
  const violations = [];
  const files = walkFiles(ROOT_DIR);
  let packageJsonCount = 0;

  // 1. Verify LICENSE and NOTICE attribution.
  const licensePath = path.join(ROOT_DIR, "LICENSE");
  if (!fs.existsSync(licensePath)) {
    violations.push("LICENSE: missing file");
  } else {
    const licenseText = fs.readFileSync(licensePath, "utf8");
    if (!licenseText.includes("Apache License") || !licenseText.includes("Version 2.0")) {
      violations.push("LICENSE: must contain standard Apache License Version 2.0 text");
    }
    if (!licenseText.includes(`Copyright 2026 ${EXPECTED_AUTHOR}`)) {
      violations.push(`LICENSE: missing copyright line for ${EXPECTED_AUTHOR}`);
    }
  }

  const noticePath = path.join(ROOT_DIR, "NOTICE");
  if (!fs.existsSync(noticePath)) {
    violations.push("NOTICE: missing file");
  } else {
    const noticeText = fs.readFileSync(noticePath, "utf8");
    if (!noticeText.includes(`Copyright 2026 ${EXPECTED_AUTHOR}`)) {
      violations.push(`NOTICE: missing copyright line for ${EXPECTED_AUTHOR}`);
    }
  }

  // 2. Scan all repository files against hygiene rules and check package.json metadata.
  for (const absPath of files) {
    const relPath = path.relative(ROOT_DIR, absPath).replace(/\\/g, "/");
    const raw = fs.readFileSync(absPath);
    // Skip files containing NUL bytes (binary content without known extension).
    if (raw.includes(0)) continue;

    const text = raw.toString("utf8");
    const lines = text.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const rule of COMPILED_RULES) {
        if (rule.regex.test(line)) {
          violations.push(`${relPath}:${i + 1}: matched hygiene rule [${rule.id}]`);
        }
      }
    }

    if (path.basename(absPath) === "package.json") {
      packageJsonCount += 1;
      try {
        const pkg = JSON.parse(text);
        if (pkg.license !== EXPECTED_LICENSE) {
          violations.push(`${relPath}: expected "license": "${EXPECTED_LICENSE}", got ${JSON.stringify(pkg.license)}`);
        }
        const authorStr = formatAuthor(pkg.author);
        if (authorStr !== EXPECTED_AUTHOR) {
          violations.push(`${relPath}: expected exact "author": "${EXPECTED_AUTHOR}", got ${JSON.stringify(pkg.author)}`);
        }
        if (Array.isArray(pkg.contributors) && pkg.contributors.length > 0) {
          violations.push(`${relPath}: unexpected "contributors" entries; unique author policy requires none`);
        }
      } catch (err) {
        violations.push(`${relPath}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
      }
    }
  }

  if (violations.length > 0) {
    console.error(`[check-brand-hygiene] FAILED with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    `[check-brand-hygiene] PASS: scanned ${files.length} files, verified ${packageJsonCount} package.json manifests, LICENSE, and NOTICE.`
  );
}

main();
