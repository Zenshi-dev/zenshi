---
name: plugin-dev
description: Scaffold, validate, and package Zenshi plugins.
invoke: user-only
slash: true
allowedTools:
  - read
  - write
  - edit
  - bash
metadata:
  icon: puzzle
  category: extensibility
  command: plugin
---

# `/plugin` — Zenshi Plugin Authoring, Validation & Packaging

`plugin-dev` is `user-only` because creating, linking, or publishing plugins touches extension permissions and host runtime boundaries.

## Public ABI Discipline (`@zenshi/plugin-sdk`)
- External plugins MUST depend ONLY on the versioned public facade `@zenshi/plugin-sdk` (`apiVersion: "1.0"`).
- Never import internal workspace packages (`@zenshi/core`, `@zenshi/ai`, `@zenshi/session`) from a third-party plugin.
- Register every side effect, listener, timer, command, tool, or seam provider via `ctx.onDispose(...)` so unloading executes clean LIFO teardown with zero leaks.

## Standard Plugin Directory Layout
```text
<plugin-dir>/
├── zenshi-plugin.json   # Required manifest (schemaVersion: 1, apiVersion: "1.0")
├── src/index.ts          # Entry module using definePlugin((ctx) => { ... })
├── hooks.json            # Optional lifecycle hooks (must live at plugin root)
├── skills/<name>/SKILL.md
├── rules/*.md
├── themes/*.jsonc
└── README.md             # Human documentation only (not injected into model prompt)
```

## Manifest Essentials (`zenshi-plugin.json`)
Include `schemaVersion: 1`, `id`, `name`, `version`, `apiVersion: "1.0"`, `engines.zenshi`, `kind` (`"declarative" | "code" | "hybrid"`), `entry`, `capabilities` (`required` and `optional`), `permissions`, and `contributes`. Validate every manifest with `validatePluginManifest()`.

## Dual-Track Workflow
1. **Local Zero-Upload Development**: Place plugins under `.zenshi/plugins/<dir>/` (workspace) or `~/.zenshi/plugins/<dir>/` (global), test against `createMockPluginHost()` from `@zenshi/plugin-sdk`, and iterate via hot `/reload`.
2. **Registry Packaging**: Generate deterministic SHA-256 checksums and Ed25519 signatures, pin versions in `plugins.lock.json`, and run unit + compatibility tests before publishing to a Zenshi registry endpoint.
