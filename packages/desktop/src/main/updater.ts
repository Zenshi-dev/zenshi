import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type {
  AppUpdateManifestFile,
  AppUpdateReleaseInfo,
  AppUpdaterState,
  DiagnosticsBundle,
  DiagnosticsErrorEntry,
  DiagnosticsExportResult,
  HotRuntimeState,
  SidecarStatusSnapshot,
  UpdateChannel,
} from "../shared/contracts.js";

export const DEFAULT_UPDATE_FEED_BASE_URL =
  "https://github.com/Zenshi-dev/zenshi/releases/latest/download" as const;

const AUTO_UPDATE_LOG_MAX_BYTES = 2 * 1024 * 1024;

export function createProxySafeUpdaterFetch(
  systemFetch?: UpdaterFetchFn,
): UpdaterFetchFn | undefined {
  const isLoopbackHost = (hostname: string): boolean => {
    const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
    return (
      clean === "localhost" ||
      clean === "127.0.0.1" ||
      clean === "::1" ||
      clean.startsWith("127.")
    );
  };

  return async (url: string) => {
    const parsed = new URL(url);
    if (isLoopbackHost(parsed.hostname)) {
      const isHttps = parsed.protocol === "https:";
      const mod = isHttps ? https : http;
      const buf = await new Promise<{
        readonly status: number;
        readonly contentLength: string | null;
        readonly body: Buffer;
      }>((resolve, reject) => {
        const req = mod.request(
          {
            protocol: parsed.protocol,
            hostname: parsed.hostname.replace(/^\[|\]$/g, ""),
            port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
            path: `${parsed.pathname}${parsed.search}`,
            method: "GET",
            agent: false,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => {
              const rawLen = res.headers["content-length"];
              resolve({
                status: res.statusCode ?? 0,
                contentLength: typeof rawLen === "string" ? rawLen : null,
                body: Buffer.concat(chunks),
              });
            });
          },
        );
        req.setTimeout(15_000, () => {
          req.destroy(new Error(`Updater feed request timed out: ${url}`));
        });
        req.on("error", reject);
        req.end();
      });
      return {
        ok: buf.status >= 200 && buf.status < 300,
        status: buf.status,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "content-length" ? buf.contentLength : null,
        },
        text: async () => buf.body.toString("utf8"),
        arrayBuffer: async () =>
          buf.body.buffer.slice(
            buf.body.byteOffset,
            buf.body.byteOffset + buf.body.byteLength,
          ) as ArrayBuffer,
      };
    }

    if (systemFetch) {
      return await systemFetch(url);
    }
    if (typeof globalThis.fetch === "function") {
      return await globalThis.fetch(url);
    }
    throw new Error("No HTTP fetch transport available.");
  };
}

export const VALID_UPDATE_CHANNELS: readonly UpdateChannel[] = Object.freeze([
  "stable",
  "beta",
  "canary",
]);

export class UpdaterSecurityError extends Error {
  readonly code:
    | "INVALID_MANIFEST"
    | "INVALID_VERSION"
    | "INSECURE_URL"
    | "SHA512_MISMATCH"
    | "SHA256_MISMATCH"
    | "SIGNATURE_INVALID"
    | "SIGNATURE_REQUIRED"
    | "PATH_TRAVERSAL"
    | "NO_PENDING_UPDATE";

  constructor(code: UpdaterSecurityError["code"], message: string) {
    super(message);
    this.name = "UpdaterSecurityError";
    this.code = code;
  }
}

export function channelManifestFilename(
  channel: UpdateChannel,
  platform: NodeJS.Platform = "win32",
): string {
  switch (channel) {
    case "canary":
      return "canary.yml";
    case "beta":
      return "beta.yml";
    default:
      if (platform === "darwin") return "latest-mac.yml";
      if (platform === "linux") return "latest-linux.yml";
      return "latest.yml";
  }
}

export function resolveChannelFeedUrl(
  baseUrl: string,
  channel: UpdateChannel,
  platform: NodeJS.Platform = "win32",
): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return `${trimmed}/${channelManifestFilename(channel, platform)}`;
}

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/, "");
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      cleaned,
    );
  if (!match) return null;
  const prerelease = match[4]
    ? match[4]
        .split(".")
        .map((part) => (/^\d+$/.test(part) ? Number.parseInt(part, 10) : part))
    : [];
  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
    prerelease,
  };
}

/**
 * Compare two SemVer strings (`> 0` if `a > b`, `< 0` if `a < b`, `0` if equal).
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ai = pa.prerelease[i];
    const bi = pb.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    if (typeof ai === "number" && typeof bi === "number") return ai - bi;
    if (typeof ai === "number") return -1;
    if (typeof bi === "number") return 1;
    return ai.localeCompare(bi);
  }
  return 0;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Zero-dependency parser for `electron-builder` update manifests (`latest.yml`,
 * `beta.yml`, `canary.yml`), supporting `version`, `path`, `sha512`, `size`,
 * `releaseDate`, `releaseNotes`, `blockmapUrl`, and the `files:` list including
 * differential `blockMapSize`.
 */
export function parseUpdateManifestYaml(
  yamlText: string,
  channel: UpdateChannel,
): AppUpdateReleaseInfo {
  const lines = yamlText.split(/\r?\n/);
  let version = "";
  let artifactPath = "";
  let sha512 = "";
  let releaseDate: string | undefined;
  let releaseNotes: string | undefined;
  let blockmapUrl: string | undefined;
  let topSize: number | undefined;

  const files: AppUpdateManifestFile[] = [];
  let inFiles = false;
  let currentFile: {
    url?: string;
    sha512?: string;
    size?: number;
    blockMapSize?: number;
  } | null = null;

  const flushFile = (): void => {
    if (currentFile && currentFile.url && currentFile.sha512) {
      files.push({
        url: currentFile.url,
        sha512: currentFile.sha512,
        size: currentFile.size ?? 0,
        ...(currentFile.blockMapSize !== undefined
          ? { blockMapSize: currentFile.blockMapSize }
          : {}),
      });
    }
    currentFile = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    if (/^files\s*:/.test(rawLine)) {
      inFiles = true;
      continue;
    }

    if (inFiles && /^\s+-\s+/.test(rawLine)) {
      flushFile();
      currentFile = {};
      const rest = rawLine.replace(/^\s+-\s+/, "");
      const idx = rest.indexOf(":");
      if (idx > 0) {
        const key = rest.slice(0, idx).trim();
        const val = unquoteYamlScalar(rest.slice(idx + 1));
        if (key === "url") currentFile.url = val;
        else if (key === "sha512") currentFile.sha512 = val;
        else if (key === "size") currentFile.size = Number.parseInt(val, 10) || 0;
        else if (key === "blockMapSize") {
          currentFile.blockMapSize = Number.parseInt(val, 10) || 0;
        }
      }
      continue;
    }

    if (inFiles && /^\s{2,}[A-Za-z0-9_]+\s*:/.test(rawLine) && currentFile) {
      const idx = trimmed.indexOf(":");
      const key = trimmed.slice(0, idx).trim();
      const val = unquoteYamlScalar(trimmed.slice(idx + 1));
      if (key === "url") currentFile.url = val;
      else if (key === "sha512") currentFile.sha512 = val;
      else if (key === "size") currentFile.size = Number.parseInt(val, 10) || 0;
      else if (key === "blockMapSize") {
        currentFile.blockMapSize = Number.parseInt(val, 10) || 0;
      }
      continue;
    }

    if (!/^\s/.test(rawLine)) {
      if (inFiles) {
        flushFile();
        inFiles = false;
      }
      const idx = rawLine.indexOf(":");
      if (idx <= 0) continue;
      const key = rawLine.slice(0, idx).trim();
      const val = unquoteYamlScalar(rawLine.slice(idx + 1));
      if (key === "version") version = val;
      else if (key === "path") artifactPath = val;
      else if (key === "sha512") sha512 = val;
      else if (key === "releaseDate") releaseDate = val;
      else if (key === "releaseNotes") releaseNotes = val;
      else if (key === "blockmapUrl") blockmapUrl = val;
      else if (key === "size") topSize = Number.parseInt(val, 10) || undefined;
    }
  }

  flushFile();

  if (!artifactPath && files[0]?.url) artifactPath = files[0].url;
  if (!sha512 && files[0]?.sha512) sha512 = files[0].sha512;

  if (!version || !artifactPath || !sha512) {
    throw new UpdaterSecurityError(
      "INVALID_MANIFEST",
      `Update manifest for channel "${channel}" is missing required version, path, or sha512.`,
    );
  }

  if (!SAFE_VERSION_RE.test(version)) {
    throw new UpdaterSecurityError(
      "INVALID_VERSION",
      `Unsafe release version "${version}" in update manifest for channel "${channel}".`,
    );
  }

  const normalizedFiles: AppUpdateManifestFile[] =
    files.length > 0
      ? files
      : [{ url: artifactPath, sha512, size: topSize ?? 0 }];

  const resolvedBlockmap =
    blockmapUrl ??
    (normalizedFiles.some((f) => (f.blockMapSize ?? 0) > 0)
      ? `${artifactPath}.blockmap`
      : undefined);

  return {
    version,
    channel,
    path: artifactPath,
    sha512,
    ...(topSize !== undefined
      ? { size: topSize }
      : normalizedFiles[0]?.size
        ? { size: normalizedFiles[0].size }
        : {}),
    ...(releaseDate ? { releaseDate } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
    ...(resolvedBlockmap ? { blockmapUrl: resolvedBlockmap } : {}),
    files: normalizedFiles,
  };
}

/**
 * Compute Base64-encoded SHA-512 (the format used by `electron-builder`
 * `latest.yml` manifests) and verify timing-safely against an expected digest.
 */
export function computeSha512Base64(data: Buffer | Uint8Array): string {
  return crypto.createHash("sha512").update(data).digest("base64");
}

export function computeSha256Hex(data: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function verifySha512Base64(
  data: Buffer | Uint8Array,
  expectedBase64: string,
): boolean {
  const actual = computeSha512Base64(data);
  const actualBuf = Buffer.from(actual, "utf8");
  const expectedBuf = Buffer.from(expectedBase64.trim(), "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function verifySha256Hex(
  data: Buffer | Uint8Array,
  expectedHex: string,
): boolean {
  const actual = computeSha256Hex(data);
  const actualBuf = Buffer.from(actual, "utf8");
  const expectedBuf = Buffer.from(expectedHex.trim().toLowerCase(), "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function verifyEd25519Signature(
  data: Buffer | Uint8Array,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const sig = Buffer.from(signatureBase64.trim(), "base64");
    return crypto.verify(null, data, publicKeyPem, sig);
  } catch {
    return false;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

const SAFE_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;

export interface HotRuntimeStageInput {
  readonly version: string;
  /** Relative filename inside `<userData>/runtimes/<version>/` (default: `bin.js`). */
  readonly entryFilename?: string;
  readonly bundleBytes: Buffer | Uint8Array;
  readonly expectedSha256Hex: string;
  readonly signatureBase64?: string;
}

export interface HotSidecarRuntimeOptions {
  readonly userDataDir: string;
  readonly bundledVersion: string;
  readonly bundledCliPath: string | null;
  /** Optional Ed25519 PEM public key; when set, signatures are mandatory. */
  readonly trustedPublicKeyPem?: string;
  /** Async startup probe returning `true` when the candidate runtime boots cleanly. */
  readonly healthProbe?: (entryPath: string, version: string) => Promise<boolean>;
}

interface PersistedActiveRuntimeFile {
  readonly schemaVersion: 1;
  readonly activeVersion: string;
  readonly activeEntryPath: string | null;
  readonly lastKnownGoodVersion: string | null;
  readonly lastKnownGoodEntryPath: string | null;
  readonly lastRollbackReason?: string;
  readonly updatedAt: number;
}

/**
 * Atomic Hot-Sidecar Runtime Manager.
 *
 * Stages lightweight `@zenshi/cli` runtime updates under `<userData>/runtimes/<version>/`,
 * verifies SHA-256 + optional Ed25519 signature, atomically swaps `active-runtime.json`,
 * verifies startup health, and automatically rolls back to `lastKnownGood` on boot failure.
 */
export class HotSidecarRuntimeManager {
  private readonly runtimesDir: string;
  private readonly pointerFile: string;
  private readonly bundledVersion: string;
  private readonly bundledCliPath: string | null;
  private readonly trustedPublicKeyPem?: string;
  private readonly healthProbe: (entryPath: string, version: string) => Promise<boolean>;
  private pointer: PersistedActiveRuntimeFile;

  constructor(options: HotSidecarRuntimeOptions) {
    this.runtimesDir = path.resolve(options.userDataDir, "runtimes");
    this.pointerFile = path.resolve(options.userDataDir, "active-runtime.json");
    this.bundledVersion = options.bundledVersion;
    this.bundledCliPath = options.bundledCliPath;
    this.trustedPublicKeyPem = options.trustedPublicKeyPem;
    this.healthProbe =
      options.healthProbe ?? (async (entryPath) => fs.existsSync(entryPath));

    const loaded = readJsonSafe<PersistedActiveRuntimeFile>(this.pointerFile);
    if (
      loaded &&
      loaded.schemaVersion === 1 &&
      typeof loaded.activeVersion === "string" &&
      (loaded.activeEntryPath === null || fs.existsSync(loaded.activeEntryPath))
    ) {
      this.pointer = loaded;
    } else {
      this.pointer = {
        schemaVersion: 1,
        activeVersion: this.bundledVersion,
        activeEntryPath: this.bundledCliPath,
        lastKnownGoodVersion: this.bundledVersion,
        lastKnownGoodEntryPath: this.bundledCliPath,
        updatedAt: Date.now(),
      };
    }
  }

  listInstalledVersions(): readonly string[] {
    if (!fs.existsSync(this.runtimesDir)) return [];
    return fs
      .readdirSync(this.runtimesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  }

  getState(): HotRuntimeState {
    return {
      activeVersion: this.pointer.activeVersion,
      activeEntryPath: this.pointer.activeEntryPath,
      lastKnownGoodVersion: this.pointer.lastKnownGoodVersion,
      lastKnownGoodEntryPath: this.pointer.lastKnownGoodEntryPath,
      installedVersions: this.listInstalledVersions(),
      ...(this.pointer.lastRollbackReason
        ? { lastRollbackReason: this.pointer.lastRollbackReason }
        : {}),
      updatedAt: this.pointer.updatedAt,
    };
  }

  getActiveEntryPath(): string | null {
    return this.pointer.activeEntryPath;
  }

  /**
   * Verify, stage, atomically activate, and health-check a new Sidecar runtime.
   * If the health check fails (or throws), automatically rolls back to
   * `lastKnownGood` and returns `{ activated: false, rolledBack: true }`.
   */
  async stageAndActivate(input: HotRuntimeStageInput): Promise<{
    readonly activated: boolean;
    readonly rolledBack: boolean;
    readonly state: HotRuntimeState;
    readonly error?: string;
  }> {
    if (!SAFE_VERSION_RE.test(input.version)) {
      throw new UpdaterSecurityError(
        "INVALID_VERSION",
        `Unsafe runtime version identifier "${input.version}".`,
      );
    }

    const bytes = Buffer.isBuffer(input.bundleBytes)
      ? input.bundleBytes
      : Buffer.from(input.bundleBytes);

    if (!verifySha256Hex(bytes, input.expectedSha256Hex)) {
      throw new UpdaterSecurityError(
        "SHA256_MISMATCH",
        `Runtime "${input.version}" failed SHA-256 verification.`,
      );
    }

    if (this.trustedPublicKeyPem) {
      if (!input.signatureBase64) {
        throw new UpdaterSecurityError(
          "SIGNATURE_REQUIRED",
          `Runtime "${input.version}" requires an Ed25519 signature.`,
        );
      }
      if (!verifyEd25519Signature(bytes, input.signatureBase64, this.trustedPublicKeyPem)) {
        throw new UpdaterSecurityError(
          "SIGNATURE_INVALID",
          `Runtime "${input.version}" failed Ed25519 signature verification.`,
        );
      }
    }

    const entryName = input.entryFilename ?? "bin.js";
    if (entryName.includes("..") || path.isAbsolute(entryName) || /^[A-Za-z]:/.test(entryName)) {
      throw new UpdaterSecurityError(
        "PATH_TRAVERSAL",
        `Disallowed runtime entry filename "${entryName}".`,
      );
    }

    const versionDir = path.resolve(this.runtimesDir, input.version);
    const relCheck = path.relative(this.runtimesDir, versionDir);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck) || relCheck.length === 0) {
      throw new UpdaterSecurityError("PATH_TRAVERSAL", "Runtime staging directory escapes root.");
    }

    const entryPath = path.resolve(versionDir, entryName);
    const entryRel = path.relative(versionDir, entryPath);
    if (entryRel.startsWith("..") || path.isAbsolute(entryRel) || entryRel.length === 0) {
      throw new UpdaterSecurityError(
        "PATH_TRAVERSAL",
        `Runtime entry path "${entryName}" escapes version directory.`,
      );
    }

    fs.mkdirSync(path.dirname(entryPath), { recursive: true });
    const tmpEntry = `${entryPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpEntry, bytes);
    fs.renameSync(tmpEntry, entryPath);

    const previousGoodVersion = this.pointer.activeVersion;
    const previousGoodEntry = this.pointer.activeEntryPath;

    // Atomically flip active pointer to candidate while preserving lastKnownGood
    const candidatePointer: PersistedActiveRuntimeFile = {
      schemaVersion: 1,
      activeVersion: input.version,
      activeEntryPath: entryPath,
      lastKnownGoodVersion: previousGoodVersion,
      lastKnownGoodEntryPath: previousGoodEntry,
      updatedAt: Date.now(),
    };
    this.pointer = candidatePointer;
    writeJsonAtomic(this.pointerFile, this.pointer);

    let healthy = false;
    let probeErr = "";
    try {
      healthy = await this.healthProbe(entryPath, input.version);
    } catch (err) {
      healthy = false;
      probeErr = err instanceof Error ? err.message : String(err);
    }

    if (!healthy) {
      const reason = probeErr
        ? `Boot health check threw for v${input.version}: ${probeErr}`
        : `Boot health check failed for v${input.version}; rolled back to v${previousGoodVersion}.`;
      this.rollback(reason);
      return {
        activated: false,
        rolledBack: true,
        state: this.getState(),
        error: reason,
      };
    }

    return {
      activated: true,
      rolledBack: false,
      state: this.getState(),
    };
  }

  /**
   * Atomically roll back to `lastKnownGoodVersion` (or bundled CLI if unavailable).
   */
  rollback(reason = "Manual runtime rollback requested"): {
    readonly rolledBack: boolean;
    readonly state: HotRuntimeState;
  } {
    const targetVersion = this.pointer.lastKnownGoodVersion ?? this.bundledVersion;
    const targetEntry = this.pointer.lastKnownGoodEntryPath ?? this.bundledCliPath;

    const alreadyAtTarget =
      this.pointer.activeVersion === targetVersion &&
      this.pointer.activeEntryPath === targetEntry;

    this.pointer = {
      schemaVersion: 1,
      activeVersion: targetVersion,
      activeEntryPath: targetEntry,
      lastKnownGoodVersion: targetVersion,
      lastKnownGoodEntryPath: targetEntry,
      lastRollbackReason: reason,
      updatedAt: Date.now(),
    };
    writeJsonAtomic(this.pointerFile, this.pointer);

    return {
      rolledBack: !alreadyAtTarget,
      state: this.getState(),
    };
  }
}

// ---------------------------------------------------------------------------
// Redacted QA Diagnostics Exporter
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{10,}/gi,
  /\b(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*["']?[^\s"',;]{6,}["']?/gi,
];

export function redactDiagnosticText(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, keyName?: string) => {
      if (typeof keyName === "string" && keyName.length > 0 && /[:=]/.test(match)) {
        return `${keyName}=[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  return out;
}

export interface DiagnosticsExportInput {
  readonly appVersion: string;
  readonly channel: UpdateChannel;
  readonly isPackaged: boolean;
  readonly sidecar: SidecarStatusSnapshot;
  readonly runtime: HotRuntimeState;
  readonly updaterStatus: AppUpdaterState["status"];
  readonly recentErrors: readonly DiagnosticsErrorEntry[];
  readonly targetPath?: string;
}

/**
 * Build (and optionally write) a sanitized QA diagnostics JSON bundle containing
 * ZERO API keys, bearer tokens, env variables, or conversation content.
 */
export function exportDiagnosticsBundle(
  input: DiagnosticsExportInput,
): DiagnosticsExportResult {
  const sanitizedErrors: DiagnosticsErrorEntry[] = input.recentErrors
    .slice(-50)
    .map((entry) => ({
      timestamp: entry.timestamp,
      source: entry.source,
      message: redactDiagnosticText(entry.message).slice(0, 500),
    }));

  const sanitizedSidecar: SidecarStatusSnapshot = {
    ...input.sidecar,
    ...(input.sidecar.lastError
      ? { lastError: redactDiagnosticText(input.sidecar.lastError) }
      : {}),
  };

  const sanitizedRuntime: HotRuntimeState = {
    ...input.runtime,
    ...(input.runtime.lastRollbackReason
      ? { lastRollbackReason: redactDiagnosticText(input.runtime.lastRollbackReason) }
      : {}),
  };

  const bundle: DiagnosticsBundle = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    appVersion: input.appVersion,
    channel: input.channel,
    isPackaged: input.isPackaged,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    nodeVersion: process.version,
    electronVersion: process.versions["electron"] ?? null,
    sidecar: sanitizedSidecar,
    runtime: sanitizedRuntime,
    updaterStatus: input.updaterStatus,
    recentErrors: sanitizedErrors,
    redactedFieldsNote:
      "API keys, bearer tokens, environment secrets, and conversation prompts are excluded.",
  };

  if (input.targetPath) {
    const resolved = path.resolve(input.targetPath);
    writeJsonAtomic(resolved, bundle);
    return { ok: true, filePath: resolved, bundle };
  }

  return { ok: true, bundle };
}

// ---------------------------------------------------------------------------
// Multi-Channel Auto-Updater Engine (`AppUpdaterService`)
// ---------------------------------------------------------------------------

export interface UpdaterFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers?: {
    get(name: string): string | null;
  };
  readonly body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type UpdaterFetchFn = (url: string) => Promise<UpdaterFetchResponse>;

export interface AppUpdaterServiceOptions {
  readonly currentVersion: string;
  readonly userDataDir: string;
  readonly isPackaged: boolean;
  readonly feedBaseUrl?: string;
  readonly initialChannel?: UpdateChannel;
  readonly runtimeManager: HotSidecarRuntimeManager;
  readonly fetchImpl?: UpdaterFetchFn;
  readonly getSidecarStatus?: () => SidecarStatusSnapshot;
  readonly onApplyInstall?: (downloadedPath: string, release: AppUpdateReleaseInfo) => Promise<void> | void;
  readonly onStateChange?: (state: AppUpdaterState) => void;
}

interface PersistedUpdaterConfig {
  readonly channel: UpdateChannel;
}

/**
 * Multi-channel (`stable` / `beta` / `canary`) auto-updater with differential
 * `.blockmap` manifest awareness, strict SHA-512 artifact verification, safe
 * unpackaged/offline handling, integrated Hot-Sidecar rollback, and redacted QA
 * diagnostics export.
 */
export class AppUpdaterService {
  private readonly userDataDir: string;
  private readonly configFile: string;
  private readonly downloadsDir: string;
  private readonly feedBaseUrl: string;
  private readonly runtimeManager: HotSidecarRuntimeManager;
  private readonly fetchImpl?: UpdaterFetchFn;
  private readonly getSidecarStatus: () => SidecarStatusSnapshot;
  private readonly onApplyInstall?: (
    downloadedPath: string,
    release: AppUpdateReleaseInfo,
  ) => Promise<void> | void;
  private readonly onStateChange?: (state: AppUpdaterState) => void;
  private readonly errorRing: DiagnosticsErrorEntry[] = [];

  private state: AppUpdaterState;

  constructor(options: AppUpdaterServiceOptions) {
    this.userDataDir = path.resolve(options.userDataDir);
    this.configFile = path.join(this.userDataDir, "updater-config.json");
    this.downloadsDir = path.join(this.userDataDir, "updates");
    this.feedBaseUrl = options.feedBaseUrl ?? DEFAULT_UPDATE_FEED_BASE_URL;
    this.runtimeManager = options.runtimeManager;
    this.fetchImpl = options.fetchImpl ?? createProxySafeUpdaterFetch();
    this.getSidecarStatus =
      options.getSidecarStatus ??
      (() => ({
        state: "fallback",
        pid: null,
        restartCount: 0,
        mode: "in-process-fallback",
        updatedAt: Date.now(),
      }));
    this.onApplyInstall = options.onApplyInstall;
    this.onStateChange = options.onStateChange;

    const saved = readJsonSafe<PersistedUpdaterConfig>(this.configFile);
    const channel: UpdateChannel =
      saved && VALID_UPDATE_CHANNELS.includes(saved.channel)
        ? saved.channel
        : (options.initialChannel ?? "stable");

    this.state = {
      currentVersion: options.currentVersion,
      channel,
      feedUrl: resolveChannelFeedUrl(this.feedBaseUrl, channel),
      status: "idle",
      isPackaged: options.isPackaged,
      downloadProgressPct: 0,
      runtime: this.runtimeManager.getState(),
    };
  }

  getState(): AppUpdaterState {
    return {
      ...this.state,
      runtime: this.runtimeManager.getState(),
    };
  }

  recordError(source: string, message: string): void {
    const clean = redactDiagnosticText(message);
    this.errorRing.push({
      timestamp: Date.now(),
      source,
      message: clean,
    });
    if (this.errorRing.length > 50) {
      this.errorRing.shift();
    }
    this.appendLog("E", `[${source}] ${clean}`);
  }

  private appendLog(level: "I" | "W" | "E", message: string): void {
    try {
      const logFile = path.join(this.userDataDir, "auto-update.log");
      fs.mkdirSync(this.userDataDir, { recursive: true });
      try {
        if (fs.existsSync(logFile) && fs.statSync(logFile).size > AUTO_UPDATE_LOG_MAX_BYTES) {
          fs.renameSync(logFile, `${logFile}.1`);
        }
      } catch {
        // Ignore rotation race
      }
      fs.appendFileSync(logFile, `${new Date().toISOString()} ${level} ${redactDiagnosticText(message)}\n`, "utf8");
    } catch {
      // Unwritable userData: ignore cleanly
    }
  }

  private setState(patch: Partial<AppUpdaterState>): AppUpdaterState {
    this.state = {
      ...this.state,
      ...patch,
      runtime: this.runtimeManager.getState(),
    };
    this.onStateChange?.(this.state);
    return this.state;
  }

  setChannel(channel: UpdateChannel): AppUpdaterState {
    if (!VALID_UPDATE_CHANNELS.includes(channel)) {
      throw new Error(`Unsupported update channel "${String(channel)}".`);
    }
    writeJsonAtomic(this.configFile, { channel } satisfies PersistedUpdaterConfig);
    return this.setState({
      channel,
      feedUrl: resolveChannelFeedUrl(this.feedBaseUrl, channel),
      status: "idle",
      downloadProgressPct: 0,
      availableRelease: undefined,
      downloadedPath: undefined,
      lastError: undefined,
    });
  }

  async checkForUpdates(overrideChannel?: UpdateChannel): Promise<AppUpdaterState> {
    if (overrideChannel && overrideChannel !== this.state.channel) {
      this.setChannel(overrideChannel);
    }

    const channel = this.state.channel;
    const isCustomFeed = this.feedBaseUrl !== DEFAULT_UPDATE_FEED_BASE_URL;
    const feedUrl = resolveChannelFeedUrl(
      this.feedBaseUrl,
      channel,
      isCustomFeed ? "win32" : process.platform,
    );
    const prevDownloaded =
      this.state.status === "downloaded" && this.state.downloadedPath && this.state.availableRelease
        ? {
            path: this.state.downloadedPath,
            release: this.state.availableRelease,
          }
        : null;
    this.setState({
      status: prevDownloaded ? "downloaded" : "checking",
      feedUrl,
      lastError: undefined,
      ...(prevDownloaded ? {} : { downloadProgressPct: 0 }),
    });
    this.appendLog("I", `Checking update feed: ${feedUrl} (current v${this.state.currentVersion})`);

    if (!this.fetchImpl) {
      return this.setState({
        status: "up-to-date",
        lastCheckedAt: Date.now(),
        lastError: "Offline environment: update check skipped safely.",
      });
    }

    try {
      const response = await this.fetchImpl(feedUrl);
      if (!response.ok) {
        const isDefaultFeed = this.feedBaseUrl === DEFAULT_UPDATE_FEED_BASE_URL;
        if (!this.state.isPackaged && isDefaultFeed) {
          return this.setState({
            status: "up-to-date",
            lastCheckedAt: Date.now(),
            lastError: `Development mode: feed returned HTTP ${response.status}; staying on v${this.state.currentVersion}.`,
          });
        }
        const msg = `Update manifest fetch failed (HTTP ${response.status}) at ${feedUrl}.`;
        this.recordError("updater.check", msg);
        return this.setState({
          status: "error",
          lastCheckedAt: Date.now(),
          lastError: msg,
        });
      }

      const yamlText = await response.text();
      const release = parseUpdateManifestYaml(yamlText, channel);
      const isNewer = compareSemver(release.version, this.state.currentVersion) > 0;

      if (!isNewer) {
        this.appendLog("I", `Already up to date (current v${this.state.currentVersion}, latest v${release.version}).`);
        return this.setState({
          status: "up-to-date",
          availableRelease: undefined,
          downloadedPath: undefined,
          lastCheckedAt: Date.now(),
          lastError: undefined,
        });
      }

      // Preserve already-downloaded state when periodic check sees the same version
      if (
        prevDownloaded &&
        compareSemver(release.version, prevDownloaded.release.version) === 0
      ) {
        return this.setState({
          status: "downloaded",
          availableRelease: prevDownloaded.release,
          downloadedPath: prevDownloaded.path,
          downloadProgressPct: 100,
          lastCheckedAt: Date.now(),
          lastError: undefined,
        });
      }

      this.appendLog("I", `Update available: v${release.version} (${release.path})`);
      return this.setState({
        status: "available",
        availableRelease: release,
        downloadedPath: undefined,
        lastCheckedAt: Date.now(),
        lastError: undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isDefaultFeed = this.feedBaseUrl === DEFAULT_UPDATE_FEED_BASE_URL;
      if (!this.state.isPackaged && isDefaultFeed) {
        return this.setState({
          status: "up-to-date",
          lastCheckedAt: Date.now(),
          lastError: `Unpackaged dev mode (offline-safe): ${redactDiagnosticText(msg)}`,
        });
      }
      this.recordError("updater.check", msg);
      return this.setState({
        status: "error",
        lastCheckedAt: Date.now(),
        lastError: redactDiagnosticText(msg),
      });
    }
  }

  async downloadUpdate(): Promise<AppUpdaterState> {
    const release = this.state.availableRelease;
    if (!release) {
      throw new UpdaterSecurityError(
        "NO_PENDING_UPDATE",
        "No available update to download. Call checkForUpdates() first.",
      );
    }
    if (!this.fetchImpl) {
      throw new Error("Update download unavailable: no fetch transport.");
    }

    if (!SAFE_VERSION_RE.test(release.version)) {
      throw new UpdaterSecurityError(
        "INVALID_VERSION",
        `Unsafe update version identifier "${release.version}".`,
      );
    }

    const feedProtocol = (() => {
      try {
        return new URL(this.feedBaseUrl).protocol;
      } catch {
        return "https:";
      }
    })();

    let artifactUrl: string;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(release.path)) {
      const parsed = new URL(release.path);
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && feedProtocol === "http:")) {
        throw new UpdaterSecurityError(
          "INSECURE_URL",
          `Blocked insecure update artifact URL "${release.path}" for feed "${this.feedBaseUrl}".`,
        );
      }
      artifactUrl = parsed.toString();
    } else {
      artifactUrl = `${this.feedBaseUrl.replace(/\/+$/, "")}/${release.path.replace(/^\/+/, "")}`;
    }

    this.setState({
      status: "downloading",
      downloadProgressPct: 0,
      lastError: undefined,
    });

    this.appendLog("I", `Downloading update artifact: ${artifactUrl}`);
    let response = await this.fetchImpl(artifactUrl);
    if (!response.ok && response.status === 404 && artifactUrl.includes("%20")) {
      const dottedUrl = artifactUrl.replace(/%20/g, ".");
      this.appendLog("W", `Artifact returned 404, retrying dotted filename: ${dottedUrl}`);
      response = await this.fetchImpl(dottedUrl);
    } else if (!response.ok && response.status === 404 && /\s/.test(release.path)) {
      const dottedUrl = `${this.feedBaseUrl.replace(/\/+$/, "")}/${release.path.replace(/^\/+/, "").replace(/\s+/g, ".")}`;
      this.appendLog("W", `Artifact returned 404, retrying dotted filename: ${dottedUrl}`);
      response = await this.fetchImpl(dottedUrl);
    }
    if (!response.ok) {
      const msg = `Failed to download update artifact (HTTP ${response.status}).`;
      this.recordError("updater.download", msg);
      return this.setState({
        status: "error",
        downloadProgressPct: 0,
        lastError: msg,
      });
    }

    const headerLenRaw = response.headers?.get("content-length");
    const headerLen = headerLenRaw ? Number(headerLenRaw) : 0;
    const manifestSize = release.files[0]?.size ?? 0;
    const totalBytes =
      Number.isFinite(headerLen) && headerLen > 0
        ? headerLen
        : Number.isFinite(manifestSize) && manifestSize > 0
          ? manifestSize
          : 0;

    let bytes: Buffer;
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let receivedBytes = 0;
      let lastEmittedPct = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          chunks.push(value);
          receivedBytes += value.byteLength;
          const pct =
            totalBytes > 0
              ? Math.min(99, Math.floor((receivedBytes / totalBytes) * 100))
              : Math.min(95, Math.round(95 * (1 - Math.exp(-receivedBytes / (25 * 1024 * 1024)))));
          if (pct > lastEmittedPct) {
            lastEmittedPct = pct;
            this.setState({ downloadProgressPct: pct });
          }
        }
      } finally {
        reader.releaseLock();
      }
      bytes = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    } else {
      bytes = Buffer.from(await response.arrayBuffer());
      this.setState({ downloadProgressPct: 99 });
    }

    // Strict SHA-512 integrity check before touching disk
    if (!verifySha512Base64(bytes, release.sha512)) {
      const msg = `SHA-512 verification failed for update v${release.version}; artifact rejected.`;
      this.recordError("updater.verify", msg);
      this.setState({
        status: "error",
        downloadProgressPct: 0,
        downloadedPath: undefined,
        lastError: msg,
      });
      throw new UpdaterSecurityError("SHA512_MISMATCH", msg);
    }

    fs.mkdirSync(this.downloadsDir, { recursive: true });
    const safeName = path.basename(release.path).replace(/[^A-Za-z0-9._-]/g, "_");
    const targetPath = path.resolve(this.downloadsDir, `${release.version}-${safeName}`);
    const relTarget = path.relative(this.downloadsDir, targetPath);
    if (relTarget.startsWith("..") || path.isAbsolute(relTarget) || relTarget.length === 0) {
      throw new UpdaterSecurityError(
        "PATH_TRAVERSAL",
        `Update download path "${targetPath}" escapes downloads directory.`,
      );
    }
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, bytes);
    fs.renameSync(tmpPath, targetPath);

    return this.setState({
      status: "downloaded",
      downloadProgressPct: 100,
      downloadedPath: targetPath,
      lastError: undefined,
    });
  }

  async applyUpdateAndRestart(): Promise<{
    readonly ok: boolean;
    readonly restarting: boolean;
    readonly message: string;
  }> {
    if (this.state.status !== "downloaded" || !this.state.downloadedPath || !this.state.availableRelease) {
      return {
        ok: false,
        restarting: false,
        message: "No verified downloaded update is ready to install.",
      };
    }

    if (!this.state.isPackaged) {
      return {
        ok: true,
        restarting: false,
        message: `Verified v${this.state.availableRelease.version} at ${this.state.downloadedPath} (install skipped in unpackaged dev mode).`,
      };
    }

    await this.onApplyInstall?.(this.state.downloadedPath, this.state.availableRelease);
    return {
      ok: true,
      restarting: true,
      message: `Applying verified update v${this.state.availableRelease.version} and restarting.`,
    };
  }

  rollbackRuntime(reason?: string): {
    readonly ok: boolean;
    readonly rolledBack: boolean;
    readonly state: AppUpdaterState;
  } {
    const res = this.runtimeManager.rollback(reason);
    const nextState = this.setState({});
    return {
      ok: true,
      rolledBack: res.rolledBack,
      state: nextState,
    };
  }

  exportDiagnostics(targetPath?: string): DiagnosticsExportResult {
    const diagnosticsDir = path.resolve(this.userDataDir, "diagnostics");
    let resolvedTarget: string;
    if (targetPath !== undefined) {
      if (/^[A-Za-z]:(?![\\/])/.test(targetPath)) {
        throw new UpdaterSecurityError(
          "PATH_TRAVERSAL",
          `Diagnostics target path "${targetPath}" escapes diagnostics directory.`,
        );
      }
      const candidate = path.isAbsolute(targetPath)
        ? path.resolve(targetPath)
        : path.resolve(diagnosticsDir, targetPath);
      const rel = path.relative(diagnosticsDir, candidate);
      if (rel.startsWith("..") || path.isAbsolute(rel) || rel.length === 0) {
        throw new UpdaterSecurityError(
          "PATH_TRAVERSAL",
          `Diagnostics target path "${targetPath}" escapes diagnostics directory.`,
        );
      }
      resolvedTarget = candidate;
    } else {
      resolvedTarget = path.join(
        diagnosticsDir,
        `zenshi-diagnostics-${Date.now()}.json`,
      );
    }
    return exportDiagnosticsBundle({
      appVersion: this.state.currentVersion,
      channel: this.state.channel,
      isPackaged: this.state.isPackaged,
      sidecar: this.getSidecarStatus(),
      runtime: this.runtimeManager.getState(),
      updaterStatus: this.state.status,
      recentErrors: this.errorRing,
      targetPath: resolvedTarget,
    });
  }
}
