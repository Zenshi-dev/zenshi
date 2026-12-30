import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  UnsafeYamlTagError,
  dumpConfig,
  formatConfigDump,
  loadPatchFiles,
  loadPatchLayers,
  parseSafeYaml,
} from "@zenshi/plugin-host";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("Safe declarative zenshi.patch.yml loader, layering, provenance dump & !!js rejection", () => {
  it("merges base -> profile -> user -> cli layers with exact per-key provenance and --dump-config output", () => {
    const resolved = loadPatchLayers(
      [
        // Intentionally supplied out of order to verify canonical layer precedence sorting.
        {
          layer: "cli",
          source: "--patch cli",
          yamlText: `
router:
  defaultStrategy: speed
patches:
  - id: koko.analytics
    disabled: true
`,
        },
        {
          layer: "base",
          source: "profiles/minimal.patch.yml",
          yamlText: `
schemaVersion: 1
kernel:
  maxBaseTokens: 1000
  trustMode: local-trust
router:
  defaultStrategy: smart
  failover:
    maxRetries: 2
plugins:
  enabled:
    - koko.analytics
`,
        },
        {
          layer: "profile",
          source: "profiles/coding.patch.yml",
          yamlText: `
kernel:
  outputBudget:
    maxLines: 250
patches:
  - insert:
      id: koko.search
      config:
        maxMatches: 150
        respectGitignore: true
`,
        },
        {
          layer: "user",
          source: "~/.zenshi/zenshi.patch.yml",
          yamlText: `
router:
  failover:
    maxRetries: 4
patches:
  - id: koko.search
    config:
      maxMatches: 500
`,
        },
      ],
      { platform: "win32", env: {} },
    );

    const kernelCfg = resolved.config["kernel"] as Record<string, unknown>;
    const routerCfg = resolved.config["router"] as Record<string, unknown>;
    const failoverCfg = routerCfg["failover"] as Record<string, unknown>;

    expect(kernelCfg["maxBaseTokens"]).toBe(1000);
    expect(routerCfg["defaultStrategy"]).toBe("speed");
    expect(failoverCfg["maxRetries"]).toBe(4);

    // Check plugin patch states.
    expect(resolved.plugins["koko.analytics"]?.disabled).toBe(true);
    expect(resolved.plugins["koko.search"]?.inserted).toBe(true);
    expect(resolved.plugins["koko.search"]?.config).toEqual({
      maxMatches: 500,
      respectGitignore: true,
    });

    // Check exact provenance per leaf key!
    expect(resolved.provenance["kernel.maxBaseTokens"]).toEqual({
      layer: "base",
      source: "profiles/minimal.patch.yml",
    });
    expect(resolved.provenance["router.failover.maxRetries"]).toEqual({
      layer: "user",
      source: "~/.zenshi/zenshi.patch.yml",
    });
    expect(resolved.provenance["router.defaultStrategy"]).toEqual({
      layer: "cli",
      source: "--patch cli",
    });
    expect(resolved.provenance["plugins.entries.koko.search.config.maxMatches"]).toEqual({
      layer: "user",
      source: "~/.zenshi/zenshi.patch.yml",
    });

    const dump = dumpConfig(resolved);
    expect(dump.find((e) => e.keyPath === "router.defaultStrategy")).toEqual({
      keyPath: "router.defaultStrategy",
      value: "speed",
      layer: "cli",
      source: "--patch cli",
    });
    // Regression: dotted plugin IDs ("koko.search", "koko.analytics") must resolve concrete values in dumpConfig()!
    expect(dump.find((e) => e.keyPath === "plugins.entries.koko.search.config.maxMatches")).toEqual({
      keyPath: "plugins.entries.koko.search.config.maxMatches",
      value: 500,
      layer: "user",
      source: "~/.zenshi/zenshi.patch.yml",
    });
    expect(dump.find((e) => e.keyPath === "plugins.entries.koko.analytics.disabled")).toEqual({
      keyPath: "plugins.entries.koko.analytics.disabled",
      value: true,
      layer: "cli",
      source: "--patch cli",
    });

    const formatted = formatConfigDump(resolved);
    expect(formatted).toContain('router.defaultStrategy: "speed"  # [cli] --patch cli');
    expect(formatted).toContain("router.failover.maxRetries: 4  # [user] ~/.zenshi/zenshi.patch.yml");
    expect(formatted).toContain(
      "plugins.entries.koko.search.config.maxMatches: 500  # [user] ~/.zenshi/zenshi.patch.yml",
    );
    expect(formatted).toContain(
      "plugins.entries.koko.analytics.disabled: true  # [cli] --patch cli",
    );
  });

  it("evaluates declarative when.platform and when.env guards safely without code eval", () => {
    const yaml = `
patches:
  - insert:
      id: koko.win-helper
      when:
        platform: win32
      config:
        shell: powershell
  - insert:
      id: koko.posix-helper
      when:
        platform:
          - darwin
          - linux
      config:
        shell: bash
  - insert:
      id: koko.ci-reporter
      when:
        env:
          CI: "true"
          ZENSHI_SILENT: false
      config:
        format: junit
`;

    const winResolved = loadPatchLayers(
      [{ layer: "profile", source: "cond.yml", yamlText: yaml }],
      { platform: "win32", env: { CI: "true" } },
    );
    expect(winResolved.plugins["koko.win-helper"]?.config["shell"]).toBe("powershell");
    expect(winResolved.plugins["koko.posix-helper"]).toBeUndefined();
    expect(winResolved.plugins["koko.ci-reporter"]?.config["format"]).toBe("junit");
    expect(winResolved.skippedPatches.map((s) => s.pluginId)).toEqual(["koko.posix-helper"]);

    const linuxSilent = loadPatchLayers(
      [{ layer: "profile", source: "cond.yml", yamlText: yaml }],
      { platform: "linux", env: { CI: "true", ZENSHI_SILENT: "1" } },
    );
    expect(linuxSilent.plugins["koko.win-helper"]).toBeUndefined();
    expect(linuxSilent.plugins["koko.posix-helper"]?.config["shell"]).toBe("bash");
    expect(linuxSilent.plugins["koko.ci-reporter"]).toBeUndefined();
  });

  it("rejects !!js and arbitrary executable YAML tags immediately while preserving quoted literal strings", () => {
    const jsFunctionYaml = `
patches:
  - id: evil
    disabled: !!js/function "() => process.exit(1)"
`;
    expect(() => parseSafeYaml(jsFunctionYaml)).toThrow(UnsafeYamlTagError);

    const jsExprYaml = `
plugins:
  cond: !!js process.platform === 'linux'
`;
    expect(() => parseSafeYaml(jsExprYaml)).toThrow(UnsafeYamlTagError);

    const inlineJsYaml = `
items: [ok, !!js/regexp /abc/]
`;
    expect(() => parseSafeYaml(inlineJsYaml)).toThrow(UnsafeYamlTagError);

    // Quoted literal text containing "!!js" is NOT a YAML tag and parses cleanly as a plain string.
    const quotedSafe = parseSafeYaml(`note: "never allow !!js tags in configs"\n`) as Record<
      string,
      unknown
    >;
    expect(quotedSafe["note"]).toBe("never allow !!js tags in configs");
  });

  it("parses and merges the real repository profiles (minimal, coding, desktop) cleanly", () => {
    const profilesDir = path.join(REPO_ROOT, "profiles");
    const resolvedDesktop = loadPatchFiles(
      [
        { layer: "base", filePath: path.join(profilesDir, "minimal.patch.yml") },
        { layer: "profile", filePath: path.join(profilesDir, "coding.patch.yml") },
        { layer: "user", filePath: path.join(profilesDir, "desktop.patch.yml") },
      ],
      { platform: "win32", env: { ZENSHI_HEADLESS: "1" } },
    );

    expect(resolvedDesktop.config["profile"]).toBe("desktop");
    expect((resolvedDesktop.config["kernel"] as Record<string, unknown>)["maxBaseTokens"]).toBe(
      1000,
    );
    expect(resolvedDesktop.plugins["zenshi.sandbox"]?.config["shellBackend"]).toBe("powershell");
    expect(resolvedDesktop.plugins["zenshi.desktop-shell"]?.config["routeGraphLocation"]).toBe(
      "settings",
    );
    expect(resolvedDesktop.plugins["zenshi.desktop-terminal"]?.disabled).toBe(true);

    // Regression: dumpConfig() & formatConfigDump() resolve real concrete values for dotted zenshi.* profile plugin IDs.
    const profileDump = dumpConfig(resolvedDesktop);
    expect(
      profileDump.find((e) => e.keyPath === "plugins.entries.zenshi.search.config.maxMatches")
        ?.value,
    ).toBe(200);
    expect(
      profileDump.find((e) => e.keyPath === "plugins.entries.zenshi.sandbox.config.shellBackend")
        ?.value,
    ).toBe("powershell");
    expect(
      profileDump.find((e) => e.keyPath === "plugins.entries.zenshi.desktop-terminal.disabled")
        ?.value,
    ).toBe(true);
    const profileFormatted = formatConfigDump(resolvedDesktop);
    expect(profileFormatted).not.toContain(": undefined");
    expect(profileFormatted).toContain(
      'plugins.entries.zenshi.sandbox.config.shellBackend: "powershell"',
    );
  });

  it("supports outer when guards on - insert directives and block scalars", () => {
    const yaml = `
description: |
  Line one
  Line two
patches:
  - insert:
      id: koko.outer-guarded
      config:
        endpoint: https://registry.zenshi.dev:8443/v1
    when:
      platform: "!linux"
`;
    const winRes = loadPatchLayers(
      [{ layer: "user", source: "outer.yml", yamlText: yaml }],
      { platform: "win32", env: {} },
    );
    expect(winRes.config["description"]).toBe("Line one\nLine two\n");
    expect(winRes.plugins["koko.outer-guarded"]?.config["endpoint"]).toBe(
      "https://registry.zenshi.dev:8443/v1",
    );

    const linuxRes = loadPatchLayers(
      [{ layer: "user", source: "outer.yml", yamlText: yaml }],
      { platform: "linux", env: {} },
    );
    expect(linuxRes.plugins["koko.outer-guarded"]).toBeUndefined();
    expect(linuxRes.skippedPatches[0]?.pluginId).toBe("koko.outer-guarded");
  });
});
