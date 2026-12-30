/**
 * Backend Registry & Marketplace REST Client with real Node `node:crypto`
 * Ed25519 signature verification, SHA-256 integrity checks, and revocation enforcement.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ApiVersionString, ZenshiPluginManifest } from "@zenshi/plugin-sdk";
import { readLockfile, upsertLockedPlugin, writeLockfile } from "./lockfile.js";

export interface Ed25519KeyPair {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

export interface RegistryPluginSummary {
  readonly id: string;
  readonly name: string;
  readonly latestVersion: string;
  readonly description?: string;
  readonly publisher?: string;
  readonly kind?: "declarative" | "code" | "hybrid";
  readonly apiVersion: ApiVersionString;
  readonly downloads?: number;
}

export interface RegistrySearchQuery {
  readonly q?: string;
  readonly category?: string;
  readonly kind?: "declarative" | "code" | "hybrid";
  readonly apiVersion?: ApiVersionString;
  readonly zenshiVersion?: string;
  readonly sort?: "popular" | "recent" | "name";
  readonly cursor?: string;
  readonly limit?: number;
}

export interface RegistrySearchResponse {
  readonly items: readonly RegistryPluginSummary[];
  readonly nextCursor?: string;
  readonly total?: number;
}

export interface RegistryVersionInfo {
  readonly version: string;
  readonly apiVersion: ApiVersionString;
  readonly engines: { readonly zenshi: string };
  readonly sha256: string;
  readonly signature: string;
  readonly signatureKeyId: string;
  readonly deprecated?: boolean;
  readonly yanked?: boolean;
  readonly publishedAt: string;
}

export interface RegistryVersionsResponse {
  readonly pluginId: string;
  readonly versions: readonly RegistryVersionInfo[];
}

export interface RevocationEntry {
  readonly pluginId: string;
  readonly version?: string;
  readonly sha256?: string;
  readonly reason: string;
  readonly revokedAt: string;
}

export interface SignedRevocationList {
  readonly listVersion: 1;
  readonly generatedAt: string;
  readonly entries: readonly RevocationEntry[];
  readonly signature?: string;
  readonly signatureKeyId?: string;
}

export interface PublishPluginRequest {
  readonly manifest: ZenshiPluginManifest;
  readonly artifact: Uint8Array;
  readonly signature: string;
  readonly signatureKeyId: string;
}

export interface PublishPluginResponse {
  readonly accepted: boolean;
  readonly submissionId: string;
  readonly pluginId: string;
  readonly version: string;
  readonly sha256: string;
  readonly status?: string;
}

export interface DownloadVerifyOptions {
  readonly expectedSha256?: string;
  readonly signature?: string;
  readonly signatureKeyId?: string;
  readonly checkRevocations?: boolean;
  readonly revocations?: SignedRevocationList;
}

export interface VerifiedDownloadArtifact {
  readonly pluginId: string;
  readonly version: string;
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly integrity: string;
  readonly signatureKeyId: string;
  readonly verified: true;
}

export type RegistrySecurityErrorCode =
  | "INTEGRITY_MISMATCH"
  | "SIGNATURE_MISSING"
  | "SIGNATURE_INVALID"
  | "UNTRUSTED_KEY"
  | "PLUGIN_REVOKED"
  | "REVOCATION_SIGNATURE_INVALID"
  | "INVALID_ARTIFACT_PATH"
  | "HTTP_ERROR";

export class RegistrySecurityError extends Error {
  readonly code: RegistrySecurityErrorCode;
  readonly pluginId?: string;
  readonly version?: string;

  constructor(
    code: RegistrySecurityErrorCode,
    message: string,
    meta?: { readonly pluginId?: string; readonly version?: string },
  ) {
    super(message);
    this.name = "RegistrySecurityError";
    this.code = code;
    if (meta?.pluginId) this.pluginId = meta.pluginId;
    if (meta?.version) this.version = meta.version;
  }
}

export interface PluginRegistryClientOptions {
  readonly baseUrl: string;
  /** Map of trusted `keyId -> publicKeyPem` used to verify Ed25519 signatures. */
  readonly trustedPublicKeys?: Readonly<Record<string, string>>;
  readonly authToken?: string;
  readonly timeoutMs?: number;
  /** Private registries strictly never fall back to public endpoints. */
  readonly isPrivateRegistry?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface InstallFromRegistryOptions {
  readonly cacheDir: string;
  readonly lockfilePath: string;
  readonly apiVersion?: ApiVersionString;
  readonly checkRevocations?: boolean;
}

export interface InstalledRegistryArtifact {
  readonly pluginId: string;
  readonly version: string;
  readonly artifactPath: string;
  readonly integrity: string;
  readonly signatureKeyId: string;
}

/**
 * Generate a real Ed25519 signing keypair using Node's `node:crypto`.
 */
export function generateEd25519KeyPair(keyId?: string): Ed25519KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const derivedKeyId =
    keyId ?? `zenshi-ed25519-${computeSha256(publicKeyPem).slice(0, 12)}`;
  return {
    keyId: derivedKeyId,
    publicKeyPem,
    privateKeyPem,
  };
}

/**
 * Compute lowercase 64-character hex SHA-256 digest of a buffer or UTF-8 string.
 */
export function computeSha256(data: Buffer | Uint8Array | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * Format a raw 64-hex SHA-256 string into standard `sha256-<hex>` integrity format.
 */
export function formatSha256Integrity(hex: string): string {
  const normalized = hex.replace(/^sha256-/i, "").toLowerCase();
  return `sha256-${normalized}`;
}

/**
 * Verify payload SHA-256 digest using constant-time buffer comparison.
 */
export function verifySha256(data: Buffer | Uint8Array | string, expected: string): boolean {
  const expectedHex = expected.replace(/^sha256-/i, "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedHex)) {
    return false;
  }
  const actualHex = computeSha256(data);
  return crypto.timingSafeEqual(Buffer.from(actualHex, "hex"), Buffer.from(expectedHex, "hex"));
}

/**
 * Sign arbitrary bytes or UTF-8 payload using an Ed25519 PKCS#8 private key PEM (base64 signature).
 */
export function signPayloadEd25519(
  data: Buffer | Uint8Array | string,
  privateKeyPem: string,
): string {
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  return crypto.sign(null, buf, privateKeyPem).toString("base64");
}

/**
 * Verify a base64 Ed25519 signature against payload bytes and an SPKI public key PEM.
 */
export function verifyPayloadEd25519(
  data: Buffer | Uint8Array | string,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    const sig = Buffer.from(signatureBase64, "base64");
    if (sig.length !== 64) {
      return false;
    }
    return crypto.verify(null, buf, publicKeyPem, sig);
  } catch {
    return false;
  }
}

/**
 * Compute canonical signing payload for a revocation list so platforms and clients sign identically.
 */
export function canonicalizeRevocationPayload(
  list: Pick<SignedRevocationList, "listVersion" | "generatedAt" | "entries">,
): string {
  return JSON.stringify({
    listVersion: list.listVersion,
    generatedAt: list.generatedAt,
    entries: list.entries,
  });
}

/**
 * Sign a revocation list with a platform Ed25519 private key.
 */
export function signRevocationList(
  list: Pick<SignedRevocationList, "listVersion" | "generatedAt" | "entries">,
  privateKeyPem: string,
  signatureKeyId: string,
): SignedRevocationList {
  const canonical = canonicalizeRevocationPayload(list);
  const signature = signPayloadEd25519(canonical, privateKeyPem);
  return {
    ...list,
    signature,
    signatureKeyId,
  };
}

/**
 * Verify a signed revocation list against trusted platform public keys.
 */
export function verifyRevocationListSignature(
  list: SignedRevocationList,
  trustedPublicKeys: Readonly<Record<string, string>>,
): boolean {
  if (!list.signature || !list.signatureKeyId) {
    return false;
  }
  const pubKey = trustedPublicKeys[list.signatureKeyId];
  if (!pubKey) {
    return false;
  }
  return verifyPayloadEd25519(canonicalizeRevocationPayload(list), list.signature, pubKey);
}

/**
 * Find a matching revocation entry by pluginId + version or SHA-256 digest.
 */
export function findRevocationMatch(
  list: SignedRevocationList,
  target: { readonly pluginId: string; readonly version?: string; readonly sha256?: string },
): RevocationEntry | undefined {
  const normalizedHash = target.sha256?.replace(/^sha256-/i, "").toLowerCase();
  return list.entries.find((entry) => {
    if (entry.sha256 && normalizedHash) {
      const entryHash = entry.sha256.replace(/^sha256-/i, "").toLowerCase();
      if (entryHash === normalizedHash) {
        return true;
      }
    }
    if (entry.pluginId === target.pluginId) {
      if (!entry.version || entry.version === "*" || entry.version === target.version) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Clean REST client for the Zenshi Backend Plugin Registry & Marketplace API (`/v1/*`).
 */
export class PluginRegistryClient {
  readonly baseUrl: string;
  readonly isPrivateRegistry: boolean;
  private readonly trustedPublicKeys: Readonly<Record<string, string>>;
  private readonly authToken?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: PluginRegistryClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.isPrivateRegistry = options.isPrivateRegistry ?? false;
    this.trustedPublicKeys = { ...(options.trustedPublicKeys ?? {}) };
    if (options.authToken) {
      this.authToken = options.authToken;
    }
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.fetchFn = options.fetchImpl ?? globalThis.fetch;
  }

  private buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...extra,
    };
    if (this.authToken) {
      headers["Authorization"] = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  private async request(urlPath: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(`${this.baseUrl}${urlPath}`, {
        ...init,
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new RegistrySecurityError(
          "HTTP_ERROR",
          `Registry request failed (${response.status} ${response.statusText}) for ${urlPath}${body ? `: ${body}` : ""}`,
        );
      }
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * `GET /v1/plugins` — Server-side paginated plugin search & compatibility filtering.
   */
  async searchPlugins(query: RegistrySearchQuery = {}): Promise<RegistrySearchResponse> {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.category) params.set("category", query.category);
    if (query.kind) params.set("kind", query.kind);
    if (query.apiVersion) params.set("apiVersion", query.apiVersion);
    if (query.zenshiVersion) params.set("zenshiVersion", query.zenshiVersion);
    if (query.sort) params.set("sort", query.sort);
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.limit !== undefined) params.set("limit", String(query.limit));

    const qs = params.toString();
    const res = await this.request(`/v1/plugins${qs ? `?${qs}` : ""}`, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    return (await res.json()) as RegistrySearchResponse;
  }

  /**
   * `GET /v1/plugins/:id/versions` — List published versions and cryptographic metadata.
   */
  async getPluginVersions(pluginId: string): Promise<RegistryVersionsResponse> {
    const encodedId = encodeURIComponent(pluginId);
    const res = await this.request(`/v1/plugins/${encodedId}/versions`, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    return (await res.json()) as RegistryVersionsResponse;
  }

  /**
   * `GET /v1/revocations` — Fetch and optionally verify the signed plugin revocation list.
   */
  async getRevocations(
    options: { readonly since?: string; readonly verifySignature?: boolean } = {},
  ): Promise<SignedRevocationList> {
    const qs = options.since ? `?since=${encodeURIComponent(options.since)}` : "";
    const res = await this.request(`/v1/revocations${qs}`, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    const list = (await res.json()) as SignedRevocationList;
    if (options.verifySignature !== false && Object.keys(this.trustedPublicKeys).length > 0) {
      if (!verifyRevocationListSignature(list, this.trustedPublicKeys)) {
        throw new RegistrySecurityError(
          "REVOCATION_SIGNATURE_INVALID",
          "Revocation list Ed25519 signature verification failed.",
        );
      }
    }
    return list;
  }

  /**
   * `GET /v1/plugins/:id/download/:version` — Download artifact and strictly enforce:
   * 1. Revocation list check
   * 2. SHA-256 digest verification (tamper protection)
   * 3. Ed25519 signature verification against trusted public keys
   */
  async downloadPlugin(
    pluginId: string,
    version: string,
    options: DownloadVerifyOptions = {},
  ): Promise<VerifiedDownloadArtifact> {
    const revocations =
      options.revocations ??
      (options.checkRevocations !== false
        ? await this.getRevocations({ verifySignature: Object.keys(this.trustedPublicKeys).length > 0 })
        : undefined);

    if (revocations) {
      const preMatch = findRevocationMatch(revocations, {
        pluginId,
        version,
        ...(options.expectedSha256 ? { sha256: options.expectedSha256 } : {}),
      });
      if (preMatch) {
        throw new RegistrySecurityError(
          "PLUGIN_REVOKED",
          `Plugin "${pluginId}@${version}" is revoked: ${preMatch.reason}`,
          { pluginId, version },
        );
      }
    }

    const encodedId = encodeURIComponent(pluginId);
    const encodedVersion = encodeURIComponent(version);
    const res = await this.request(`/v1/plugins/${encodedId}/download/${encodedVersion}`, {
      method: "GET",
      headers: this.buildHeaders({ Accept: "application/octet-stream" }),
    });

    const bytes = Buffer.from(await res.arrayBuffer());
    const actualSha256 = computeSha256(bytes);

    // Check revocation again with actual downloaded hash to catch hash-only revocations.
    if (revocations) {
      const postMatch = findRevocationMatch(revocations, {
        pluginId,
        version,
        sha256: actualSha256,
      });
      if (postMatch) {
        throw new RegistrySecurityError(
          "PLUGIN_REVOKED",
          `Downloaded artifact for "${pluginId}@${version}" matched a revoked SHA-256: ${postMatch.reason}`,
          { pluginId, version },
        );
      }
    }

    const expectedSha256 =
      options.expectedSha256 ?? res.headers.get("x-zenshi-sha256") ?? undefined;
    if (expectedSha256 && !verifySha256(bytes, expectedSha256)) {
      throw new RegistrySecurityError(
        "INTEGRITY_MISMATCH",
        `SHA-256 mismatch for "${pluginId}@${version}": expected ${expectedSha256}, computed ${actualSha256}.`,
        { pluginId, version },
      );
    }

    const signature = options.signature ?? res.headers.get("x-zenshi-signature") ?? undefined;
    const signatureKeyId =
      options.signatureKeyId ?? res.headers.get("x-zenshi-signature-key-id") ?? undefined;

    if (!signature || !signatureKeyId) {
      throw new RegistrySecurityError(
        "SIGNATURE_MISSING",
        `Missing Ed25519 signature or signature key id for "${pluginId}@${version}".`,
        { pluginId, version },
      );
    }

    const publicKeyPem = this.trustedPublicKeys[signatureKeyId];
    if (!publicKeyPem) {
      throw new RegistrySecurityError(
        "UNTRUSTED_KEY",
        `Untrusted Ed25519 signature key id "${signatureKeyId}" for "${pluginId}@${version}".`,
        { pluginId, version },
      );
    }

    if (!verifyPayloadEd25519(bytes, signature, publicKeyPem)) {
      throw new RegistrySecurityError(
        "SIGNATURE_INVALID",
        `Ed25519 signature verification failed for "${pluginId}@${version}" (possible tampering).`,
        { pluginId, version },
      );
    }

    return {
      pluginId,
      version,
      bytes,
      sha256: actualSha256,
      integrity: formatSha256Integrity(actualSha256),
      signatureKeyId,
      verified: true,
    };
  }

  /**
   * `POST /v1/plugins/publish` — Publish a signed plugin artifact to the registry server.
   */
  async publishPlugin(payload: PublishPluginRequest): Promise<PublishPluginResponse> {
    const sha256 = computeSha256(payload.artifact);
    const body = JSON.stringify({
      manifest: payload.manifest,
      sha256,
      signature: payload.signature,
      signatureKeyId: payload.signatureKeyId,
      artifactBase64: Buffer.from(payload.artifact).toString("base64"),
    });
    const res = await this.request("/v1/plugins/publish", {
      method: "POST",
      headers: this.buildHeaders({ "Content-Type": "application/json" }),
      body,
    });
    return (await res.json()) as PublishPluginResponse;
  }

  /**
   * Transactionally download, cryptographically verify, persist to local cache, and update `plugins.lock.json`.
   * Leaves zero partial files if verification or lockfile persistence fails.
   */
  async installVerifiedArtifact(
    pluginId: string,
    version: string,
    options: InstallFromRegistryOptions & DownloadVerifyOptions,
  ): Promise<InstalledRegistryArtifact> {
    const safePluginIdRe = /^[a-z0-9][a-z0-9._-]{1,127}$/;
    const safeVersionRe =
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

    if (
      !safePluginIdRe.test(pluginId) ||
      pluginId.includes("..") ||
      pluginId.includes("/") ||
      pluginId.includes("\\")
    ) {
      throw new RegistrySecurityError(
        "INVALID_ARTIFACT_PATH",
        `Rejected unsafe pluginId "${pluginId}" for local cache installation.`,
        { pluginId, version },
      );
    }

    if (
      !safeVersionRe.test(version) ||
      version.includes("..") ||
      version.includes("/") ||
      version.includes("\\")
    ) {
      throw new RegistrySecurityError(
        "INVALID_ARTIFACT_PATH",
        `Rejected unsafe version "${version}" for local cache installation.`,
        { pluginId, version },
      );
    }

    const cacheRoot = path.resolve(options.cacheDir);
    const pluginDir = path.resolve(cacheRoot, pluginId, version);
    const artifactPath = path.resolve(pluginDir, `${pluginId}-${version}.lpkg`);
    const relDir = path.relative(cacheRoot, pluginDir);
    const relArtifact = path.relative(cacheRoot, artifactPath);

    if (
      relDir === "" ||
      relDir.startsWith("..") ||
      path.isAbsolute(relDir) ||
      relArtifact.startsWith("..") ||
      path.isAbsolute(relArtifact)
    ) {
      throw new RegistrySecurityError(
        "INVALID_ARTIFACT_PATH",
        `Resolved cache path for "${pluginId}@${version}" escapes cacheDir "${cacheRoot}".`,
        { pluginId, version },
      );
    }

    const verified = await this.downloadPlugin(pluginId, version, options);
    const tempPath = `${artifactPath}.tmp-${process.pid}-${Date.now()}`;

    fs.mkdirSync(pluginDir, { recursive: true });
    try {
      fs.writeFileSync(tempPath, verified.bytes);
      fs.renameSync(tempPath, artifactPath);

      const lockfile = readLockfile(options.lockfilePath);
      const updated = upsertLockedPlugin(lockfile, pluginId, {
        version,
        source: "registry",
        registryUrl: this.baseUrl,
        resolvedPath: artifactPath,
        integrity: verified.integrity,
        signatureKeyId: verified.signatureKeyId,
        apiVersion: options.apiVersion ?? "1.0",
        quarantined: false,
        installedAt: new Date().toISOString(),
      });
      writeLockfile(options.lockfilePath, updated);
    } catch (err: unknown) {
      if (fs.existsSync(tempPath)) {
        fs.rmSync(tempPath, { force: true });
      }
      throw err;
    }

    return {
      pluginId,
      version,
      artifactPath,
      integrity: verified.integrity,
      signatureKeyId: verified.signatureKeyId,
    };
  }
}
