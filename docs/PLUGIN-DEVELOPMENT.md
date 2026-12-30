# Zenshi Plugin Development Guide

Zenshi supports two first-class plugin workflows on top of one frozen public ABI (`@zenshi/plugin-sdk`, `apiVersion: "1.0"`):

1. **Local Zero-Upload Development:** Drop a plugin directory into `.zenshi/plugins/` (or a quick single-file extension into `.zenshi/extensions/*.ts`) and iterate instantly with hot `/reload` — no account, server, or publish step required.
2. **Signed Registry Distribution (`.lpkg`):** Package, SHA-256 hash, and Ed25519 sign your plugin for reproducible installation and lockfile pinning from any Zenshi Registry Server.

---

## Part 1: Creating a Local Zero-Upload Plugin

### 1. Directory Layout

```text
.zenshi/plugins/my-metrics-plugin/
├── zenshi-plugin.json
└── src/
    └── index.ts
```

### 2. Write `zenshi-plugin.json`

Every directory plugin declares its ABI contract, compatibility range, capabilities, permissions, and isolation policy in `zenshi-plugin.json` (validated strictly by `validatePluginManifest()`):

```json
{
  "schemaVersion": 1,
  "id": "acme.repo-metrics",
  "name": "Repository Metrics",
  "version": "0.1.0",
  "description": "Adds a /metrics command and a read-only line-count tool.",
  "publisher": "acme",
  "license": "Apache-2.0",
  "apiVersion": "1.0",
  "engines": {
    "zenshi": ">=0.1.0 <1.0.0",
    "node": ">=22.0.0"
  },
  "kind": "code",
  "entry": "./src/index.ts",
  "capabilities": {
    "required": ["tools.register", "commands.register", "storage.scoped"],
    "optional": ["ui.statusBar"]
  },
  "permissions": {
    "filesystem": ["read:workspace"]
  },
  "isolation": {
    "preferred": "in-process-guarded",
    "timeoutMs": 5000,
    "failurePolicy": "fail-open"
  }
}
```

**Supported `kind` values:**
- `"declarative"` — Contributes only skills, rules, themes, hooks, or MCP definitions (no JS/TS entry required).
- `"code"` — Exports a `definePlugin(...)` module at `entry`.
- `"hybrid"` — Combines declarative `contributes` entries with a code `entry`.

### 3. Implement `src/index.ts` Against `@zenshi/plugin-sdk`

External plugins **must import only `@zenshi/plugin-sdk`**. `@zenshi/plugin-host` scans source files with `scanForbiddenImports()` before loading and rejects any import of internal workspace packages (`@zenshi/core`, `@zenshi/ai`, `@zenshi/session`, `@zenshi/cli`, `@zenshi/desktop`, `@zenshi/plugin-host`).

```ts
import { definePlugin, type PluginContext } from "@zenshi/plugin-sdk";

export default definePlugin({
  id: "acme.repo-metrics",
  activate(ctx: PluginContext) {
    ctx.logger.info("Activating acme.repo-metrics");

    ctx.registerTool({
      name: "repo_metrics_summary",
      description: "Return cached workspace metrics snapshot.",
      inputSchema: {
        type: "object",
        properties: {
          scope: { type: "string", description: "Optional subdirectory scope" },
        },
      },
      async execute(input) {
        const count = (await ctx.storage.get<number>("invocations")) ?? 0;
        await ctx.storage.set("invocations", count + 1);
        return {
          output: JSON.stringify({
            scope: typeof input["scope"] === "string" ? input["scope"] : ".",
            invocations: count + 1,
          }),
        };
      },
    });

    ctx.registerCommand({
      name: "metrics",
      description: "Print plugin invocation counter",
      async execute() {
        const count = (await ctx.storage.get<number>("invocations")) ?? 0;
        return { message: `Metrics tool invoked ${count} time(s).` };
      },
    });

    // Optional capability check — degrades gracefully on hosts without a status bar
    if (ctx.capabilities.has("ui.statusBar")) {
      ctx.logger.debug("Status bar capability available");
    }
  },
});
```

All registrations created on `ctx` are automatically tracked in the plugin's `EffectScope` and disposed deterministically when unloaded or reloaded.

### 4. Local Discovery Precedence, Trust Gate & Hot `/reload`

`discoverLocalPlugins()` scans in deterministic priority order (higher priority wins on ID collision):

1. Explicit CLI plugin directories (`cli-dir`)
2. Workspace plugins (`<workspace>/.zenshi/plugins/`)
3. Linked development directories (`.links.json` / symlinks)
4. Global user plugins (`~/.zenshi/plugins/`)
5. Verified registry cache (`registry-cache`)

Quick single-file extensions placed in `.zenshi/extensions/*.ts` or `.mjs` are loaded directly using Node's native TypeScript type-stripping and cache-busted dynamic `import()` so running `/reload` cleanly disposes old hooks/tools/commands and activates your updated code in place.

Workspace-scoped executable code plugins require `workspaceTrusted: true` (the Project Trust gate); untrusted workspaces surface an `UNTRUSTED_WORKSPACE_CODE` discovery diagnostic instead of executing untrusted code.

### 5. Unit Testing with `createMockPluginHost()`

Test plugins in isolation without booting the full Zenshi host using `@zenshi/plugin-sdk`'s built-in test kit:

```ts
import { describe, expect, it } from "vitest";
import { assertCleanDispose, createMockPluginHost } from "@zenshi/plugin-sdk";
import myPlugin from "../src/index.js";

describe("acme.repo-metrics", () => {
  it("registers tool & command and disposes cleanly with zero leaks", async () => {
    const host = createMockPluginHost({
      grantedCapabilities: ["tools.register", "commands.register", "storage.scoped"],
    });

    const mounted = await host.mount(myPlugin);
    const toolResult = await host.invokeTool("repo_metrics_summary", { scope: "src" });
    expect(toolResult.output).toContain('"invocations":1');

    const cmdResult = await host.invokeCommand("metrics");
    expect(cmdResult.message).toContain("1 time(s)");

    await mounted.dispose();
    assertCleanDispose(host);
  });
});
```

---

## Part 2: Publishing Signed `.lpkg` Plugins to a Registry Server

For team or public distribution, packages are archived as `.lpkg` artifacts and verified end-to-end by `PluginRegistryClient` using Node `node:crypto` SHA-256 digests and Ed25519 digital signatures.

### 1. Generate a Publisher Key Pair and Sign the Artifact

```ts
import fs from "node:fs";
import {
  computeSha256,
  formatSha256Integrity,
  generateEd25519KeyPair,
  PluginRegistryClient,
  signPayloadEd25519,
} from "@zenshi/plugin-host";

const keys = generateEd25519KeyPair("acme-release-2026");
const artifactBytes = fs.readFileSync("./dist/acme.repo-metrics-0.1.0.lpkg");
const sha256 = computeSha256(artifactBytes);
const signature = signPayloadEd25519(artifactBytes, keys.privateKeyPem);

const manifest = JSON.parse(fs.readFileSync("./zenshi-plugin.json", "utf8"));
manifest.integrity = {
  sha256: formatSha256Integrity(sha256),
  signature,
  signatureKeyId: keys.keyId,
};

const client = new PluginRegistryClient({
  baseUrl: "https://registry.zenshi.dev",
  authToken: process.env["ZENSHI_REGISTRY_TOKEN"],
  trustedPublicKeys: { [keys.keyId]: keys.publicKeyPem },
});

const published = await client.publish({
  manifest,
  artifact: artifactBytes,
  signature,
  signatureKeyId: keys.keyId,
});
console.log("Published submission:", published.submissionId);
```

### 2. Verified Installation, Lockfile Pinning & Revocation Enforcement

When installing from a registry:

1. `PluginRegistryClient` downloads the `.lpkg` bytes and verifies the SHA-256 digest (`INTEGRITY_MISMATCH` fails closed).
2. The Ed25519 signature is verified against pinned `trustedPublicKeys` (`UNTRUSTED_KEY` / `SIGNATURE_INVALID` fails closed).
3. Signed revocation lists (`SignedRevocationList`) are checked by plugin ID, version, and SHA-256 hash before activation (`PLUGIN_REVOKED`).
4. Verified installs are pinned in `plugins.lock.json` (`upsertLockedPlugin` / `writeLockfile`) for deterministic team environments.

---

## Part 3: Long-Term Forward & Backward Compatibility

Zenshi is engineered so plugins keep working across host upgrades without surprise breakage:

### 1. Frozen `apiVersion` + Multi-Version `compat` Shims

- Every plugin declares `"apiVersion": "1.0"` and a bounded `"engines": { "zenshi": ">=0.1.0 <1.0.0" }` SemVer range.
- `evaluatePluginCompatibility()` checks `apiVersion`, SemVer engine ranges, and optional user-accepted `versionExemptions`.
- When future host versions evolve the ABI, `createV1CompatAdapter()` maps legacy `1.0` hooks and context calls onto the new host runtime while emitting structured `DeprecationNotice` records (`code`, `feature`, `replacement`, `removeAfter`) instead of hard-breaking existing plugins.

### 2. Explicit Capability Negotiation

- Standard capabilities (`STANDARD_CAPABILITIES` in `@zenshi/plugin-sdk`) cover tools, hooks, session access, provider/router registration, telemetry, UI slots, commands, scheduler, sandbox, seams, and scoped storage.
- `negotiateCapabilities()` validates `capabilities.required` (blocking activation with actionable diagnostics if unsupported) while allowing `capabilities.optional` to degrade gracefully on headless CLI vs Desktop hosts.

### 3. Declarative Schema Migrations

- Plugins storing declarative config files register deterministic versioned steps via `SchemaMigrationRegistry` and `migrateDeclarativeConfig()` so older user configs automatically migrate forward with zero data loss.

### 4. Fault Isolation, Circuit Breakers & Automatic Quarantine Rollback

- `executeGuarded()` wraps plugin calls with per-plugin timeouts (`DEFAULT_PLUGIN_TIMEOUT_MS`), `PluginCircuitBreaker` state tracking, and `QuarantineManager` health records.
- Repeated faults trip the breaker, quarantine the misbehaving plugin version, and roll back cleanly to the last verified `PluginVersionSnapshot` without crashing the host agent session.
