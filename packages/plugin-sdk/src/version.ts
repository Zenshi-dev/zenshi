/**
 * Frozen versioned ABI constants and standard capability identifiers for Zenshi plugins.
 */

export const PLUGIN_SDK_API_VERSION = "1.0" as const;

export const SUPPORTED_API_VERSIONS = ["1.0"] as const;

export type ApiVersionString = `${number}.${number}`;

export type SupportedApiVersion = (typeof SUPPORTED_API_VERSIONS)[number];

export const STANDARD_CAPABILITIES = [
  "tools.register",
  "tools.exposure.deferred",
  "hooks.beforeToolCall",
  "hooks.afterToolCall",
  "hooks.contextTransform",
  "session.read",
  "session.appendCustomEntry",
  "session.compactionHook",
  "ai.provider.register",
  "ai.router.strategy",
  "router.telemetry",
  "ui.dialogs",
  "ui.statusBar",
  "ui.auxPane",
  "commands.register",
  "scheduler.register",
  "sandbox.worktree",
  "seams.provide",
  "seams.consume",
  "storage.scoped",
] as const;

export type StandardCapability = (typeof STANDARD_CAPABILITIES)[number];

export type CapabilityId = StandardCapability | (string & {});
