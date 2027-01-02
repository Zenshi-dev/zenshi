---
name: zenshi-development
description: Zenshi plugin SDK, examples, testing and distribution.
invoke: auto
slash: false
allowedTools:
  - read
metadata:
  category: extensibility
  icon: puzzle
---

# Zenshi plugin development

Use this read-only guide for questions about Zenshi plugins, extensions, SDK APIs, and local or registry distribution. Explain the workflow or review the user's files. Do not create files, run commands, load plugin code, install, sign, publish, or change permissions. For hands-on authoring, offer the explicit `/plugin` command and wait for the user to invoke it.

## Choose a starting point

- To reuse instructions, put `<name>/SKILL.md` under `.zenshi/skills` or `.agents/skills`. A standalone skill needs no plugin entry. See `docs/SKILLS-GUIDE.md` in the source tree.
- For a plugin, place `zenshi-plugin.json` in `.zenshi/plugins/<id>/` for one project or `~/.zenshi/plugins/<id>/` for the user. Choose `declarative` for contributed resources, `code` for an entry module, or `hybrid` for both. Declare only required capabilities and permissions. Respect workspace trust and host approval. Use `/reload` after approved local changes.
- For a command and an offline test, read `references/command.md` beside this guide. For a tool, use `ctx.registerTool` with a name, description, input schema and `execute` returning `{ content }`. For UI, check host capabilities before using optional surfaces. Release timers and other owned resources via `ctx.onDispose`.
- For request hooks, configuration, settings pages and packaging, consult `docs/PLUGIN-DEVELOPMENT.md` in the source tree. Match the installed version. Check `packages/plugin-sdk/src/index.ts` for public exports, `manifest.ts` for validation and `context.ts` for callback signatures. Import only `@zenshi/plugin-sdk` in plugin code.

## Review and delivery

Validate the manifest with `validatePluginManifest`. Check the declared entry exists in the distributed directory, all runtime imports resolve, and the engine range fits the host. Exercise activation, optional capability fallback, reload and disposal with `createMockPluginHost`. Keep private keys and credentials out of fixtures and packages.

Local use needs no upload. For a registry release, check the registry's requirements for the `.lpkg` archive, SHA-256 digest and Ed25519 signature. Verify the installed version and integrity against `plugins.lock.json`. Treat signing, publishing and installation as separate user decisions.
