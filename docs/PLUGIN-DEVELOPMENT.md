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

Use `zenshi-plugin.json` for a new directory plugin. The desktop installer, development links, CLI imports and runtime use it directly. You only need this manifest and the files it references. Keep `id` stable across updates. It identifies the plugin in the catalog, settings and runtime, even when the display `name` changes.

The host checks `zenshi-plugin.json` with `validatePluginManifest()`. If it is absent, the host checks `plugin.json` and then `package.json` for legacy plugins. An invalid higher-priority manifest stops discovery for that directory. Legacy plugins can specify `id`, `name`, `version` and `entry` or `main`. Without an explicit entry the host looks for an `index` file (`.ts`, `.mts`, `.mjs`, `.js`, `.cjs`). Legacy directories without executable code remain catalog entries. Entry files must resolve inside the plugin directory, including through symlinks. The same workspace trust gate applies to legacy code.

For legacy manifests without `id`, Zenshi derives `local.<slug>` from the name or directory. The default mixed `bundles` and `skills` folders skip ordinary package-only children. Install or link a package-only plugin directly to run it. A desktop development link replaces the active copy for the same ID. The previous managed copy is moved to `extensions/replaced-plugins`.

Example SDK manifest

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

#### Composer actions and session snapshots

- On a pinned action, `settingsActionId: "prefs"` opens the same plugin's `prefs` action even if its label is `Options`. `hideMenuWhenPinned: true` hides the duplicate `+` entry by default. User choices take precedence, and unpinning restores the entry.
- The host synchronizes the session's text, selection and version before `onTrigger(draft)`. `ctx.ui.draft.get()` returns the last accepted snapshot. Before the first sync it returns an empty placeholder with `synced: false`. A real empty draft has `synced: true`, even at version `0`.
- `ctx.ui.draft.watch(listener)` observes the first sync, subsequent version or selection changes, and successful host draft edits and undo. It does not replay on subscription or stream keystrokes. Repeating the same snapshot does not notify again. Older versions and conflicting text at the same version are ignored. Dispose the subscription to stop listening.
- For asynchronous edits, return `expectedSessionId: draft.sessionId` and `expectedVersion: draft.version` with the edit directive. `ctx.session.getInfo()` and `ctx.session.getMessages()` read only the current session. A supplied ID must match `getInfo()`'s `id`, otherwise the results are `undefined` and `[]`, respectively.

#### Declarative sidebar actions

Use `ctx.ui.registerSlot` with `sidebar.navigation` (primary destinations), `sidebar.footer` (above Settings), `sidebar.project.actions` (project menu), or `sidebar.session.actions` (conversation menu). Give every slot a distinct ID. The host renders plain labels, tooltips, and built-in icons such as `book`, `search`, `terminal`, or `sparkles`. Unknown icons use a plug. Entries sort by ascending `order` (falling back to `priority`, then zero). Users can collapse each group, hide or restore entries, and change their order locally.

```ts
const ui = ctx.ui;
if (!ui) return;
ui.registerComposerAction({
  id: "inspect", label: "Inspect", placement: "sidebar",
  onTrigger({ sidebar }) {
    if (!sidebar) return;
    const notice = sidebar.slot === "sidebar.session.actions" ? sidebar.sessionId
      : sidebar.slot === "sidebar.project.actions" ? sidebar.projectId : "Ready";
    return { action: "noop", notice };
  },
});
for (const slot of ["sidebar.navigation", "sidebar.footer", "sidebar.project.actions", "sidebar.session.actions"] as const) {
  ui.registerSlot({ id: `inspect-${slot}`, slot, kind: "button", label: "Inspect",
    tooltip: "Inspect selection", icon: "search", order: 10, actionId: "inspect" });
}
```

`placement: "sidebar"` keeps the action out of the composer. A slot may also reuse a regular action from the same plugin. Sidebar triggers carry an empty, unsynchronized draft with `sidebar.slot` and the qualified `sidebar.slotId`. Project and session menus include the clicked row's `projectId` and `cwd`. Session menus add `sessionId` (the bound session ID for the active chat, the desktop row ID otherwise). Use this explicit context. Sidebar actions support notices, toasts, and sandboxed panels. They do not apply draft edits or send prompts. Panels use the existing sandbox bridge and have no editor access. Sidebar entries cannot supply DOM or HTML.

With no active chat, discovery uses global installs and explicitly configured absolute plugin directories. Other conversations and projects outside the active workspace use this isolated host, with no session bindings. Workspace-only registrations stay with the active chat and its matching project root. Disabling the plugin removes its entries and invalidates pending actions.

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

---

## Part 4: Per-Provider Hooks, Persistent Storage, Live Config & Settings Pages

Plugins targeting Zenshi `v0.1.9+` have first-class access to 5 host APIs on `PluginContext`:

| API | Purpose |
| --- | --- |
| `ctx.providers` | `list()`, `get(id)` and `onChange(cb)` expose endpoint `id`, `name`, optional `providerLabel`, `model`, `protocol`, `baseUrl`, `enabled` and optional routing metadata such as `groupIds`. |
| `ctx.storage` | Disk-backed per-plugin KV storage (`~/.zenshi/plugin-storage/kv/<pluginId>.json`) surviving app restarts and `/reload`. |
| `ctx.config` | Disk-backed live plugin configuration (`~/.zenshi/plugin-storage/config/<pluginId>.json`) with `get()`, `set()`, and real-time `ctx.config.onChange((next, prev) => ...)` notifications (plus `config:changed` hook). |
| `ctx.registerSettingsPage(page)` | Register a standalone plugin settings page rendered inside **Plugins → [Plugin] → Settings**. Supports declarative fields (`boolean`, `string`, `number`, `select`, `multi-select`, and searchable per-provider `provider-table`) or a custom sandboxed `html` page with `window.zenshiPlugin`. |
| `ctx.registerHook("request:beforeSend", fn)` | Inspect or rewrite final wire `body`, `headers`, or `url` (or return `{ cancel: true, reason }`) after provider selection and protocol encoding on every request attempt and failover hop. |
| `ctx.registerHook("request:afterError", fn)` | Inspect upstream request failures and return `{ action: "retry" \| "abort" \| "default", delayMs?, compactFirst?, reason? }` under host retry safety caps. |
| `ctx.session.compact(opts?)` | Trigger host-guarded session compaction with re-entrancy locking, 5s manual cooldown, 30s timeout, and fault quarantine so plugins cannot hang or crash the host. |

In settings pages and standalone panels, `await window.zenshiPlugin.getProviders()` returns the same endpoint and provider display fields. `name` is the endpoint label or its ID. `providerLabel` is the trimmed user-defined provider name and is omitted when blank. Use `providerLabel ?? name` for display and `id` for saved rules. Provider snapshots exclude API keys, custom headers and proxy settings.

### Complete Example: Per-Provider Request Customization

```ts
import { definePlugin } from "@zenshi/plugin-sdk";

interface ProviderRule {
  enabled?: boolean;
  clientTag?: string;
  version?: string;
}

export default definePlugin({
  id: "per-provider-headers",
  apiVersion: "1.0",
  activate(ctx) {
    let rules = ctx.config.get<Record<string, ProviderRule>>("providers") ?? {};

    // 1. Live config updates take effect immediately without restarting Zenshi
    ctx.config.onChange((next) => {
      rules = (next["providers"] as Record<string, ProviderRule>) ?? {};
    });

    // 2. React when the user adds or edits providers in Settings -> Models
    ctx.providers.onChange((providers) => {
      ctx.logger.info(`Synced ${providers.length} configured provider(s)`);
    });

    // 3. Register a standalone per-provider settings table in Desktop Plugins UI
    ctx.registerSettingsPage({
      title: "Per-Provider Request Rules",
      description: "Enable custom request headers only for the providers you select.",
      fields: [
        {
          key: "providers",
          label: "Configured Providers",
          type: "provider-table",
          columns: [
            { key: "enabled", label: "Enabled", type: "boolean", defaultValue: false },
            {
              key: "clientTag",
              label: "Profile",
              type: "select",
              defaultValue: "default",
              options: [
                { value: "default", label: "Default" },
                { value: "custom", label: "Custom" },
              ],
            },
            { key: "version", label: "Version", type: "string", placeholder: "1.0.0" },
          ],
        },
      ],
    });

    // 4. Modify outgoing requests only for enabled providers
    ctx.registerHook("request:beforeSend", async ({ data }) => {
      const providerId = String(data["providerId"] ?? "");
      const rule = rules[providerId];
      if (!rule?.enabled) return;

      await ctx.storage.set(`lastUsed:${providerId}`, Date.now());
      return {
        headers: {
          "X-Client-Profile": rule.clientTag ?? "custom",
          ...(rule.version ? { "X-Client-Version": rule.version } : {}),
        },
      };
    });
  },
});
```
