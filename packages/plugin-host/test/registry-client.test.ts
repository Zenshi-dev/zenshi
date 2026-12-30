import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ZenshiPluginManifest } from "@zenshi/plugin-sdk";
import {
  PluginRegistryClient,
  RegistrySecurityError,
  computeSha256,
  formatSha256Integrity,
  generateEd25519KeyPair,
  readLockfile,
  signPayloadEd25519,
  signRevocationList,
  verifyPayloadEd25519,
  verifySha256,
  type SignedRevocationList,
} from "@zenshi/plugin-host";

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function startMockRegistryServer(opts: {
  readonly artifacts: Map<
    string,
    { readonly bytes: Buffer; readonly sha256: string; readonly signature: string; readonly keyId: string }
  >;
  readonly getRevocations: () => SignedRevocationList;
  readonly publishedLog: unknown[];
}): Promise<string> {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (req.method === "GET" && pathname === "/v1/plugins") {
      const q = reqUrl.searchParams.get("q") ?? "";
      const items = [
        {
          id: "koko.git-insights",
          name: "Git Insights",
          latestVersion: "1.2.0",
          apiVersion: "1.0",
          kind: "hybrid",
          downloads: 420,
        },
      ].filter((item) => !q || item.id.includes(q) || item.name.toLowerCase().includes(q.toLowerCase()));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ items, total: items.length }));
      return;
    }

    const versionsMatch = /^\/v1\/plugins\/([^/]+)\/versions$/.exec(pathname);
    if (req.method === "GET" && versionsMatch) {
      const id = decodeURIComponent(versionsMatch[1] ?? "");
      const artifact = opts.artifacts.get(`${id}@1.2.0`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          pluginId: id,
          versions: artifact
            ? [
                {
                  version: "1.2.0",
                  apiVersion: "1.0",
                  engines: { zenshi: ">=0.1.0 <2.0.0" },
                  sha256: artifact.sha256,
                  signature: artifact.signature,
                  signatureKeyId: artifact.keyId,
                  publishedAt: "2026-12-24T00:00:00Z",
                },
              ]
            : [],
        }),
      );
      return;
    }

    const downloadMatch = /^\/v1\/plugins\/([^/]+)\/download\/([^/]+)$/.exec(pathname);
    if (req.method === "GET" && downloadMatch) {
      const id = decodeURIComponent(downloadMatch[1] ?? "");
      const version = decodeURIComponent(downloadMatch[2] ?? "");
      const artifact = opts.artifacts.get(`${id}@${version}`);
      if (!artifact) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "x-zenshi-sha256": artifact.sha256,
        "x-zenshi-signature": artifact.signature,
        "x-zenshi-signature-key-id": artifact.keyId,
      });
      res.end(artifact.bytes);
      return;
    }

    if (req.method === "GET" && pathname === "/v1/revocations") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(opts.getRevocations()));
      return;
    }

    if (req.method === "POST" && pathname === "/v1/plugins/publish") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          manifest: ZenshiPluginManifest;
          sha256: string;
          signature: string;
          signatureKeyId: string;
          artifactBase64: string;
        };
        opts.publishedLog.push(body);
        const bytes = Buffer.from(body.artifactBase64, "base64");
        opts.artifacts.set(`${body.manifest.id}@${body.manifest.version}`, {
          bytes,
          sha256: body.sha256,
          signature: body.signature,
          keyId: body.signatureKeyId,
        });
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            accepted: true,
            submissionId: "sub-001",
            pluginId: body.manifest.id,
            version: body.manifest.version,
            sha256: body.sha256,
            status: "published",
          }),
        );
      });
      return;
    }

    res.writeHead(404);
    res.end("Unknown route");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  activeServers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind mock registry HTTP server.");
  }
  return `http://127.0.0.1:${addr.port}`;
}

describe("Backend Registry Client: real Ed25519 sign/verify, tamper rejection, revocations & lockfile", () => {
  it("performs real Ed25519 sign/verify + SHA-256 checks, rejects tampering & revocations, and writes deterministic lockfile", async () => {
    const platformKey = generateEd25519KeyPair("zenshi-prod-2026-01");
    const attackerKey = generateEd25519KeyPair("attacker-key");

    const artifactBytes = Buffer.from("ZENSHI_LPKG_V1_ARCHIVE_PAYLOAD_CONTENT_OK", "utf8");
    const artifactSha = computeSha256(artifactBytes);
    const artifactSig = signPayloadEd25519(artifactBytes, platformKey.privateKeyPem);

    expect(verifySha256(artifactBytes, formatSha256Integrity(artifactSha))).toBe(true);
    expect(verifyPayloadEd25519(artifactBytes, artifactSig, platformKey.publicKeyPem)).toBe(true);
    expect(verifyPayloadEd25519(artifactBytes, artifactSig, attackerKey.publicKeyPem)).toBe(false);

    const artifacts = new Map<
      string,
      { readonly bytes: Buffer; readonly sha256: string; readonly signature: string; readonly keyId: string }
    >();
    let currentRevocations = signRevocationList(
      { listVersion: 1, generatedAt: "2026-12-24T00:00:00Z", entries: [] },
      platformKey.privateKeyPem,
      platformKey.keyId,
    );
    const publishedLog: unknown[] = [];

    const baseUrl = await startMockRegistryServer({
      artifacts,
      getRevocations: () => currentRevocations,
      publishedLog,
    });

    const client = new PluginRegistryClient({
      baseUrl,
      trustedPublicKeys: {
        [platformKey.keyId]: platformKey.publicKeyPem,
      },
      authToken: "dev-publish-token",
    });

    // 1. Publish signed artifact via POST /v1/plugins/publish.
    const manifest: ZenshiPluginManifest = {
      schemaVersion: 1,
      id: "koko.git-insights",
      name: "Git Insights",
      version: "1.2.0",
      apiVersion: "1.0",
      engines: { zenshi: ">=0.1.0 <2.0.0" },
      kind: "hybrid",
      entry: "./dist/index.js",
    };

    const pubRes = await client.publishPlugin({
      manifest,
      artifact: artifactBytes,
      signature: artifactSig,
      signatureKeyId: platformKey.keyId,
    });
    expect(pubRes.accepted).toBe(true);
    expect(pubRes.sha256).toBe(artifactSha);

    // 2. Search & versions query via GET /v1/plugins and /v1/plugins/:id/versions.
    const search = await client.searchPlugins({ q: "git", apiVersion: "1.0" });
    expect(search.items).toHaveLength(1);
    expect(search.items[0]?.id).toBe("koko.git-insights");

    const versions = await client.getPluginVersions("koko.git-insights");
    expect(versions.versions).toHaveLength(1);
    expect(versions.versions[0]?.sha256).toBe(artifactSha);

    // 3. Verified download & transactional install + deterministic plugins.lock.json write!
    const tmpDir = makeTempDir("zenshi-registry-");
    const cacheDir = path.join(tmpDir, "cache");
    const lockfilePath = path.join(tmpDir, "plugins.lock.json");

    const installed = await client.installVerifiedArtifact("koko.git-insights", "1.2.0", {
      cacheDir,
      lockfilePath,
      apiVersion: "1.0",
    });
    expect(installed.integrity).toBe(formatSha256Integrity(artifactSha));
    expect(fs.existsSync(installed.artifactPath)).toBe(true);

    const lock1 = readLockfile(lockfilePath);
    expect(lock1.lockfileVersion).toBe(1);
    expect(lock1.plugins["koko.git-insights"]?.version).toBe("1.2.0");
    expect(lock1.plugins["koko.git-insights"]?.signatureKeyId).toBe(platformKey.keyId);

    // Upgrade to v1.3.0 preserves v1.2.0 as lastKnownGoodVersion in lockfile!
    const v13Bytes = Buffer.from("ZENSHI_LPKG_V1_3_PAYLOAD", "utf8");
    const v13Sha = computeSha256(v13Bytes);
    const v13Sig = signPayloadEd25519(v13Bytes, platformKey.privateKeyPem);
    artifacts.set("koko.git-insights@1.3.0", {
      bytes: v13Bytes,
      sha256: v13Sha,
      signature: v13Sig,
      keyId: platformKey.keyId,
    });
    await client.installVerifiedArtifact("koko.git-insights", "1.3.0", {
      cacheDir,
      lockfilePath,
      apiVersion: "1.0",
    });
    const lock2 = readLockfile(lockfilePath);
    expect(lock2.plugins["koko.git-insights"]?.version).toBe("1.3.0");
    expect(lock2.plugins["koko.git-insights"]?.lastKnownGoodVersion).toBe("1.2.0");

    // 4. Tampered bytes with original SHA-256 header -> INTEGRITY_MISMATCH!
    const tamperedBytes = Buffer.from(artifactBytes);
    tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0xff;
    artifacts.set("koko.tampered@1.0.0", {
      bytes: tamperedBytes,
      sha256: artifactSha, // mismatch!
      signature: artifactSig,
      keyId: platformKey.keyId,
    });
    await expect(client.downloadPlugin("koko.tampered", "1.0.0")).rejects.toSatisfy(
      (err: unknown) => err instanceof RegistrySecurityError && err.code === "INTEGRITY_MISMATCH",
    );

    // 5. Tampered bytes with re-computed SHA-256 but forged Ed25519 signature -> SIGNATURE_INVALID!
    artifacts.set("koko.forged-sig@1.0.0", {
      bytes: tamperedBytes,
      sha256: computeSha256(tamperedBytes),
      signature: artifactSig, // signed over original bytes, NOT tamperedBytes!
      keyId: platformKey.keyId,
    });
    await expect(client.downloadPlugin("koko.forged-sig", "1.0.0")).rejects.toSatisfy(
      (err: unknown) => err instanceof RegistrySecurityError && err.code === "SIGNATURE_INVALID",
    );

    // 6. Signed with unknown/untrusted key -> UNTRUSTED_KEY!
    artifacts.set("koko.untrusted@1.0.0", {
      bytes: artifactBytes,
      sha256: artifactSha,
      signature: signPayloadEd25519(artifactBytes, attackerKey.privateKeyPem),
      keyId: attackerKey.keyId,
    });
    await expect(client.downloadPlugin("koko.untrusted", "1.0.0")).rejects.toSatisfy(
      (err: unknown) => err instanceof RegistrySecurityError && err.code === "UNTRUSTED_KEY",
    );

    // 7. Signed revocation list blocks revoked plugin immediately -> PLUGIN_REVOKED!
    currentRevocations = signRevocationList(
      {
        listVersion: 1,
        generatedAt: "2026-12-24T01:00:00Z",
        entries: [
          {
            pluginId: "koko.git-insights",
            version: "1.2.0",
            sha256: artifactSha,
            reason: "Critical vulnerability advisory",
            revokedAt: "2026-12-24T01:00:00Z",
          },
        ],
      },
      platformKey.privateKeyPem,
      platformKey.keyId,
    );
    await expect(client.downloadPlugin("koko.git-insights", "1.2.0")).rejects.toSatisfy(
      (err: unknown) => err instanceof RegistrySecurityError && err.code === "PLUGIN_REVOKED",
    );

    // 8. Tampered revocation list signature rejected -> REVOCATION_SIGNATURE_INVALID!
    currentRevocations = {
      ...currentRevocations,
      entries: [],
    };
    await expect(client.getRevocations()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RegistrySecurityError && err.code === "REVOCATION_SIGNATURE_INVALID",
    );

    // 9. Path traversal / separator payloads in pluginId or version rejected BEFORE writing outside cacheDir!
    for (const badTarget of [
      { id: "../../escape", version: "1.0.0" },
      { id: "koko/sub", version: "1.0.0" },
      { id: "koko\\sub", version: "1.0.0" },
      { id: "koko.valid", version: "../1.0.0" },
      { id: "koko.valid", version: "1.0.0/../../evil" },
    ]) {
      await expect(
        client.installVerifiedArtifact(badTarget.id, badTarget.version, {
          cacheDir,
          lockfilePath,
          apiVersion: "1.0",
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof RegistrySecurityError && err.code === "INVALID_ARTIFACT_PATH",
      );
    }
  });
});
