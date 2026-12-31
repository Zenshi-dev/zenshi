/**
 * `@zenshi/plugin-sdk` — Frozen versioned public ABI facade for Zenshi plugins and extensions.
 *
 * External plugins MUST import only `@zenshi/plugin-sdk` (and `@zenshi/plugin-sdk/test-kit`
 * in unit tests) rather than internal workspace packages.
 */

export {
  PLUGIN_SDK_API_VERSION,
  STANDARD_CAPABILITIES,
  SUPPORTED_API_VERSIONS,
  type ApiVersionString,
  type CapabilityId,
  type StandardCapability,
  type SupportedApiVersion,
} from "./version.js";

export {
  createEffectScope,
  isDisposable,
  toDisposable,
  type Disposable,
  type DisposeFn,
  type EffectScope,
} from "./disposable.js";

export {
  defineSeam,
  isSeamToken,
  type SeamToken,
} from "./seam.js";

export {
  validatePluginManifest,
  type ContributionEntry,
  type DeclarativeContributionRef,
  type FailurePolicy,
  type IsolationTier,
  type ZenshiPluginManifest,
  type ManifestValidationError,
  type ManifestValidationErrorCode,
  type ManifestValidationResult,
  type PluginCapabilitiesDecl,
  type PluginContributes,
  type PluginEngines,
  type PluginIntegrity,
  type PluginIsolationDecl,
  type PluginKind,
  type PluginManifestHeader,
  type PluginPermissionsDecl,
  type ValidateManifestOptions,
} from "./manifest.js";

export {
  definePlugin,
  normalizePluginExport,
  type LogLevel,
  type PluginActivateFn,
  type PluginActivateReturn,
  type PluginCapabilitiesFacade,
  type PluginCommandContext,
  type PluginCommandDefinition,
  type PluginCommandResult,
  type PluginComposerActionDefinition,
  type PluginComposerActionSnapshot,
  type PluginComposerDraftSnapshot,
  type PluginComposerEditDirective,
  type PluginConfigChangeListener,
  type PluginConfigFacade,
  type PluginContext,
  type PluginDefinition,
  type PluginHookEvent,
  type PluginHookHandler,
  type PluginHookPayload,
  type PluginHookResult,
  type PluginJsonSchema,
  type PluginLlmCompleteOptions,
  type PluginLlmCompleteResult,
  type PluginLlmFacade,
  type PluginLogger,
  type PluginModuleExport,
  type PluginProviderInfo,
  type PluginProvidersChangeListener,
  type PluginProvidersFacade,
  type PluginRoutingGroupInfo,
  type PluginSettingsField,
  type PluginSettingsPageDefinition,
  type PluginSettingsPageSnapshot,
  type PluginSettingsProviderColumn,
  type PluginSettingsSelectOption,
  type PluginSessionCompactOptions,
  type PluginSessionCompactResult,
  type PluginSessionFacade,
  type PluginSessionSendMessageResult,
  type PluginStorage,
  type PluginToolDefinition,
  type PluginToolExecutionContext,
  type PluginToolResult,
  type PluginUiFacade,
  type RequestAfterErrorHookData,
  type RequestBeforeSendHookData,
  type SeamConsumerHandler,
} from "./context.js";

export {
  SchemaMigrationRegistry,
  createMigrationRegistry,
  migrateDeclarativeConfig,
  registerDeclarativeMigration,
  type DeclarativeDocument,
  type MigrateDeclarativeOptions,
  type MigrateDeclarativeResult,
  type MigrationError,
  type MigrationErrorCode,
  type MigrationStatus,
  type SchemaMigrationContext,
  type SchemaMigrationStep,
} from "./migration.js";

export {
  assertCleanDispose,
  createMockPluginHost,
  type AssertCleanDisposeOptions,
  type MockHostActiveCounts,
  type MockLogEntry,
  type MockPluginHost,
  type MockPluginHostOptions,
  type MountMockPluginOptions,
  type MountedMockPlugin,
} from "./test-kit.js";
