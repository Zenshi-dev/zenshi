/**
 * `@zenshi/plugin-host` — Self-developed Micro-Seam Kernel, Multi-Version Compat Shims,
 * Fault Isolation & Quarantine/Rollback, Dual-Distribution Loader (Local + Verified Registry),
 * and Safe Declarative `zenshi.patch.yml` Loader.
 */

import { PLUGIN_SDK_API_VERSION } from "@zenshi/plugin-sdk";

export const PLUGIN_HOST_SUPPORTED_API_VERSION = PLUGIN_SDK_API_VERSION;
export const PLUGIN_HOST_STATUS = "ready" as const;

export {
  HostEffectScope,
  type HostEffectScopeOptions,
} from "./effects.js";

export {
  SeamAlreadyProvidedError,
  SeamCycleError,
  SeamRegistry,
  type SeamGraphEdge,
  type SeamRegistryOptions,
} from "./seam.js";

export {
  checkApiVersionCompat,
  compareSemVer,
  createV1CompatAdapter,
  evaluatePluginCompatibility,
  negotiateCapabilities,
  parseSemVer,
  satisfiesSemVerRange,
  type ApiVersionCompatResult,
  type CapabilityNegotiationResult,
  type DeprecationNotice,
  type HostCompatibilityEnvironment,
  type ParsedSemVer,
  type PluginCompatibilityReport,
  type V1CompatAdapterOptions,
  type VersionExemptionRecord,
} from "./compat.js";

export {
  QuarantineManager,
  type PluginFaultRecord,
  type PluginHealthRecord,
  type PluginHealthState,
  type PluginVersionSnapshot,
  type QuarantineManagerOptions,
  type RollbackResult,
} from "./quarantine.js";

export {
  DEFAULT_PLUGIN_TIMEOUT_MS,
  PluginCircuitBreaker,
  PluginQuarantinedError,
  PluginTimeoutError,
  executeGuarded,
  type CircuitState,
  type GuardedExecutionOptions,
  type GuardedExecutionResult,
} from "./isolation.js";

export {
  MicroSeamKernel,
  PluginContextInvalidatedError,
  type HookDispatchReport,
  type KernelLogEntry,
  type KernelMetrics,
  type MicroSeamKernelOptions,
  type MountPluginOptions,
  type MountedPluginInfo,
} from "./kernel.js";

export {
  createEmptyLockfile,
  parseLockfile,
  readLockfile,
  serializeLockfile,
  upsertLockedPlugin,
  writeLockfile,
  type LockedPluginEntry,
  type LockedPluginSource,
  type PluginsLockfile,
} from "./lockfile.js";

export {
  PluginRegistryClient,
  RegistrySecurityError,
  canonicalizeRevocationPayload,
  computeSha256,
  findRevocationMatch,
  formatSha256Integrity,
  generateEd25519KeyPair,
  signPayloadEd25519,
  signRevocationList,
  verifyPayloadEd25519,
  verifyRevocationListSignature,
  verifySha256,
  type DownloadVerifyOptions,
  type Ed25519KeyPair,
  type InstallFromRegistryOptions,
  type InstalledRegistryArtifact,
  type PluginRegistryClientOptions,
  type PublishPluginRequest,
  type PublishPluginResponse,
  type RegistryPluginSummary,
  type RegistrySearchQuery,
  type RegistrySearchResponse,
  type RegistrySecurityErrorCode,
  type RegistryVersionInfo,
  type RegistryVersionsResponse,
  type RevocationEntry,
  type SignedRevocationList,
  type VerifiedDownloadArtifact,
} from "./registry-client.js";

export { findPluginBundleEntries, findPluginManifest, readPluginDirectory, type PluginDirectory } from "./plugin-directory.js";

export {
  FORBIDDEN_INTERNAL_PACKAGES,
  ForbiddenImportError,
  discoverLocalPlugins,
  loadLocalPluginModule,
  scanForbiddenImports,
  type DiscoveredPluginCandidate,
  type DiscoveryIssue,
  type ForbiddenImportMatch,
  type LoadedModuleResult,
  type LocalDiscoveryOptions,
  type LocalDiscoveryReport,
  type LocalDiscoverySource,
} from "./local-loader.js";

export {
  UnsafeYamlTagError,
  YamlParseError,
  parseSafeYaml,
  type SafeYamlParseOptions,
} from "./yaml-parser.js";

export {
  PATCH_LAYER_ORDER,
  dumpConfig,
  evaluatePatchWhen,
  formatConfigDump,
  loadPatchFiles,
  loadPatchLayers,
  type ConfigDumpEntry,
  type ConfigProvenance,
  type PatchDirective,
  type PatchDirectiveTarget,
  type PatchEvalEnvironment,
  type PatchInsertDirective,
  type PatchLayerInput,
  type PatchLayerName,
  type PatchWhenCondition,
  type ResolvedPatchConfig,
  type ResolvedPluginPatchState,
  type SkippedPatchDiagnostic,
} from "./patch-loader.js";

export {
  ZenshiPluginHost,
  type ZenshiPluginHostOptions,
  type LoadLocalSummary,
} from "./loader.js";
