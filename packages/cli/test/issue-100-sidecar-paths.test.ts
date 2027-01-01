import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolveBundleEntryCandidates,
  resolveSidecarPackageCandidates,
} from "../src/sdk.js";

const ORIGINAL_RESOURCES_ENV = process.env["ZENSHI_RESOURCES_PATH"];

afterEach(() => {
  if (ORIGINAL_RESOURCES_ENV === undefined) {
    delete process.env["ZENSHI_RESOURCES_PATH"];
  } else {
    process.env["ZENSHI_RESOURCES_PATH"] = ORIGINAL_RESOURCES_ENV;
  }
});

describe("Issue #100: sidecar ZENSHI_RESOURCES_PATH resolution order", () => {
  it("prioritizes ZENSHI_RESOURCES_PATH candidates before relative dev fallbacks", () => {
    const resourcesDir = path.resolve(os.tmpdir(), "zenshi-pkg-resources");
    process.env["ZENSHI_RESOURCES_PATH"] = resourcesDir;

    const pluginHostCandidates = resolveSidecarPackageCandidates(
      "plugin-host",
      path.join(os.tmpdir(), "arbitrary-base"),
    );
    expect(pluginHostCandidates[0]).toBe(
      path.resolve(resourcesDir, "sidecar/plugin-host/dist/index.js"),
    );

    const skillsCandidates = resolveSidecarPackageCandidates(
      "skills",
      path.join(os.tmpdir(), "arbitrary-base"),
    );
    expect(skillsCandidates[0]).toBe(
      path.resolve(resourcesDir, "sidecar/skills/dist/index.js"),
    );

    const bundleCandidates = resolveBundleEntryCandidates(
      "swarm",
      path.join(os.tmpdir(), "arbitrary-base"),
    );
    expect(bundleCandidates[0]).toBe(
      path.resolve(resourcesDir, "bundles/swarm/dist/index.js"),
    );
    expect(bundleCandidates[1]).toBe(
      path.resolve(resourcesDir, "app.asar.unpacked/bundles/swarm/dist/index.js"),
    );
  });

  it("preserves packaged chunk-relative and dev monorepo-relative fallbacks when ZENSHI_RESOURCES_PATH is unset", () => {
    delete process.env["ZENSHI_RESOURCES_PATH"];

    const devBase = path.resolve(os.tmpdir(), "repo", "packages", "cli", "dist");
    const devPluginHost = resolveSidecarPackageCandidates("plugin-host", devBase, undefined);
    expect(devPluginHost).toContain(
      path.resolve(os.tmpdir(), "repo", "packages", "plugin-host", "dist", "index.js"),
    );

    const resourcesDir = path.resolve(os.tmpdir(), "packaged", "resources");
    const chunksDir = path.join(resourcesDir, "sidecar", "cli", "dist", "chunks");
    const chunkPluginHost = resolveSidecarPackageCandidates("plugin-host", chunksDir, undefined);
    expect(chunkPluginHost).toContain(
      path.resolve(resourcesDir, "sidecar/plugin-host/dist/index.js"),
    );
    const chunkSkills = resolveSidecarPackageCandidates("skills", chunksDir, undefined);
    expect(chunkSkills).toContain(
      path.resolve(resourcesDir, "sidecar/skills/dist/index.js"),
    );
  });

  it("propagates ZENSHI_RESOURCES_PATH from desktop sidecar supervisor spawn env while preserving caller overrides", () => {
    const sidecarSource = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../desktop/src/main/sidecar.ts"),
      "utf8",
    );
    expect(sidecarSource).toContain("ZENSHI_RESOURCES_PATH");
    expect(sidecarSource).toContain("!this.env[\"ZENSHI_RESOURCES_PATH\"]");
    expect(sidecarSource).toContain("env: spawnEnv");
  });
});
