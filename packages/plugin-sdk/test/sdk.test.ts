import { describe, expect, it } from "vitest";
import {
  PLUGIN_SDK_API_VERSION,
  SUPPORTED_API_VERSIONS,
  createEffectScope,
  createMigrationRegistry,
  definePlugin,
  defineSeam,
  isSeamToken,
  migrateDeclarativeConfig,
  toDisposable,
  validatePluginManifest,
} from "@zenshi/plugin-sdk";

describe("@zenshi/plugin-sdk frozen ABI contracts", () => {
  it("exposes frozen apiVersion 1.0 constants", () => {
    expect(PLUGIN_SDK_API_VERSION).toBe("1.0");
    expect(SUPPORTED_API_VERSIONS).toEqual(["1.0"]);
  });

  it("defines deterministic frozen SeamTokens and validates identifiers", () => {
    interface EchoService {
      echo(text: string): string;
    }

    const seamA = defineSeam<EchoService>("demo.echo", "Echo capability seam");
    const seamB = defineSeam<EchoService>("demo.echo", "Echo capability seam");

    expect(isSeamToken(seamA)).toBe(true);
    expect(isSeamToken({ id: "fake" })).toBe(false);
    expect(seamA.symbol).toBe(seamB.symbol);
    expect(Object.isFrozen(seamA)).toBe(true);

    expect(() => defineSeam("", "missing id")).toThrow();
    expect(() => defineSeam("bad seam!", "invalid chars")).toThrow();
    expect(() => defineSeam("valid.id", "   ")).toThrow();
  });

  it("executes EffectScope disposers in strict LIFO order and collects multiple errors", async () => {
    const scope = createEffectScope();
    const order: string[] = [];

    scope.onDispose(() => {
      order.push("first");
    });
    const middle = scope.onDispose(() => {
      order.push("middle");
    });
    scope.onDispose(() => {
      order.push("last");
    });

    // Manually disposing the middle entry runs it immediately and removes it from final teardown.
    await middle.dispose();
    await middle.dispose(); // idempotent
    expect(order).toEqual(["middle"]);

    await scope.dispose();
    await scope.dispose(); // idempotent
    expect(scope.disposed).toBe(true);
    expect(order).toEqual(["middle", "last", "first"]);

    // Verify all disposers still run when multiple throw.
    const errScope = createEffectScope();
    const errOrder: string[] = [];
    errScope.onDispose(() => {
      errOrder.push("cleanup-1");
      throw new Error("boom-1");
    });
    errScope.onDispose(() => {
      errOrder.push("cleanup-2");
      throw new Error("boom-2");
    });

    await expect(errScope.dispose()).rejects.toBeInstanceOf(AggregateError);
    expect(errOrder).toEqual(["cleanup-2", "cleanup-1"]);

    // Verify toDisposable idempotency.
    let hits = 0;
    const d = toDisposable(() => {
      hits += 1;
    });
    await d.dispose();
    await d.dispose();
    expect(hits).toBe(1);
  });

  it("strictly validates zenshi-plugin.json manifests with typed error codes", () => {
    const validHybrid = validatePluginManifest({
      schemaVersion: 1,
      id: "koko.git-insights",
      name: "Git Insights",
      version: "1.2.0",
      apiVersion: "1.0",
      engines: { zenshi: ">=0.2.0 <2.0.0" },
      kind: "hybrid",
      entry: "./dist/index.js",
      capabilities: {
        required: ["tools.register"],
        optional: ["ui.auxPane"],
      },
      permissions: {
        filesystem: ["workspace:read"],
        shell: ["git"],
      },
      contributes: {
        skills: [{ schemaVersion: 1, path: "./skills/review/SKILL.md" }],
        uiPanes: [{ schemaVersion: 1, id: "churn", slot: "aux-pane", entry: "./ui/index.html" }],
      },
      integrity: {
        sha256: "sha256-" + "a".repeat(64),
        signature: "base64sig==",
      },
      futureVendorField: { enabled: true },
    });

    expect(validHybrid.ok).toBe(true);
    if (validHybrid.ok) {
      expect(validHybrid.manifest.id).toBe("koko.git-insights");
      expect(validHybrid.manifest.kind).toBe("hybrid");
    }

    const validDeclarative = validatePluginManifest({
      schemaVersion: 1,
      id: "koko.theme-pack",
      name: "Theme Pack",
      version: "0.1.0",
      apiVersion: "1.0",
      engines: { zenshi: ">=0.1.0 <1.0.0" },
      kind: "declarative",
      contributes: {
        themes: [{ schemaVersion: 1, path: "./themes/warm.json" }],
      },
    });
    expect(validDeclarative.ok).toBe(true);

    const invalid = validatePluginManifest(
      {
        schemaVersion: 2,
        id: "../escape",
        name: "",
        version: "not-semver",
        apiVersion: "v1",
        engines: { zenshi: "*" },
        kind: "code",
        entry: "../outside.js",
        integrity: { sha256: "short" },
        contributes: {
          skills: [{ path: "../../etc/passwd" }],
        },
        unknownExtra: true,
      },
      { rejectUnknownFields: true, disallowUnboundedEngineRange: true },
    );

    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const codes = new Set(invalid.errors.map((e) => e.code));
      expect(codes.has("INVALID_SCHEMA_VERSION")).toBe(true);
      expect(codes.has("INVALID_ID")).toBe(true);
      expect(codes.has("REQUIRED_FIELD")).toBe(true);
      expect(codes.has("INVALID_SEMVER")).toBe(true);
      expect(codes.has("INVALID_API_VERSION")).toBe(true);
      expect(codes.has("INVALID_ENGINE_RANGE")).toBe(true);
      expect(codes.has("INVALID_ENTRY_PATH")).toBe(true);
      expect(codes.has("INVALID_INTEGRITY")).toBe(true);
      expect(codes.has("INVALID_CONTRIBUTES")).toBe(true);
      expect(codes.has("UNKNOWN_FIELD")).toBe(true);
    }
  });

  it("normalizes plugins via definePlugin for both function and object definitions", () => {
    const fromFn = definePlugin(() => {});
    const fromObj = definePlugin({
      id: "koko.sample",
      apiVersion: "1.0",
      activate() {},
    });
    expect(typeof fromFn.activate).toBe("function");
    expect(fromObj.id).toBe("koko.sample");
    expect(Object.isFrozen(fromObj)).toBe(true);
  });

  it("migrates declarative configs across versions while preserving unknown fields forward and backward", () => {
    const registry = createMigrationRegistry([
      {
        fromVersion: 1,
        toVersion: 2,
        consumedKeys: ["legacyName"],
        migrate(doc) {
          return {
            title: doc["legacyName"] ?? "Untitled",
            enabled: doc["enabled"] ?? true,
          };
        },
      },
      {
        fromVersion: 2,
        toVersion: 3,
        migrate(doc, ctx) {
          ctx.warnings.push("Upgraded tags format from v2 to v3");
          return {
            ...doc,
            tags: Array.isArray(doc["tags"]) ? doc["tags"] : [],
          };
        },
      },
    ]);

    // Upgrade v1 -> v3 preserving unknown future/vendor fields and dropping consumed legacyName.
    const upgraded = migrateDeclarativeConfig(
      {
        schemaVersion: 1,
        legacyName: "Compact Theme",
        customVendorMeta: { authorNote: "keep-me" },
      },
      3,
      { registry, knownFields: ["title", "enabled", "tags"] },
    );

    expect(upgraded.ok).toBe(true);
    if (upgraded.ok) {
      expect(upgraded.status).toBe("migrated");
      expect(upgraded.appliedSteps).toEqual([2, 3]);
      expect(upgraded.document.schemaVersion).toBe(3);
      expect(upgraded.document["title"]).toBe("Compact Theme");
      expect("legacyName" in upgraded.document).toBe(false);
      expect(upgraded.document["customVendorMeta"]).toEqual({ authorNote: "keep-me" });
      expect(upgraded.preservedUnknownFields).toEqual(["customVendorMeta"]);
      expect(upgraded.warnings).toContain("Upgraded tags format from v2 to v3");
    }

    // Forward-compatible load: v4 document on a v2 host preserves unknown fields safely.
    const forward = migrateDeclarativeConfig(
      {
        schemaVersion: 4,
        title: "Future Config",
        experimentalVectorIndex: { dims: 1536 },
      },
      2,
      { registry, knownFields: ["title", "enabled"] },
    );

    expect(forward.ok).toBe(true);
    if (forward.ok) {
      expect(forward.status).toBe("forward-compatible");
      expect(forward.document["experimentalVectorIndex"]).toEqual({ dims: 1536 });
      expect(forward.preservedUnknownFields).toEqual(["experimentalVectorIndex"]);
      expect(forward.warnings.length).toBeGreaterThan(0);
    }

    // Strict forward rejection when requested.
    const strictForward = migrateDeclarativeConfig({ schemaVersion: 4 }, 2, {
      registry,
      strictForward: true,
    });
    expect(strictForward.ok).toBe(false);
    if (!strictForward.ok) {
      expect(strictForward.error.code).toBe("UNSUPPORTED_FORWARD_VERSION");
    }

    // Missing migration path error.
    const missing = migrateDeclarativeConfig({ schemaVersion: 1 }, 4, { registry });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("MISSING_MIGRATION_PATH");
    }
  });
});
