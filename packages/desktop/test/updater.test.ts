import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AppUpdaterService,
  channelManifestFilename,
  compareSemver,
  computeSha256Hex,
  computeSha512Base64,
  exportDiagnosticsBundle,
  HotSidecarRuntimeManager,
  parseUpdateManifestYaml,
  redactDiagnosticText,
  resolveChannelFeedUrl,
  UpdaterSecurityError,
  type UpdaterFetchFn,
} from "../src/main/updater.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("updater: multi-channel manifest parsing & SHA-512 verification", () => {
  it("resolves channel manifests (latest.yml / beta.yml / canary.yml) and compares SemVer accurately", () => {
    expect(channelManifestFilename("stable")).toBe("latest.yml");
    expect(channelManifestFilename("beta")).toBe("beta.yml");
    expect(channelManifestFilename("canary")).toBe("canary.yml");
    expect(resolveChannelFeedUrl("https://releases.zenshi.dev/desktop/", "canary")).toBe(
      "https://releases.zenshi.dev/desktop/canary.yml",
    );

    expect(compareSemver("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareSemver("0.2.0", "0.2.0-beta.1")).toBeGreaterThan(0);
    expect(compareSemver("0.2.0-canary.2", "0.2.0-canary.1")).toBeGreaterThan(0);
    expect(compareSemver("0.1.0", "0.1.0")).toBe(0);
  });

  it("parses differential blockmap YAML manifest and downloads verified SHA-512 artifact", async () => {
    const dir = makeTempDir("zenshi-updater-ok-");
    const runtime = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.0",
      bundledCliPath: null,
    });

    const installerPayload = Buffer.from("ZENSHI-VERIFIED-INSTALLER-PAYLOAD-V0.2.0", "utf8");
    const validSha512 = computeSha512Base64(installerPayload);
    const yaml = [
      "version: 0.2.0-beta.1",
      "files:",
      "  - url: Zenshi-Setup-0.2.0-beta.1.exe",
      `    sha512: ${validSha512}`,
      `    size: ${installerPayload.byteLength}`,
      "    blockMapSize: 84210",
      "path: Zenshi-Setup-0.2.0-beta.1.exe",
      `sha512: ${validSha512}`,
      "releaseDate: '2026-12-24T12:00:00.000Z'",
      "releaseNotes: 'Fixes routing edge case'",
    ].join("\n");

    const parsed = parseUpdateManifestYaml(yaml, "beta");
    expect(parsed.version).toBe("0.2.0-beta.1");
    expect(parsed.blockmapUrl).toBe("Zenshi-Setup-0.2.0-beta.1.exe.blockmap");
    expect(parsed.files[0]?.blockMapSize).toBe(84210);

    const seenUrls: string[] = [];
    const fetchMock: UpdaterFetchFn = async (url) => {
      seenUrls.push(url);
      if (url.endsWith("/beta.yml")) {
        return {
          ok: true,
          status: 200,
          text: async () => yaml,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.endsWith("/Zenshi-Setup-0.2.0-beta.1.exe")) {
        const ab = installerPayload.buffer.slice(
          installerPayload.byteOffset,
          installerPayload.byteOffset + installerPayload.byteLength,
        );
        return {
          ok: true,
          status: 200,
          text: async () => "",
          arrayBuffer: async () => ab,
        };
      }
      return {
        ok: false,
        status: 404,
        text: async () => "Not Found",
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    let appliedPath = "";
    const statuses: string[] = [];
    const updater = new AppUpdaterService({
      currentVersion: "0.1.0",
      userDataDir: dir,
      isPackaged: true,
      initialChannel: "stable",
      runtimeManager: runtime,
      fetchImpl: fetchMock,
      onApplyInstall: (filePath) => {
        appliedPath = filePath;
      },
      onStateChange: (s) => statuses.push(s.status),
    });

    const afterCheck = await updater.checkForUpdates("beta");
    expect(afterCheck.channel).toBe("beta");
    expect(afterCheck.status).toBe("available");
    expect(afterCheck.availableRelease?.version).toBe("0.2.0-beta.1");
    expect(seenUrls[0]).toBe("https://github.com/Zenshi-dev/zenshi/releases/latest/download/beta.yml");

    const afterDownload = await updater.downloadUpdate();
    expect(afterDownload.status).toBe("downloaded");
    expect(afterDownload.downloadProgressPct).toBe(100);
    expect(afterDownload.downloadedPath && fs.existsSync(afterDownload.downloadedPath)).toBe(true);

    const installResult = await updater.applyUpdateAndRestart();
    expect(installResult.ok).toBe(true);
    expect(installResult.restarting).toBe(true);
    expect(appliedPath).toBe(afterDownload.downloadedPath);
    expect(statuses).toContain("checking");
    expect(statuses).toContain("available");
    expect(statuses).toContain("downloading");
    expect(statuses).toContain("downloaded");
  });

  it("rejects tampered update artifacts when SHA-512 digest mismatches", async () => {
    const dir = makeTempDir("zenshi-updater-tamper-");
    const runtime = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.0",
      bundledCliPath: null,
    });

    const expectedBytes = Buffer.from("GOOD-BINARY", "utf8");
    const tamperedBytes = Buffer.from("TAMPERED-BINARY-EVIL", "utf8");
    const validSha512 = computeSha512Base64(expectedBytes);
    const yaml = [
      "version: 0.1.5",
      "path: Zenshi-0.1.5.exe",
      `sha512: ${validSha512}`,
    ].join("\n");

    const fetchMock: UpdaterFetchFn = async (url) => {
      if (url.endsWith("canary.yml")) {
        return {
          ok: true,
          status: 200,
          text: async () => yaml,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const ab = tamperedBytes.buffer.slice(
        tamperedBytes.byteOffset,
        tamperedBytes.byteOffset + tamperedBytes.byteLength,
      );
      return {
        ok: true,
        status: 200,
        text: async () => "",
        arrayBuffer: async () => ab,
      };
    };

    const updater = new AppUpdaterService({
      currentVersion: "0.1.0",
      userDataDir: dir,
      isPackaged: true,
      initialChannel: "canary",
      runtimeManager: runtime,
      fetchImpl: fetchMock,
    });

    await updater.checkForUpdates();
    let caughtCode: string | null = null;
    try {
      await updater.downloadUpdate();
    } catch (err) {
      caughtCode = err instanceof UpdaterSecurityError ? err.code : null;
    }

    expect(caughtCode).toBe("SHA512_MISMATCH");
    expect(updater.getState().status).toBe("error");
    expect(updater.getState().downloadedPath).toBeUndefined();
    expect(fs.existsSync(path.join(dir, "updates", "0.1.5-Zenshi-0.1.5.exe"))).toBe(false);
  });

  it("rejects crafted version path traversal, HTTP downgrade on HTTPS feed, and drive-relative runtime entries", async () => {
    const dir = makeTempDir("zenshi-updater-sec-");
    const runtime = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.0",
      bundledCliPath: null,
    });

    // 1. Crafted version traversal in manifest YAML is rejected
    const badYaml = [
      "version: ../../evil",
      "path: Zenshi.exe",
      `sha512: ${computeSha512Base64(Buffer.from("x"))}`,
    ].join("\n");
    let manifestErrCode: string | null = null;
    try {
      parseUpdateManifestYaml(badYaml, "stable");
    } catch (err) {
      manifestErrCode = err instanceof UpdaterSecurityError ? err.code : null;
    }
    expect(manifestErrCode).toBe("INVALID_VERSION");

    // 2. HTTP downgrade on an HTTPS feed is blocked
    const downgradeYaml = [
      "version: 0.2.0",
      "path: http://evil.example/Zenshi-0.2.0.exe",
      `sha512: ${computeSha512Base64(Buffer.from("x"))}`,
    ].join("\n");
    const updater = new AppUpdaterService({
      currentVersion: "0.1.0",
      userDataDir: dir,
      isPackaged: true,
      feedBaseUrl: "https://releases.zenshi.dev/desktop",
      runtimeManager: runtime,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => downgradeYaml,
        arrayBuffer: async () => new ArrayBuffer(0),
      }),
    });
    const checked = await updater.checkForUpdates();
    expect(checked.status).toBe("available");
    let downgradeCode: string | null = null;
    try {
      await updater.downloadUpdate();
    } catch (err) {
      downgradeCode = err instanceof UpdaterSecurityError ? err.code : null;
    }
    expect(downgradeCode).toBe("INSECURE_URL");

    // 3. Windows drive-relative entryFilename in HotSidecarRuntimeManager is blocked
    const payload = Buffer.from("// test\n", "utf8");
    let driveRelCode: string | null = null;
    try {
      await runtime.stageAndActivate({
        version: "0.1.3",
        entryFilename: "C:evil.js",
        bundleBytes: payload,
        expectedSha256Hex: computeSha256Hex(payload),
      });
    } catch (err) {
      driveRelCode = err instanceof UpdaterSecurityError ? err.code : null;
    }
    expect(driveRelCode).toBe("PATH_TRAVERSAL");

    // 4. AppUpdaterService.exportDiagnostics confines targetPath inside diagnostics dir
    let diagEscapeCode: string | null = null;
    try {
      updater.exportDiagnostics(path.join(dir, "..", "escaped-diagnostics.json"));
    } catch (err) {
      diagEscapeCode = err instanceof UpdaterSecurityError ? err.code : null;
    }
    expect(diagEscapeCode).toBe("PATH_TRAVERSAL");

    let diagRelEscapeCode: string | null = null;
    try {
      updater.exportDiagnostics("../outside.json");
    } catch (err) {
      diagRelEscapeCode = err instanceof UpdaterSecurityError ? err.code : null;
    }
    expect(diagRelEscapeCode).toBe("PATH_TRAVERSAL");

    // Valid relative path inside diagnostics dir succeeds
    const validDiag = updater.exportDiagnostics("qa-report.json");
    expect(validDiag.ok).toBe(true);
    expect(validDiag.filePath).toBe(path.join(dir, "diagnostics", "qa-report.json"));
    expect(fs.existsSync(validDiag.filePath!)).toBe(true);
  });

  it("handles offline/unpackaged dev checks gracefully without throwing", async () => {
    const dir = makeTempDir("zenshi-updater-dev-");
    const runtime = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.0",
      bundledCliPath: null,
    });

    const updater = new AppUpdaterService({
      currentVersion: "0.1.0",
      userDataDir: dir,
      isPackaged: false,
      runtimeManager: runtime,
      fetchImpl: async () => {
        throw new Error("ENOTFOUND releases.zenshi.dev");
      },
    });

    const res = await updater.checkForUpdates();
    expect(res.status).toBe("up-to-date");
    expect(res.lastError).toContain("Unpackaged dev mode");
  });
});

describe("updater: HotSidecarRuntimeManager atomic switch, Ed25519 signature & auto-rollback", () => {
  it("stages verified Ed25519-signed runtime, flips pointer atomically, and auto-rolls back to lastKnownGood on boot failure", async () => {
    const dir = makeTempDir("zenshi-hot-runtime-");
    const bundledCli = path.join(dir, "bundled-bin.js");
    fs.writeFileSync(bundledCli, "// bundled 0.1.0\n", "utf8");

    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();

    const failVersions = new Set<string>(["0.1.2"]);
    const manager = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.0",
      bundledCliPath: bundledCli,
      trustedPublicKeyPem: publicKeyPem,
      healthProbe: async (entryPath, version) => {
        if (!fs.existsSync(entryPath)) return false;
        if (failVersions.has(version)) return false;
        return true;
      },
    });

    // 1. Reject bad SHA-256
    const goodV1Bytes = Buffer.from("// sidecar runtime v0.1.1\n", "utf8");
    const goodV1Sig = crypto.sign(null, goodV1Bytes, privateKey).toString("base64");
    await expect(
      manager.stageAndActivate({
        version: "0.1.1",
        bundleBytes: goodV1Bytes,
        expectedSha256Hex: "0".repeat(64),
        signatureBase64: goodV1Sig,
      }),
    ).rejects.toThrow(UpdaterSecurityError);

    // 2. Reject invalid Ed25519 signature
    await expect(
      manager.stageAndActivate({
        version: "0.1.1",
        bundleBytes: goodV1Bytes,
        expectedSha256Hex: computeSha256Hex(goodV1Bytes),
        signatureBase64: Buffer.from("invalid-sig").toString("base64"),
      }),
    ).rejects.toThrow(UpdaterSecurityError);

    // 3. Stage & activate healthy v0.1.1
    const v1Result = await manager.stageAndActivate({
      version: "0.1.1",
      bundleBytes: goodV1Bytes,
      expectedSha256Hex: computeSha256Hex(goodV1Bytes),
      signatureBase64: goodV1Sig,
    });
    expect(v1Result.activated).toBe(true);
    expect(v1Result.rolledBack).toBe(false);
    expect(v1Result.state.activeVersion).toBe("0.1.1");
    expect(v1Result.state.lastKnownGoodVersion).toBe("0.1.0");

    // Verify atomic persistence across restart
    const activePointer = JSON.parse(
      fs.readFileSync(path.join(dir, "active-runtime.json"), "utf8"),
    ) as { activeVersion: string };
    expect(activePointer.activeVersion).toBe("0.1.1");

    // 4. Stage broken v0.1.2 (valid hash+sig, fails startup health check) -> auto-rollback to 0.1.1!
    const brokenV2Bytes = Buffer.from("// broken sidecar v0.1.2\n", "utf8");
    const brokenV2Sig = crypto.sign(null, brokenV2Bytes, privateKey).toString("base64");
    const v2Result = await manager.stageAndActivate({
      version: "0.1.2",
      bundleBytes: brokenV2Bytes,
      expectedSha256Hex: computeSha256Hex(brokenV2Bytes),
      signatureBase64: brokenV2Sig,
    });
    expect(v2Result.activated).toBe(false);
    expect(v2Result.rolledBack).toBe(true);
    expect(v2Result.state.activeVersion).toBe("0.1.1");
    expect(v2Result.state.activeEntryPath).toBe(v1Result.state.activeEntryPath);
    expect(v2Result.state.lastRollbackReason).toContain("0.1.2");

    // Reloading from disk sees rolled-back 0.1.1 active
    const reloaded = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.0",
      bundledCliPath: bundledCli,
    });
    expect(reloaded.getState().activeVersion).toBe("0.1.1");
  });
});

describe("updater: Redacted QA Diagnostics Exporter & Renderer preview client", () => {
  it("strips API keys, bearer tokens, and secret assignments from exported diagnostics JSON", () => {
    const dir = makeTempDir("zenshi-diag-");
    const outPath = path.join(dir, "diag.json");

    expect(
      redactDiagnosticText("Auth failed Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload with sk-ant-api03-abcdef1234567890"),
    ).not.toMatch(/eyJhbGci|sk-ant-api03/);

    const result = exportDiagnosticsBundle({
      appVersion: "0.1.0",
      channel: "canary",
      isPackaged: true,
      updaterStatus: "error",
      sidecar: {
        state: "restarting",
        pid: null,
        restartCount: 1,
        mode: "stdio-rpc",
        lastError: "Upstream rejected key sk-proj-99887766554433221100 and api_key=supersecretvalue123",
        updatedAt: Date.now(),
      },
      runtime: {
        activeVersion: "0.1.1",
        activeEntryPath: null,
        lastKnownGoodVersion: "0.1.0",
        lastKnownGoodEntryPath: null,
        installedVersions: ["0.1.0", "0.1.1"],
        lastRollbackReason: "Token AIzaSyDummySecretKey1234567890123 failed",
        updatedAt: Date.now(),
      },
      recentErrors: [
        {
          timestamp: Date.now(),
          source: "updater.check",
          message: "Authorization: Bearer tok_live_1234567890abcdef failed ghp_1234567890abcdefghij",
        },
      ],
      targetPath: outPath,
    });

    expect(result.ok).toBe(true);
    expect(result.filePath).toBe(outPath);
    const writtenText = fs.readFileSync(outPath, "utf8");
    expect(writtenText).not.toContain("sk-proj-99887766554433221100");
    expect(writtenText).not.toContain("supersecretvalue123");
    expect(writtenText).not.toContain("AIzaSyDummySecretKey1234567890123");
    expect(writtenText).not.toContain("tok_live_1234567890abcdef");
    expect(writtenText).not.toContain("ghp_1234567890abcdefghij");
    expect(writtenText).toContain("[REDACTED]");
    expect(result.bundle.channel).toBe("canary");
    expect(result.bundle.appVersion).toBe("0.1.0");
  });

  it("supports updater.* RPC methods and updater:state events in preview renderer client", async () => {
    const client = createDesktopClient();
    const states: string[] = [];
    client.on("updater:state", (st) => states.push(`${st.channel}:${st.status}`));

    const initial = await client.invoke("updater.getState", {});
    expect(initial.channel).toBe("stable");

    const beta = await client.invoke("updater.setChannel", { channel: "beta" });
    expect(beta.channel).toBe("beta");
    expect(beta.feedUrl).toContain("beta.yml");

    const checked = await client.invoke("updater.check", {});
    expect(checked.status).toBe("up-to-date");

    const diag = await client.invoke("updater.exportDiagnostics", {});
    expect(diag.ok).toBe(true);
    expect(diag.bundle.channel).toBe("beta");
    expect(states).toContain("beta:idle");
    expect(states).toContain("beta:up-to-date");
    client.dispose();
  });

  it("emits real monotonic byte-stream progress percentages while downloading update artifacts", async () => {
    const dir = makeTempDir("zenshi-updater-stream-");
    const runtime = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.4",
      bundledCliPath: null,
    });

    const chunk1 = Buffer.alloc(1024, 0x41);
    const chunk2 = Buffer.alloc(1024, 0x42);
    const chunk3 = Buffer.alloc(1024, 0x43);
    const chunk4 = Buffer.alloc(1024, 0x44);
    const fullPayload = Buffer.concat([chunk1, chunk2, chunk3, chunk4]);
    const sha512 = computeSha512Base64(fullPayload);
    const yaml = [
      "version: 0.1.5",
      "files:",
      "  - url: Zenshi-Setup-0.1.5-x64.exe",
      `    sha512: ${sha512}`,
      `    size: ${fullPayload.byteLength}`,
      "path: Zenshi-Setup-0.1.5-x64.exe",
      `sha512: ${sha512}`,
    ].join("\n");

    const fetchMock: UpdaterFetchFn = async (url) => {
      if (url.endsWith("/latest.yml")) {
        return {
          ok: true,
          status: 200,
          text: async () => yaml,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(chunk1));
          controller.enqueue(new Uint8Array(chunk2));
          controller.enqueue(new Uint8Array(chunk3));
          controller.enqueue(new Uint8Array(chunk4));
          controller.close();
        },
      });
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "content-length" ? String(fullPayload.byteLength) : null,
        },
        body: stream,
        text: async () => "",
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    const progressHistory: number[] = [];
    const updater = new AppUpdaterService({
      currentVersion: "0.1.4",
      userDataDir: dir,
      isPackaged: true,
      feedBaseUrl: "https://releases.zenshi.dev/desktop",
      runtimeManager: runtime,
      fetchImpl: fetchMock,
      onStateChange: (st) => {
        if (st.status === "downloading" || st.status === "downloaded") {
          progressHistory.push(st.downloadProgressPct);
        }
      },
    });

    const checked = await updater.checkForUpdates("stable");
    expect(checked.status).toBe("available");

    const downloaded = await updater.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.downloadProgressPct).toBe(100);
    expect(progressHistory).toContain(0);
    expect(progressHistory).toContain(25);
    expect(progressHistory).toContain(50);
    expect(progressHistory).toContain(75);
    expect(progressHistory).toContain(99);
    expect(progressHistory).toContain(100);
  });
});
