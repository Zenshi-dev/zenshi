/**
 * `@zenshi/desktop` — Electron shell primitives, single-bus typed IPC contracts,
 * isolated WebContentsView plugin host, sidecar supervision, and renderer client.
 */

export const DESKTOP_PACKAGE_NAME = "@zenshi/desktop" as const;
export const DESKTOP_SHELL_STATUS = "ready" as const;
export const DESKTOP_VERSION = "0.1.0" as const;

export * from "./shared/contracts.js";
export {
  CASCADE_OFFSET_PX,
  clampWindowBoundsToDisplays,
  clampZoomLevel,
  computeCascadeBounds,
  createDefaultWindowState,
  loadWindowState,
  saveWindowState,
  stepZoomLevel,
  type DisplayWorkArea,
  type PersistedWindowState,
  type WindowBounds,
} from "./main/window-state.js";
export {
  encodeJsonRpcRequest,
  JsonRpcLineBuffer,
  killProcessTree,
  parseJsonRpcFrame,
  resolveDefaultCliBinPath,
  SidecarSupervisor,
  type ParsedSidecarFrame,
  type SidecarJsonRpcNotification,
  type SidecarJsonRpcRequest,
  type SidecarJsonRpcResponse,
  type SidecarSpawnFn,
  type SidecarSupervisorOptions,
} from "./main/sidecar.js";
export {
  TerminalManager,
  type TerminalManagerOptions,
} from "./main/terminal-manager.js";
export {
  createDefaultRoutingConfig,
  createDefaultSettings,
  DEFAULT_SLASH_COMMANDS,
  mergeProjectSettings,
  WorkspaceService,
  type WorkspaceServiceOptions,
} from "./main/workspace-service.js";
export {
  buildBridgeHostHtml,
  buildPluginViewUrls,
  PluginViewHostError,
  PluginViewHostManager,
  sanitizePluginPartition,
  type PluginViewAdapterFactory,
  type PluginViewAdapterHandle,
  type PluginViewDocumentEntry,
  type PluginViewHostOptions,
} from "./main/plugin-views.js";
export {
  DesktopIpcBus,
  validateSenderFrameUrl,
  type EventTargetSink,
  type RpcHandlerFn,
  type RpcHandlerRegistry,
  type SenderValidationResult,
  type SingleBusOptions,
} from "./main/ipc-bus.js";
export {
  AppUpdaterService,
  channelManifestFilename,
  compareSemver,
  computeSha256Hex,
  computeSha512Base64,
  DEFAULT_UPDATE_FEED_BASE_URL,
  exportDiagnosticsBundle,
  HotSidecarRuntimeManager,
  parseUpdateManifestYaml,
  redactDiagnosticText,
  resolveChannelFeedUrl,
  UpdaterSecurityError,
  VALID_UPDATE_CHANNELS,
  verifyEd25519Signature,
  verifySha256Hex,
  verifySha512Base64,
  type AppUpdaterServiceOptions,
  type DiagnosticsExportInput,
  type HotRuntimeStageInput,
  type HotSidecarRuntimeOptions,
  type UpdaterFetchFn,
  type UpdaterFetchResponse,
} from "./main/updater.js";
export {
  createDesktopClient,
  getDesktopClient,
  ZenshiDesktopClient,
  type DesktopAnyEventListener,
  type DesktopEventListener,
} from "./renderer/lib/client.js";
