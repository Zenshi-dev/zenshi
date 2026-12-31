import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AccountPool } from "@zenshi/ai";
import {
  AppUpdaterService,
  channelManifestFilename,
  DEFAULT_UPDATE_FEED_BASE_URL,
  HotSidecarRuntimeManager,
} from "../src/main/updater.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore cleanup race on Windows
    }
  }
});

describe("v0.1.2 sidecar, updater, and key-selection regressions", () => {
  it("supports sticky-primary key selection mode and falls back on cooldown", () => {
    let now = 1_000_000;
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-king",
          dialect: "openai-responses",
          baseUrl: "https://example.com/v1",
          model: "gpt-6.3-astra",
          apiKey: "sk-key-1",
          apiKeys: ["sk-key-1", "sk-key-2", "sk-key-3"],
          keySelectionMode: "sticky-primary",
        },
      ],
    });

    // Always prefers primary key while healthy
    expect(pool.acquireApiKey("ep-king", now)).toBe("sk-key-1");
    expect(pool.acquireApiKey("ep-king", now)).toBe("sk-key-1");
    expect(pool.peekApiKey("ep-king", now)).toBe("sk-key-1");

    // Put primary key in cooldown -> cleanly falls over to key-2
    pool.recordFailure("ep-king", {
      apiKey: "sk-key-1",
      statusCode: 429,
      code: "RATE_LIMITED",
      reason: "rate limit",
      retryAfterMs: 10_000,
      now,
    });
    expect(pool.acquireApiKey("ep-king", now)).toBe("sk-key-2");
    expect(pool.acquireApiKey("ep-king", now)).toBe("sk-key-2");

    // Once primary cools down, traffic returns to primary automatically
    now += 15_000;
    expect(pool.acquireApiKey("ep-king", now)).toBe("sk-key-1");
  });

  it("points default updater feed to GitHub Releases and picks platform-specific manifests", () => {
    expect(DEFAULT_UPDATE_FEED_BASE_URL).toBe(
      "https://github.com/Zenshi-dev/zenshi/releases/latest/download",
    );
    expect(channelManifestFilename("stable", "win32")).toBe("latest.yml");
    expect(channelManifestFilename("stable", "darwin")).toBe("latest-mac.yml");
    expect(channelManifestFilename("stable", "linux")).toBe("latest-linux.yml");
    expect(channelManifestFilename("beta", "darwin")).toBe("beta.yml");
  });

  it("preserves downloaded state on periodic re-check and retries dotted GitHub asset names on 404", async () => {
    const dir = makeTempDir("zenshi-v012-updater-");
    const runtimeManager = new HotSidecarRuntimeManager({
      userDataDir: dir,
      bundledVersion: "0.1.1",
      bundledCliPath: null,
    });
    const payload = Buffer.from("zenshi-setup-0.1.2-payload");
    const sha512 = crypto.createHash("sha512").update(payload).digest("base64");
    const manifest = [
      "version: 0.1.2",
      "files:",
      "  - url: Zenshi Setup 0.1.2.exe",
      `    sha512: ${sha512}`,
      `    size: ${payload.length}`,
      "path: Zenshi Setup 0.1.2.exe",
      `sha512: ${sha512}`,
    ].join("\n");

    const requestedUrls: string[] = [];
    const updater = new AppUpdaterService({
      currentVersion: "0.1.1",
      userDataDir: dir,
      isPackaged: true,
      runtimeManager,
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        if (url.endsWith(".yml")) {
          return {
            ok: true,
            status: 200,
            text: async () => manifest,
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        if (url.includes("Zenshi Setup 0.1.2.exe") || url.includes("Zenshi%20Setup%200.1.2.exe")) {
          return {
            ok: false,
            status: 404,
            text: async () => "not found",
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        if (url.includes("Zenshi.Setup.0.1.2.exe")) {
          return {
            ok: true,
            status: 200,
            text: async () => "",
            arrayBuffer: async () =>
              payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
          };
        }
        return {
          ok: false,
          status: 404,
          text: async () => "",
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      },
    });

    const checked = await updater.checkForUpdates();
    expect(checked.status).toBe("available");

    const downloaded = await updater.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(requestedUrls.some((u) => u.includes("Zenshi.Setup.0.1.2.exe"))).toBe(true);

    // Re-checking the same version must NOT downgrade "downloaded" back to "available"
    const rechecked = await updater.checkForUpdates();
    expect(rechecked.status).toBe("downloaded");
    expect(rechecked.downloadedPath).toBe(downloaded.downloadedPath);

    // Auto-update log should exist in userDataDir
    expect(fs.existsSync(path.join(dir, "auto-update.log"))).toBe(true);
  });

  it("produces zero-@zenshi-import standalone sidecar bundle when built", () => {
    const cliEntry = path.resolve(process.cwd(), "build/sidecar/cli/dist/index.js");
    if (!fs.existsSync(cliEntry)) return;
    const chunksDir = path.resolve(process.cwd(), "build/sidecar/cli/dist/chunks");
    const files = [
      cliEntry,
      ...(fs.existsSync(chunksDir)
        ? fs.readdirSync(chunksDir).filter((f) => f.endsWith(".js")).map((f) => path.join(chunksDir, f))
        : []),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(content).not.toMatch(/from\s+["']@zenshi\//);
    }
  });
});
