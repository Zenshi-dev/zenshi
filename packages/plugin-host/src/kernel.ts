/**
 * Micro-Seam Plugin Kernel (`MicroSeamKernel`).
 *
 * Composes `HostEffectScope`, `SeamRegistry`, compatibility negotiation,
 * `compat/v1` adapters, fault isolation, quarantine, and rollback into a clean
 * zero-leak plugin runtime container.
 */

import fs from "node:fs";
import path from "node:path";
import {
  PLUGIN_SDK_API_VERSION,
  STANDARD_CAPABILITIES,
  SUPPORTED_API_VERSIONS,
  isDisposable,
  normalizePluginExport,
  type ApiVersionString,
  type CapabilityId,
  type Disposable,
  type DisposeFn,
  type FailurePolicy,
  type ZenshiPluginManifest,
  type LogLevel,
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
  type PluginHookEvent,
  type PluginHookHandler,
  type PluginHookResult,
  type PluginLlmCompleteOptions,
  type PluginLlmCompleteResult,
  type PluginLlmFacade,
  type PluginLogger,
  type PluginMascotDefinition,
  type PluginMascotSnapshot,
  type PluginModuleExport,
  type PluginPanelOpenOptions,
  type PluginProviderInfo,
  type PluginProvidersChangeListener,
  type PluginProvidersFacade,
  type PluginRoutingGroupInfo,
  type PluginRpcCallResult,
  type PluginRpcFacade,
  type PluginRpcHandler,
  type PluginSessionCompactOptions,
  type PluginSessionCompactResult,
  type PluginSessionCreateOptions,
  type PluginSessionCreateResult,
  type PluginSessionFacade,
  type PluginSessionInfo,
  type PluginSessionMessageSnapshot,
  type PluginSessionSendMessageResult,
  type PluginSettingsPageDefinition,
  type PluginSettingsPageSnapshot,
  type PluginStorage,
  type PluginSubagentInfo,
  type PluginToolDefinition,
  type PluginToolExecutionContext,
  type PluginToolResult,
  type PluginUiDraftApplyResult,
  type PluginUiDraftChangeListener,
  type PluginUiFacade,
  type PluginUiSlotDefinition,
  type PluginUiSlotLocation,
  type PluginUiSlotSnapshot,
  type PluginUiToastDescriptor,
  type PluginUiToastSnapshot,
  type SeamConsumerHandler,
  type SeamToken,
} from "@zenshi/plugin-sdk";
import {
  createV1CompatAdapter,
  evaluatePluginCompatibility,
  type DeprecationNotice,
  type PluginCompatibilityReport,
  type VersionExemptionRecord,
} from "./compat.js";
import { HostEffectScope } from "./effects.js";
import {
  DEFAULT_PLUGIN_TIMEOUT_MS,
  PluginQuarantinedError,
  executeGuarded,
} from "./isolation.js";
import {
  QuarantineManager,
  type PluginHealthRecord,
  type PluginVersionSnapshot,
  type RollbackResult,
} from "./quarantine.js";
import { SeamRegistry } from "./seam.js";

export class PluginContextInvalidatedError extends Error {
  readonly code = "PLUGIN_CONTEXT_INVALIDATED" as const;
  readonly pluginId: string;

  constructor(pluginId: string) {
    super(`PluginContext for "${pluginId}" has been invalidated and can no longer mutate host state.`);
    this.name = "PluginContextInvalidatedError";
    this.pluginId = pluginId;
  }
}

export interface KernelLogEntry {
  readonly pluginId: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly timestamp: number;
}

export interface MicroSeamKernelOptions {
  readonly hostVersion?: string;
  readonly hostApiVersion?: ApiVersionString;
  readonly supportedApiVersions?: readonly ApiVersionString[];
  readonly capabilities?: readonly CapabilityId[];
  readonly defaultTimeoutMs?: number;
  readonly maxConsecutiveFailures?: number;
  readonly versionExemptions?: Readonly<Record<string, VersionExemptionRecord>>;
  /** Optional directory for disk-backed plugin KV storage (`kv/`) and live plugin configs (`config/`). */
  readonly storageDir?: string;
  /** Optional initial configured model providers exposed safely via `ctx.providers`. */
  readonly initialProviders?: readonly PluginProviderInfo[];
  /** Optional initial routing groups exposed via `ctx.providers.listGroups()`. */
  readonly initialGroups?: readonly PluginRoutingGroupInfo[];
  /** Optional host-guarded session compaction handler exposed via `ctx.session.compact()`. */
  readonly compactSession?: (
    options?: PluginSessionCompactOptions,
  ) => Promise<PluginSessionCompactResult>;
  /** Optional cooldown (ms) between plugin-initiated `session.create()` calls (default: 500ms). */
  readonly sessionCreateCooldownMs?: number;
  readonly onDeprecation?: (notice: DeprecationNotice) => void;
  readonly onLog?: (entry: KernelLogEntry) => void;
}

export interface MountPluginOptions {
  readonly pluginId?: string;
  readonly manifest?: ZenshiPluginManifest;
  readonly version?: string;
  readonly entryPath?: string;
  readonly timeoutMs?: number;
  readonly failurePolicy?: FailurePolicy;
  /** Record this mount as last-known-good upon successful activation. Defaults to true. */
  readonly recordKnownGood?: boolean;
}

export interface MountedPluginInfo {
  readonly pluginId: string;
  readonly version: string;
  readonly apiVersion: ApiVersionString;
  readonly adapter: "native" | "compat/v1";
  readonly mountedAt: number;
  readonly manifest?: ZenshiPluginManifest;
  readonly compatibility?: PluginCompatibilityReport;
}

export interface KernelMetrics {
  readonly activePlugins: number;
  readonly tools: number;
  readonly commands: number;
  readonly hooks: number;
  readonly seams: number;
  readonly seamConsumers: number;
  readonly pendingDisposers: number;
}

export interface HookDispatchReport {
  readonly event: string;
  readonly cancelled: boolean;
  readonly cancelReason?: string;
  readonly results: readonly PluginHookResult[];
  readonly faults: readonly { readonly pluginId: string; readonly error: string }[];
}

interface HookRegistration {
  readonly pluginId: string;
  readonly handler: PluginHookHandler;
  readonly timeoutMs: number;
  readonly failurePolicy: FailurePolicy;
}

interface MountedPluginRecord {
  readonly pluginId: string;
  readonly version: string;
  readonly apiVersion: ApiVersionString;
  readonly adapter: "native" | "compat/v1";
  readonly mountedAt: number;
  readonly scope: HostEffectScope;
  readonly pluginExport: PluginModuleExport;
  readonly timeoutMs: number;
  readonly failurePolicy: FailurePolicy;
  readonly manifest?: ZenshiPluginManifest;
  readonly entryPath?: string;
  readonly compatibility?: PluginCompatibilityReport;
}

function sanitizePluginStorageKey(pluginId: string): string {
  const cleaned = pluginId.trim().replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  return cleaned.length > 0 ? cleaned : "default";
}

function readJsonRecordSafe(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Corrupted JSON file falls back cleanly to empty object
  }
  return {};
}

function writeJsonRecordAtomic(filePath: string, data: Readonly<Record<string, unknown>>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

function createScopedPluginStorage(
  bucket: Map<string, unknown>,
  persistPath?: string,
): PluginStorage {
  const flush = (): void => {
    if (!persistPath) return;
    try {
      writeJsonRecordAtomic(persistPath, Object.fromEntries(bucket.entries()));
    } catch {
      // Non-fatal: keep in-memory state consistent if filesystem is read-only
    }
  };
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return bucket.get(key) as T | undefined;
    },
    async set<T = unknown>(key: string, value: T): Promise<void> {
      bucket.set(key, value);
      flush();
    },
    async delete(key: string): Promise<boolean> {
      const removed = bucket.delete(key);
      if (removed) flush();
      return removed;
    },
    async keys(): Promise<readonly string[]> {
      return Array.from(bucket.keys());
    },
    async clear(): Promise<void> {
      bucket.clear();
      flush();
    },
  };
}

/**
 * Self-developed micro-seam kernel managing plugin scopes, LIFO cleanup, reactive seam
 * dependency cascades, capability negotiation, fault isolation, and rollback.
 */
export class MicroSeamKernel {
  readonly hostVersion: string;
  readonly hostApiVersion: ApiVersionString;
  readonly supportedApiVersions: readonly ApiVersionString[];
  readonly defaultTimeoutMs: number;
  readonly seams: SeamRegistry;
  readonly quarantine: QuarantineManager;

  private readonly hostScope: HostEffectScope;
  private readonly capabilities: Set<string>;
  private readonly versionExemptions: Readonly<Record<string, VersionExemptionRecord>>;
  private readonly mounted = new Map<string, MountedPluginRecord>();
  private readonly tools = new Map<
    string,
    { readonly pluginId: string; readonly tool: PluginToolDefinition; readonly timeoutMs: number; readonly failurePolicy: FailurePolicy }
  >();
  private readonly commands = new Map<
    string,
    { readonly pluginId: string; readonly command: PluginCommandDefinition; readonly timeoutMs: number; readonly failurePolicy: FailurePolicy }
  >();
  private readonly hooks = new Map<string, HookRegistration[]>();
  private readonly storages = new Map<string, Map<string, unknown>>();
  private readonly configs = new Map<string, Record<string, unknown>>();
  private readonly configListeners = new Map<
    string,
    Set<PluginConfigChangeListener<Record<string, unknown>>>
  >();
  private readonly settingsPages = new Map<string, PluginSettingsPageSnapshot>();
  private readonly composerActions = new Map<
    string,
    {
      readonly pluginId: string;
      readonly action: PluginComposerActionDefinition;
      readonly timeoutMs: number;
      readonly failurePolicy: FailurePolicy;
    }
  >();
  private readonly uiSlots = new Map<string, PluginUiSlotSnapshot>();
  private readonly mascots = new Map<string, PluginMascotSnapshot>();
  private readonly activeToasts = new Map<string, PluginUiToastSnapshot>();
  private readonly openPanels = new Map<
    string,
    { readonly panelId: string; readonly pluginId: string; readonly options: PluginPanelOpenOptions }
  >();
  private readonly draftWatchers = new Set<PluginUiDraftChangeListener>();
  private readonly draftSnapshots = new Map<string | undefined, PluginComposerDraftSnapshot>();
  private currentDraft: PluginComposerDraftSnapshot = Object.freeze({
    synced: false,
    text: "",
    selectionStart: 0,
    selectionEnd: 0,
    selectedText: "",
    version: 0,
  });
  private readonly draftUndoStacks = new Map<string | undefined, PluginComposerDraftSnapshot[]>();
  private toastSeq = 0;
  private panelSeq = 0;
  private readonly rpcHandlers = new Map<
    string,
    {
      readonly pluginId: string;
      readonly method: string;
      readonly handler: PluginRpcHandler;
      readonly timeoutMs: number;
      readonly failurePolicy: FailurePolicy;
    }
  >();
  private readonly providerListeners = new Set<PluginProvidersChangeListener>();
  private providers: readonly PluginProviderInfo[] = [];
  private routingGroups: readonly PluginRoutingGroupInfo[] = [];
  private sessionCompactor?: (
    options?: PluginSessionCompactOptions,
  ) => Promise<PluginSessionCompactResult>;
  private sessionMessageSender?: (
    text: string,
  ) => Promise<PluginSessionSendMessageResult>;
  private sessionInfoProvider?: (
    sessionId?: string,
  ) => Promise<PluginSessionInfo | undefined> | PluginSessionInfo | undefined;
  private sessionMessagesProvider?: (options?: {
    readonly sessionId?: string;
    readonly limit?: number;
  }) => Promise<readonly PluginSessionMessageSnapshot[]> | readonly PluginSessionMessageSnapshot[];
  private sessionCreator?: (
    options: PluginSessionCreateOptions,
  ) => Promise<PluginSessionCreateResult>;
  private subagentsProvider?: (
    sessionId?: string,
  ) => Promise<readonly PluginSubagentInfo[]> | readonly PluginSubagentInfo[];
  private sessionSteerer?: (
    text: string,
    options?: { readonly sessionId?: string; readonly interrupt?: boolean },
  ) => Promise<PluginSessionSendMessageResult>;
  private llmCompleter?: (
    options: PluginLlmCompleteOptions,
  ) => Promise<PluginLlmCompleteResult>;
  private compactionInFlight = false;
  private sessionCreateInFlight = false;
  private lastPluginCompactionAt = 0;
  private lastPluginSendAt = 0;
  private lastPluginSteerAt = 0;
  private lastPluginSessionCreateAt = 0;
  private lastPluginLlmAt = 0;
  private readonly sessionCreateCooldownMs: number;
  private readonly storageDir?: string;
  private readonly deprecations: DeprecationNotice[] = [];
  private readonly logs: KernelLogEntry[] = [];
  private readonly onDeprecation?: (notice: DeprecationNotice) => void;
  private readonly onLog?: (entry: KernelLogEntry) => void;
  private pluginSeq = 0;

  constructor(options: MicroSeamKernelOptions = {}) {
    this.hostVersion = options.hostVersion ?? "0.2.0";
    this.hostApiVersion = options.hostApiVersion ?? PLUGIN_SDK_API_VERSION;
    this.supportedApiVersions = options.supportedApiVersions ?? SUPPORTED_API_VERSIONS;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS;
    this.sessionCreateCooldownMs = Math.max(0, options.sessionCreateCooldownMs ?? 500);
    this.capabilities = new Set<string>(options.capabilities ?? STANDARD_CAPABILITIES);
    this.versionExemptions = options.versionExemptions ?? {};
    if (options.storageDir) {
      this.storageDir = path.resolve(options.storageDir);
    }
    if (options.initialProviders) {
      this.providers = [...options.initialProviders];
    }
    if (options.initialGroups) {
      this.routingGroups = [...options.initialGroups];
    }
    if (options.compactSession) {
      this.sessionCompactor = options.compactSession;
    }
    if (options.onDeprecation) {
      this.onDeprecation = options.onDeprecation;
    }
    if (options.onLog) {
      this.onLog = options.onLog;
    }

    this.hostScope = new HostEffectScope({ label: "zenshi-host-root" });

    this.quarantine = new QuarantineManager({
      ...(options.maxConsecutiveFailures !== undefined
        ? { maxConsecutiveFailures: options.maxConsecutiveFailures }
        : {}),
      onQuarantine: async (pluginId) => {
        if (this.mounted.has(pluginId)) {
          await this.unmountPlugin(pluginId);
        }
      },
    });

    this.seams = new SeamRegistry({
      onConsumerError: (pluginId, seamId, err) => {
        void this.quarantine.recordFailure(pluginId, `seam.consume(${seamId})`, err, false);
      },
    });
  }

  hasCapability(capability: CapabilityId): boolean {
    return this.capabilities.has(capability);
  }

  listCapabilities(): readonly string[] {
    return Array.from(this.capabilities);
  }

  getDeprecationNotices(): readonly DeprecationNotice[] {
    return [...this.deprecations];
  }

  getLogs(pluginId?: string): readonly KernelLogEntry[] {
    if (!pluginId) {
      return [...this.logs];
    }
    return this.logs.filter((entry) => entry.pluginId === pluginId);
  }

  getPluginHealth(pluginId: string): PluginHealthRecord {
    return this.quarantine.getHealth(pluginId);
  }

  provideHostSeam<T>(seam: SeamToken<T>, impl: T): Disposable {
    return this.seams.provide(seam, impl, this.hostScope, "__host__");
  }

  async replaceHostSeam<T>(seam: SeamToken<T>, impl: T): Promise<void> {
    await this.seams.replaceProvider(seam, impl);
  }

  getSeam<T>(seam: SeamToken<T>): T | undefined {
    return this.seams.get(seam);
  }

  hasPlugin(pluginId: string): boolean {
    return this.mounted.has(pluginId);
  }

  listPlugins(): readonly MountedPluginInfo[] {
    return Array.from(this.mounted.values()).map((rec) => ({
      pluginId: rec.pluginId,
      version: rec.version,
      apiVersion: rec.apiVersion,
      adapter: rec.adapter,
      mountedAt: rec.mountedAt,
      ...(rec.manifest ? { manifest: rec.manifest } : {}),
      ...(rec.compatibility ? { compatibility: rec.compatibility } : {}),
    }));
  }

  listTools(): readonly PluginToolDefinition[] {
    return Array.from(this.tools.values()).map((entry) => entry.tool);
  }

  getTool(name: string): PluginToolDefinition | undefined {
    return this.tools.get(name)?.tool;
  }

  listCommands(): readonly PluginCommandDefinition[] {
    return Array.from(this.commands.values()).map((entry) => entry.command);
  }

  getCommand(name: string): PluginCommandDefinition | undefined {
    return this.commands.get(name)?.command;
  }

  getMetrics(): KernelMetrics {
    let hookCount = 0;
    for (const list of this.hooks.values()) {
      hookCount += list.length;
    }
    let pendingDisposers = 0;
    for (const rec of this.mounted.values()) {
      pendingDisposers += rec.scope.totalSize;
    }
    return {
      activePlugins: this.mounted.size,
      tools: this.tools.size,
      commands: this.commands.size,
      hooks: hookCount,
      seams: this.seams.size,
      seamConsumers: this.seams.subscriptionCount,
      pendingDisposers,
    };
  }

  private createPluginLogger(pluginId: string): PluginLogger {
    const emit = (level: LogLevel, message: string, meta?: Readonly<Record<string, unknown>>): void => {
      const entry: KernelLogEntry = {
        pluginId,
        level,
        message,
        ...(meta !== undefined ? { meta } : {}),
        timestamp: Date.now(),
      };
      this.logs.push(entry);
      this.onLog?.(entry);
    };
    return {
      debug: (msg, meta) => emit("debug", msg, meta),
      info: (msg, meta) => emit("info", msg, meta),
      warn: (msg, meta) => emit("warn", msg, meta),
      error: (msg, meta) => emit("error", msg, meta),
    };
  }

  private getOrCreateStorage(pluginId: string): PluginStorage {
    const safeName = sanitizePluginStorageKey(pluginId);
    const persistPath = this.storageDir
      ? path.join(this.storageDir, "kv", `${safeName}.json`)
      : undefined;
    let bucket = this.storages.get(pluginId);
    if (!bucket) {
      const initial = persistPath ? readJsonRecordSafe(persistPath) : {};
      bucket = new Map<string, unknown>(Object.entries(initial));
      this.storages.set(pluginId, bucket);
    }
    return createScopedPluginStorage(bucket, persistPath);
  }

  private getConfigFilePath(pluginId: string): string | undefined {
    if (!this.storageDir) return undefined;
    return path.join(this.storageDir, "config", `${sanitizePluginStorageKey(pluginId)}.json`);
  }

  getPluginConfig(pluginId: string): Readonly<Record<string, unknown>> {
    let existing = this.configs.get(pluginId);
    if (!existing) {
      const filePath = this.getConfigFilePath(pluginId);
      existing = filePath ? readJsonRecordSafe(filePath) : {};
      this.configs.set(pluginId, existing);
    }
    return Object.freeze({ ...existing });
  }

  async setPluginConfig(
    pluginId: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const prev = { ...this.getPluginConfig(pluginId) };
    const next: Record<string, unknown> = { ...prev, ...patch };
    this.configs.set(pluginId, next);
    const filePath = this.getConfigFilePath(pluginId);
    if (filePath) {
      try {
        writeJsonRecordAtomic(filePath, next);
      } catch {
        // Non-fatal if storage directory is read-only
      }
    }
    const frozenNext = Object.freeze({ ...next });
    const frozenPrev = Object.freeze({ ...prev });
    const listeners = this.configListeners.get(pluginId);
    if (listeners) {
      for (const listener of Array.from(listeners)) {
        try {
          listener(frozenNext, frozenPrev);
        } catch (err) {
          void this.quarantine.recordFailure(pluginId, "config.onChange", err, false);
        }
      }
    }
    await this.emitHook("config:changed", {
      pluginId,
      next: frozenNext,
      prev: frozenPrev,
    });
    return frozenNext;
  }

  listProviders(): readonly PluginProviderInfo[] {
    return [...this.providers];
  }

  listRoutingGroups(): readonly PluginRoutingGroupInfo[] {
    return [...this.routingGroups];
  }

  async updateProviders(
    providers: readonly PluginProviderInfo[],
    groups: readonly PluginRoutingGroupInfo[] = [],
  ): Promise<void> {
    this.providers = [...providers];
    this.routingGroups = [...groups];
    for (const listener of Array.from(this.providerListeners)) {
      try {
        listener([...this.providers], [...this.routingGroups]);
      } catch {
        // Isolate subscriber faults
      }
    }
    await this.emitHook("providers:updated", {
      providers: this.providers,
      groups: this.routingGroups,
    });
  }

  listSettingsPages(): readonly PluginSettingsPageSnapshot[] {
    return Array.from(this.settingsPages.values());
  }

  getSettingsPage(pluginId: string): PluginSettingsPageSnapshot | undefined {
    return this.settingsPages.get(pluginId);
  }

  setSessionCompactor(
    compactor: (
      options?: PluginSessionCompactOptions,
    ) => Promise<PluginSessionCompactResult>,
  ): void {
    this.sessionCompactor = compactor;
  }

  setSessionMessageSender(
    sender: (text: string) => Promise<PluginSessionSendMessageResult>,
  ): void {
    this.sessionMessageSender = sender;
  }

  setSessionInfoProvider(
    provider: (
      sessionId?: string,
    ) => Promise<PluginSessionInfo | undefined> | PluginSessionInfo | undefined,
  ): void {
    this.sessionInfoProvider = provider;
  }

  setSessionMessagesProvider(
    provider: (options?: {
      readonly sessionId?: string;
      readonly limit?: number;
    }) => Promise<readonly PluginSessionMessageSnapshot[]> | readonly PluginSessionMessageSnapshot[],
  ): void {
    this.sessionMessagesProvider = provider;
  }

  setSessionCreator(
    creator: (options: PluginSessionCreateOptions) => Promise<PluginSessionCreateResult>,
  ): void {
    this.sessionCreator = creator;
  }

  setSubagentsProvider(
    provider: (
      sessionId?: string,
    ) => Promise<readonly PluginSubagentInfo[]> | readonly PluginSubagentInfo[],
  ): void {
    this.subagentsProvider = provider;
  }

  setSessionSteerer(
    steerer: (
      text: string,
      options?: { readonly sessionId?: string; readonly interrupt?: boolean },
    ) => Promise<PluginSessionSendMessageResult>,
  ): void {
    this.sessionSteerer = steerer;
  }

  setLlmCompleter(
    completer: (options: PluginLlmCompleteOptions) => Promise<PluginLlmCompleteResult>,
  ): void {
    this.llmCompleter = completer;
  }

  listComposerActions(): readonly PluginComposerActionSnapshot[] {
    return Array.from(this.composerActions.values())
      .map((entry) => ({
        id: `${entry.pluginId}:${entry.action.id}`,
        pluginId: entry.pluginId,
        label: entry.action.label,
        ...(entry.action.tooltip ? { tooltip: entry.action.tooltip } : {}),
        ...(entry.action.panelHtml ? { panelHtml: entry.action.panelHtml } : {}),
        ...(entry.action.icon ? { icon: entry.action.icon } : {}),
        ...(entry.action.placement ? { placement: entry.action.placement } : {}),
        ...(entry.action.defaultPinned !== undefined
          ? { defaultPinned: entry.action.defaultPinned }
          : {}),
        ...(entry.action.settingsActionId ? { settingsActionId: entry.action.settingsActionId } : {}),
        ...(entry.action.hideMenuWhenPinned !== undefined
          ? { hideMenuWhenPinned: entry.action.hideMenuWhenPinned }
          : {}),
        ...(entry.action.shortcut ? { shortcut: entry.action.shortcut } : {}),
        ...(entry.action.order !== undefined ? { order: entry.action.order } : {}),
        ...(entry.action.loadingLabel ? { loadingLabel: entry.action.loadingLabel } : {}),
        ...(entry.action.allowConcurrent !== undefined
          ? { allowConcurrent: entry.action.allowConcurrent }
          : {}),
      }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  listUiSlots(slot?: PluginUiSlotLocation): readonly PluginUiSlotSnapshot[] {
    const items = Array.from(this.uiSlots.values());
    const filtered = slot ? items.filter((item) => item.slot === slot) : items;
    return filtered.sort((a, b) => (a.order ?? a.priority ?? 0) - (b.order ?? b.priority ?? 0));
  }

  listMascots(): readonly PluginMascotSnapshot[] {
    return Array.from(this.mascots.values());
  }

  listActiveToasts(): readonly PluginUiToastSnapshot[] {
    return Array.from(this.activeToasts.values());
  }

  listOpenPanels(): readonly {
    readonly panelId: string;
    readonly pluginId: string;
    readonly options: PluginPanelOpenOptions;
  }[] {
    return Array.from(this.openPanels.values());
  }

  getDraftSnapshot(): PluginComposerDraftSnapshot {
    return this.currentDraft;
  }

  updateDraftSnapshot(
    next: Partial<PluginComposerDraftSnapshot> & { readonly text: string },
  ): PluginComposerDraftSnapshot {
    const accepted = this.acceptDraftSnapshot(next);
    if (accepted) return accepted;
    return this.draftSnapshots.get(next.sessionId ?? this.currentDraft.sessionId) ?? this.currentDraft;
  }

  private acceptDraftSnapshot(
    next: Partial<PluginComposerDraftSnapshot> & { readonly text: string },
  ): PluginComposerDraftSnapshot | undefined {
    const { text } = next;
    const sessionId = next.sessionId ?? this.currentDraft.sessionId;
    const previous = this.draftSnapshots.get(sessionId);
    const previousVersion = previous?.version ?? 0;
    const version = next.version ?? previousVersion + 1;
    // Selection can move without a text revision. Never roll a session's content back.
    if (
      !Number.isSafeInteger(version) ||
      version < previousVersion ||
      (previous && version === previousVersion && text !== previous.text)
    ) {
      return undefined;
    }
    const clamp = (offset: number | undefined, fallback: number) =>
      typeof offset === "number" && Number.isFinite(offset)
        ? Math.max(0, Math.min(text.length, Math.floor(offset)))
        : fallback;
    const selectionStart = clamp(next.selectionStart, text.length);
    const selectionEnd = Math.max(selectionStart, clamp(next.selectionEnd, selectionStart));
    if (
      previous === this.currentDraft &&
      previous.version === version &&
      previous.selectionStart === selectionStart &&
      previous.selectionEnd === selectionEnd
    ) {
      return previous;
    }
    const snapshot = Object.freeze({
      synced: true,
      text,
      selectionStart,
      selectionEnd,
      selectedText: text.slice(selectionStart, selectionEnd),
      ...(sessionId !== undefined ? { sessionId } : {}),
      version,
    });
    this.draftSnapshots.set(sessionId, snapshot);
    this.currentDraft = snapshot;
    for (const watcher of Array.from(this.draftWatchers)) {
      try {
        void Promise.resolve(watcher(snapshot)).catch(() => undefined);
      } catch {
        // Isolate watcher errors.
      }
    }
    return snapshot;
  }

  applyDraftDirective(
    directive: PluginComposerEditDirective,
    pluginId?: string,
  ): PluginUiDraftApplyResult {
    if (directive.toast && pluginId) {
      this.showPluginToast(pluginId, directive.toast);
    }
    if (directive.action === "noop") {
      return {
        applied: false,
        reason: directive.notice ?? "noop",
        draft: this.currentDraft,
      };
    }
    if (directive.action === "openPanel") {
      if (pluginId) {
        this.openPluginPanel(pluginId, {
          ...(directive.panelId ? { panelId: directive.panelId } : {}),
          title: directive.title,
          html: directive.html,
          ...(directive.width !== undefined ? { width: directive.width } : {}),
          ...(directive.height !== undefined ? { height: directive.height } : {}),
          ...(directive.placement ? { placement: directive.placement } : {}),
          ...(directive.closable !== undefined ? { closable: directive.closable } : {}),
        });
      }
      return { applied: true, draft: this.currentDraft };
    }
    if (directive.action === "closePanel") {
      if (pluginId) {
        this.closePluginPanel(pluginId, directive.panelId);
      }
      return { applied: true, draft: this.currentDraft };
    }

    // CAS sessionId / version check
    if (
      directive.expectedSessionId !== undefined &&
      directive.expectedSessionId !== this.currentDraft.sessionId
    ) {
      return {
        applied: false,
        reason: `Draft sessionId mismatch (expected "${directive.expectedSessionId}", actual "${this.currentDraft.sessionId ?? ""}").`,
        draft: this.currentDraft,
      };
    }
    if (
      directive.expectedVersion !== undefined &&
      directive.expectedVersion !== (this.currentDraft.version ?? 0)
    ) {
      return {
        applied: false,
        reason: `Draft version mismatch (expected ${directive.expectedVersion}, actual ${this.currentDraft.version ?? 0}).`,
        draft: this.currentDraft,
      };
    }

    const prev = this.currentDraft;
    const stackKey = prev.sessionId;
    let stack = this.draftUndoStacks.get(stackKey);
    if (!stack) {
      stack = [];
      this.draftUndoStacks.set(stackKey, stack);
    }
    stack.push(prev);
    if (stack.length > 20) {
      stack.shift();
    }

    let nextText = prev.text;
    let nextPos = prev.selectionEnd;
    if (directive.action === "setCursor") {
      nextPos = Math.max(0, Math.min(prev.text.length, directive.cursor));
    } else if (directive.action === "replaceAll") {
      nextText = directive.text;
      nextPos = directive.cursor ?? nextText.length;
    } else if (directive.action === "replaceSelection") {
      nextText = `${prev.text.slice(0, prev.selectionStart)}${directive.text}${prev.text.slice(prev.selectionEnd)}`;
      nextPos = directive.cursor ?? prev.selectionStart + directive.text.length;
    } else if (directive.action === "insert") {
      nextText = `${prev.text.slice(0, prev.selectionEnd)}${directive.text}${prev.text.slice(prev.selectionEnd)}`;
      nextPos = directive.cursor ?? prev.selectionEnd + directive.text.length;
    }
    const clampedPos = Math.max(0, Math.min(nextText.length, nextPos));
    const updated = this.updateDraftSnapshot({
      text: nextText,
      selectionStart: clampedPos,
      selectionEnd: clampedPos,
      selectedText: "",
      ...(prev.sessionId !== undefined ? { sessionId: prev.sessionId } : {}),
      version: (prev.version ?? 0) + 1,
    });
    return { applied: true, draft: updated };
  }

  undoDraftEdit(sessionId?: string): PluginUiDraftApplyResult {
    if (sessionId !== undefined && sessionId !== this.currentDraft.sessionId) {
      return { applied: false, reason: "Draft sessionId mismatch.", draft: this.currentDraft };
    }
    const stack = this.draftUndoStacks.get(this.currentDraft.sessionId);
    if (!stack || stack.length === 0) {
      return { applied: false, reason: "Nothing to undo.", draft: this.currentDraft };
    }
    const previous = stack.pop()!;
    const restored = this.updateDraftSnapshot({
      text: previous.text,
      selectionStart: previous.selectionStart,
      selectionEnd: previous.selectionEnd,
      selectedText: previous.selectedText,
      ...(previous.sessionId !== undefined ? { sessionId: previous.sessionId } : {}),
      version: (this.currentDraft.version ?? 0) + 1,
    });
    return { applied: true, draft: restored };
  }

  private showPluginToast(
    pluginId: string,
    toastOrMessage: PluginUiToastDescriptor | string,
  ): string {
    const desc: PluginUiToastDescriptor =
      typeof toastOrMessage === "string" ? { message: toastOrMessage } : toastOrMessage;
    const id = desc.id?.trim() || `${pluginId}:toast-${++this.toastSeq}`;
    const snapshot: PluginUiToastSnapshot = Object.freeze({
      id,
      pluginId,
      message: desc.message,
      status: desc.status ?? "info",
      ...(desc.durationMs !== undefined ? { durationMs: desc.durationMs } : {}),
      ...(desc.dismissible !== undefined ? { dismissible: desc.dismissible } : {}),
      updatedAt: Date.now(),
    });
    this.activeToasts.set(id, snapshot);
    void this.emitHook("ui:toast", { action: "show", toast: snapshot });
    return id;
  }

  private updatePluginToast(
    pluginId: string,
    id: string,
    patch: Partial<Omit<PluginUiToastDescriptor, "id">>,
  ): boolean {
    const existing = this.activeToasts.get(id);
    if (!existing || existing.pluginId !== pluginId) {
      return false;
    }
    const updated: PluginUiToastSnapshot = Object.freeze({
      ...existing,
      ...(patch.message !== undefined ? { message: patch.message } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
      ...(patch.dismissible !== undefined ? { dismissible: patch.dismissible } : {}),
      updatedAt: Date.now(),
    });
    this.activeToasts.set(id, updated);
    void this.emitHook("ui:toast", { action: "update", toast: updated });
    return true;
  }

  private dismissPluginToast(pluginId: string, id?: string): boolean {
    if (id !== undefined) {
      const existing = this.activeToasts.get(id);
      if (!existing || existing.pluginId !== pluginId) {
        return false;
      }
      this.activeToasts.delete(id);
      void this.emitHook("ui:toast", { action: "dismiss", id, pluginId });
      return true;
    }
    let removed = false;
    for (const [key, toast] of Array.from(this.activeToasts.entries())) {
      if (toast.pluginId === pluginId) {
        this.activeToasts.delete(key);
        void this.emitHook("ui:toast", { action: "dismiss", id: key, pluginId });
        removed = true;
      }
    }
    return removed;
  }

  private openPluginPanel(pluginId: string, options: PluginPanelOpenOptions): string {
    const panelId = options.panelId?.trim() || `${pluginId}:panel-${++this.panelSeq}`;
    const record = { panelId, pluginId, options: Object.freeze({ ...options, panelId }) };
    this.openPanels.set(panelId, record);
    void this.emitHook("ui:panel", { action: "open", panelId, pluginId, options: record.options });
    return panelId;
  }

  private closePluginPanel(pluginId: string, panelId?: string): boolean {
    if (panelId !== undefined) {
      const existing = this.openPanels.get(panelId);
      if (!existing || existing.pluginId !== pluginId) {
        return false;
      }
      this.openPanels.delete(panelId);
      void this.emitHook("ui:panel", { action: "close", panelId, pluginId });
      return true;
    }
    let removed = false;
    for (const [key, panel] of Array.from(this.openPanels.entries())) {
      if (panel.pluginId === pluginId) {
        this.openPanels.delete(key);
        void this.emitHook("ui:panel", { action: "close", panelId: key, pluginId });
        removed = true;
      }
    }
    return removed;
  }

  async invokeComposerAction(
    qualifiedId: string,
    draft: PluginComposerDraftSnapshot,
  ): Promise<PluginComposerEditDirective> {
    const entry = this.composerActions.get(qualifiedId);
    if (!entry || !this.mounted.has(entry.pluginId)) {
      return { action: "noop", notice: `Composer action "${qualifiedId}" not found.` };
    }
    const sidebar = draft.sidebar;
    const slot = sidebar && this.uiSlots.get(sidebar.slotId);
    if (sidebar) {
      const id = slot?.actionId?.trim();
      const actionId = id?.startsWith(`${entry.pluginId}:`) ? id : `${entry.pluginId}:${id}`;
      if (!slot || slot.pluginId !== entry.pluginId || slot.slot !== sidebar.slot || !id ||
          !slot.slot.startsWith("sidebar.") || qualifiedId !== actionId) return { action: "noop" };
    } else if (entry.action.placement === "sidebar") {
      return { action: "noop" };
    }
    const guarded = await executeGuarded(
      entry.pluginId,
      `ui.composerAction:${entry.action.id}`,
      async () => {
        if (sidebar) {
          return await entry.action.onTrigger(Object.freeze({
            synced: false, text: "", selectionStart: 0, selectionEnd: 0, selectedText: "",
            sidebar: Object.freeze({ ...sidebar }),
            ...(sidebar.slot === "sidebar.session.actions" ? { sessionId: sidebar.sessionId } : {}),
          }));
        }
        const snapshot = this.acceptDraftSnapshot(draft);
        if (!snapshot) return { action: "noop" as const, notice: "Stale or invalid draft version." };
        return await entry.action.onTrigger(snapshot);
      },
      {
        timeoutMs: Math.max(entry.timeoutMs, 30_000),
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    if (this.composerActions.get(qualifiedId) !== entry || !this.mounted.has(entry.pluginId) ||
        (sidebar && this.uiSlots.get(sidebar.slotId) !== slot)) {
      return { action: "noop" };
    }
    if (!guarded.ok) {
      return { action: "noop", notice: guarded.error.message };
    }
    if (guarded.value) {
      if (guarded.value.toast) {
        this.showPluginToast(entry.pluginId, guarded.value.toast);
      }
      return guarded.value;
    }
    if (entry.action.panelHtml) {
      return {
        action: "openPanel",
        title: entry.action.label,
        html: entry.action.panelHtml,
      };
    }
    return { action: "noop" };
  }

  async callPluginRpc(
    pluginId: string,
    method: string,
    payload?: unknown,
  ): Promise<PluginRpcCallResult> {
    const cleanPluginId = pluginId.trim();
    const cleanMethod = method.trim();
    if (!cleanPluginId || !cleanMethod) {
      return { ok: false, error: "Plugin RPC requires non-empty pluginId and method." };
    }
    const key = `${cleanPluginId}:${cleanMethod}`;
    const entry = this.rpcHandlers.get(key);
    if (!entry || !this.mounted.has(entry.pluginId)) {
      return {
        ok: false,
        error: `Plugin RPC method "${cleanMethod}" is not registered on plugin "${cleanPluginId}".`,
      };
    }
    const guarded = await executeGuarded(
      entry.pluginId,
      `rpc:${cleanMethod}`,
      async (signal) => await entry.handler(payload, { method: cleanMethod, signal }),
      {
        timeoutMs: Math.max(entry.timeoutMs, 15_000),
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    if (this.rpcHandlers.get(key) !== entry || !this.mounted.has(entry.pluginId)) {
      return { ok: false, error: "Plugin unavailable." };
    }
    if (!guarded.ok) {
      return { ok: false, error: guarded.error.message };
    }
    return { ok: true, result: guarded.value };
  }

  private async runGuardedSessionGetInfo(
    pluginId: string,
    sessionId?: string,
  ): Promise<PluginSessionInfo | undefined> {
    if (!this.sessionInfoProvider) {
      return undefined;
    }
    const guarded = await executeGuarded(
      pluginId,
      "session.getInfo",
      async () => await this.sessionInfoProvider!(sessionId),
      {
        timeoutMs: 10_000,
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    if (!guarded.ok || (sessionId !== undefined && guarded.value?.id !== sessionId)) return undefined;
    return guarded.value;
  }

  private async runGuardedSessionGetMessages(
    pluginId: string,
    options?: { readonly sessionId?: string; readonly limit?: number },
  ): Promise<readonly PluginSessionMessageSnapshot[]> {
    if (!this.sessionMessagesProvider) {
      return [];
    }
    const clampedLimit =
      typeof options?.limit === "number" && Number.isFinite(options.limit)
        ? Math.max(1, Math.min(500, Math.floor(options.limit)))
        : undefined;
    const guarded = await executeGuarded(
      pluginId,
      "session.getMessages",
      async () => {
        const sessionId = options?.sessionId;
        if (sessionId !== undefined && this.sessionInfoProvider) {
          const current = await this.sessionInfoProvider();
          if (current?.id !== sessionId) return [];
        }
        return await this.sessionMessagesProvider!({
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(clampedLimit !== undefined ? { limit: clampedLimit } : {}),
        });
      },
      {
        timeoutMs: 10_000,
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    return guarded.ok ? [...guarded.value] : [];
  }

  private async runGuardedSessionCreate(
    pluginId: string,
    options: PluginSessionCreateOptions,
  ): Promise<PluginSessionCreateResult> {
    if (!this.sessionCreator) {
      return { ok: false, error: "Session creation is unavailable in this host." };
    }
    if (this.sessionCreateInFlight) {
      return { ok: false, error: "Session creation already in progress." };
    }
    const now = Date.now();
    if (
      this.sessionCreateCooldownMs > 0 &&
      now - this.lastPluginSessionCreateAt < this.sessionCreateCooldownMs
    ) {
      return {
        ok: false,
        error: `Session creation rate-limited (${this.sessionCreateCooldownMs}ms cooldown).`,
      };
    }
    this.sessionCreateInFlight = true;
    try {
      const guarded = await executeGuarded(
        pluginId,
        "session.create",
        async () => await this.sessionCreator!(options),
        {
          timeoutMs: 30_000,
          failurePolicy: "fail-open",
          quarantine: this.quarantine,
        },
      );
      if (!guarded.ok) {
        return { ok: false, error: guarded.error.message };
      }
      if (guarded.value.ok) {
        this.lastPluginSessionCreateAt = Date.now();
      }
      return guarded.value;
    } finally {
      this.sessionCreateInFlight = false;
    }
  }

  private async runGuardedListSubagents(
    pluginId: string,
    sessionId?: string,
  ): Promise<readonly PluginSubagentInfo[]> {
    if (!this.subagentsProvider) {
      return [];
    }
    const guarded = await executeGuarded(
      pluginId,
      "session.listSubagents",
      async () => await this.subagentsProvider!(sessionId),
      {
        timeoutMs: 10_000,
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    return guarded.ok ? [...guarded.value] : [];
  }

  private async runGuardedSessionSteer(
    pluginId: string,
    text: string,
    options?: { readonly sessionId?: string; readonly interrupt?: boolean },
  ): Promise<PluginSessionSendMessageResult> {
    if (!this.sessionSteerer) {
      return { queued: false, reason: "Session steering is unavailable in this host." };
    }
    const trimmed = text.trim();
    if (!trimmed) {
      return { queued: false, reason: "Empty steering text." };
    }
    const now = Date.now();
    if (now - this.lastPluginSteerAt < 500) {
      return { queued: false, reason: "Session steer rate-limited (500ms cooldown)." };
    }
    const guarded = await executeGuarded(
      pluginId,
      "session.steer",
      async () => await this.sessionSteerer!(trimmed, options),
      {
        timeoutMs: 10_000,
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    if (!guarded.ok) {
      return { queued: false, reason: guarded.error.message };
    }
    if (guarded.value.queued) {
      this.lastPluginSteerAt = Date.now();
    }
    return guarded.value;
  }

  private async runGuardedLlmComplete(
    pluginId: string,
    options: PluginLlmCompleteOptions,
  ): Promise<PluginLlmCompleteResult> {
    if (!this.llmCompleter) {
      return { ok: false, error: "Host LLM completion is unavailable in this host." };
    }
    const prompt = options.prompt.trim();
    if (!prompt) {
      return { ok: false, error: "Prompt must be non-empty." };
    }
    const now = Date.now();
    if (now - this.lastPluginLlmAt < 500) {
      return { ok: false, error: "LLM completion rate-limited (500ms cooldown)." };
    }
    this.lastPluginLlmAt = now;
    const guarded = await executeGuarded(
      pluginId,
      "llm.complete",
      async () =>
        await this.llmCompleter!({
          ...options,
          prompt,
          ...(options.maxTokens !== undefined
            ? { maxTokens: Math.max(16, Math.min(8192, Math.floor(options.maxTokens))) }
            : {}),
        }),
      {
        timeoutMs: 45_000,
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    if (!guarded.ok) {
      return { ok: false, error: guarded.error.message };
    }
    return guarded.value;
  }

  private async runGuardedSessionSendMessage(
    pluginId: string,
    text: string,
  ): Promise<PluginSessionSendMessageResult> {
    if (!this.sessionMessageSender) {
      return { queued: false, reason: "Session message sending is unavailable in this host." };
    }
    const trimmed = text.trim();
    if (!trimmed) {
      return { queued: false, reason: "Empty message text." };
    }
    const now = Date.now();
    if (now - this.lastPluginSendAt < 1_000) {
      return { queued: false, reason: "Message send rate-limited (1s cooldown)." };
    }
    const guarded = await executeGuarded(
      pluginId,
      "session.sendMessage",
      async () => await this.sessionMessageSender!(trimmed),
      {
        timeoutMs: 10_000,
        failurePolicy: "fail-open",
        quarantine: this.quarantine,
      },
    );
    if (!guarded.ok) {
      return { queued: false, reason: guarded.error.message };
    }
    if (guarded.value.queued) {
      this.lastPluginSendAt = Date.now();
    }
    return guarded.value;
  }

  private async runGuardedSessionCompaction(
    pluginId: string,
    compactOpts?: PluginSessionCompactOptions,
  ): Promise<PluginSessionCompactResult> {
    if (!this.sessionCompactor) {
      return { compacted: false, reason: "Session compaction is unavailable in this host." };
    }
    if (this.compactionInFlight) {
      return { compacted: false, reason: "Session compaction already in progress." };
    }
    const now = Date.now();
    if (compactOpts?.reason !== "overflow" && now - this.lastPluginCompactionAt < 5_000) {
      return { compacted: false, reason: "Compaction rate-limited (5s cooldown)." };
    }
    this.compactionInFlight = true;
    try {
      const guarded = await executeGuarded(
        pluginId,
        "session.compact",
        async () => await this.sessionCompactor!(compactOpts),
        {
          timeoutMs: 30_000,
          failurePolicy: "fail-open",
          quarantine: this.quarantine,
        },
      );
      if (!guarded.ok) {
        return {
          compacted: false,
          reason: guarded.error.message,
        };
      }
      if (guarded.value.compacted) {
        this.lastPluginCompactionAt = Date.now();
      }
      return guarded.value;
    } finally {
      this.compactionInFlight = false;
    }
  }

  private recordDeprecation(notice: DeprecationNotice): void {
    this.deprecations.push(notice);
    this.onDeprecation?.(notice);
  }

  /**
   * Mount a plugin with compatibility verification, scoped LIFO effect tracking,
   * and guarded activation.
   */
  async mountPlugin(
    plugin: PluginModuleExport,
    options: MountPluginOptions = {},
  ): Promise<MountedPluginInfo> {
    const def = normalizePluginExport(plugin);
    this.pluginSeq += 1;
    const pluginId = options.pluginId ?? options.manifest?.id ?? def.id ?? `plugin-${this.pluginSeq}`;

    if (this.quarantine.isBlocked(pluginId)) {
      const health = this.quarantine.getHealth(pluginId);
      throw new PluginQuarantinedError(pluginId, health.quarantineReason);
    }

    if (this.mounted.has(pluginId)) {
      throw new Error(`Plugin "${pluginId}" is already mounted.`);
    }

    const version = options.version ?? options.manifest?.version ?? "0.0.0-local";
    const apiVersion: ApiVersionString =
      options.manifest?.apiVersion ?? def.apiVersion ?? PLUGIN_SDK_API_VERSION;
    const timeoutMs =
      options.timeoutMs ?? options.manifest?.isolation?.timeoutMs ?? this.defaultTimeoutMs;
    const failurePolicy: FailurePolicy =
      options.failurePolicy ?? options.manifest?.isolation?.failurePolicy ?? "fail-open";

    let compatReport: PluginCompatibilityReport | undefined;
    let adapterKind: "native" | "compat/v1" = "native";

    if (options.manifest) {
      compatReport = evaluatePluginCompatibility(options.manifest, {
        hostVersion: this.hostVersion,
        hostApiVersion: this.hostApiVersion,
        supportedApiVersions: this.supportedApiVersions,
        capabilities: this.capabilities,
        versionExemptions: this.versionExemptions,
      });
      for (const warn of compatReport.warnings) {
        this.recordDeprecation(warn);
      }
      if (!compatReport.ok) {
        throw new Error(
          `Plugin "${pluginId}" failed compatibility check: ${compatReport.diagnostics.join(" ")}`,
        );
      }
      adapterKind = compatReport.adapter === "compat/v1" ? "compat/v1" : "native";
    } else if (def.capabilities || def.apiVersion) {
      compatReport = evaluatePluginCompatibility(
        {
          id: pluginId,
          version,
          apiVersion,
          engines: { zenshi: "*" },
          ...(def.capabilities ? { capabilities: def.capabilities } : {}),
        },
        {
          hostVersion: this.hostVersion,
          hostApiVersion: this.hostApiVersion,
          supportedApiVersions: this.supportedApiVersions,
          capabilities: this.capabilities,
          versionExemptions: this.versionExemptions,
        },
      );
      for (const warn of compatReport.warnings) {
        this.recordDeprecation(warn);
      }
      if (!compatReport.ok) {
        throw new Error(
          `Plugin "${pluginId}" failed compatibility check: ${compatReport.diagnostics.join(" ")}`,
        );
      }
      adapterKind = compatReport.adapter === "compat/v1" ? "compat/v1" : "native";
    }

    const pluginScope = new HostEffectScope({
      label: `plugin:${pluginId}`,
      onError: (err) => {
        void this.quarantine.recordFailure(pluginId, "dispose", err, false);
      },
    });

    const assertActive = (): void => {
      if (pluginScope.invalidated || pluginScope.disposed) {
        throw new PluginContextInvalidatedError(pluginId);
      }
    };

    const rawContext: PluginContext = Object.freeze({
      pluginId,
      apiVersion,
      hostVersion: this.hostVersion,
      logger: this.createPluginLogger(pluginId),
      capabilities: Object.freeze({
        has: (cap: CapabilityId): boolean => this.capabilities.has(cap),
        list: (): readonly string[] => Array.from(this.capabilities),
      }),
      storage: this.getOrCreateStorage(pluginId),
      providers: Object.freeze<PluginProvidersFacade>({
        list: (): readonly PluginProviderInfo[] => [...this.providers],
        get: (id: string): PluginProviderInfo | undefined =>
          this.providers.find((p) => p.id === id),
        listGroups: (): readonly PluginRoutingGroupInfo[] => [...this.routingGroups],
        onChange: (listener: PluginProvidersChangeListener): Disposable => {
          assertActive();
          const wrapped: PluginProvidersChangeListener = (...args) => {
            if (!pluginScope.invalidated) return listener(...args);
          };
          this.providerListeners.add(wrapped);
          return pluginScope.onDispose(() => {
            this.providerListeners.delete(wrapped);
          });
        },
      }),
      config: Object.freeze<PluginConfigFacade>({
        get: <T = Record<string, unknown>>(key?: string, defaultValue?: T): T => {
          const cfg = this.getPluginConfig(pluginId);
          if (key === undefined) {
            return cfg as unknown as T;
          }
          return (key in cfg ? cfg[key] : defaultValue) as T;
        },
        set: async (
          keyOrPatch: string | Readonly<Record<string, unknown>>,
          value?: unknown,
        ): Promise<void> => {
          assertActive();
          const patch =
            typeof keyOrPatch === "string" ? { [keyOrPatch]: value } : keyOrPatch;
          await this.setPluginConfig(pluginId, patch);
        },
        onChange: <T = Record<string, unknown>>(
          listener: PluginConfigChangeListener<T>,
        ): Disposable => {
          assertActive();
          let bucket = this.configListeners.get(pluginId);
          if (!bucket) {
            bucket = new Set();
            this.configListeners.set(pluginId, bucket);
          }
          const wrapped: PluginConfigChangeListener<Record<string, unknown>> = (next, previous) => {
            if (!pluginScope.invalidated) return listener(next as T, previous as T);
          };
          bucket.add(wrapped);
          return pluginScope.onDispose(() => {
            bucket?.delete(wrapped);
            if (bucket && bucket.size === 0) {
              this.configListeners.delete(pluginId);
            }
          });
        },
      }),
      session: Object.freeze<PluginSessionFacade>({
        compact: async (compactOpts?: PluginSessionCompactOptions): Promise<PluginSessionCompactResult> => {
          assertActive();
          return await this.runGuardedSessionCompaction(pluginId, compactOpts);
        },
        sendMessage: async (text: string): Promise<PluginSessionSendMessageResult> => {
          assertActive();
          return await this.runGuardedSessionSendMessage(pluginId, text);
        },
        getInfo: async (sessionId?: string): Promise<PluginSessionInfo | undefined> => {
          assertActive();
          return await this.runGuardedSessionGetInfo(pluginId, sessionId);
        },
        getMessages: async (msgOpts?: {
          readonly sessionId?: string;
          readonly limit?: number;
        }): Promise<readonly PluginSessionMessageSnapshot[]> => {
          assertActive();
          return await this.runGuardedSessionGetMessages(pluginId, msgOpts);
        },
        create: async (createOpts: PluginSessionCreateOptions): Promise<PluginSessionCreateResult> => {
          assertActive();
          return await this.runGuardedSessionCreate(pluginId, createOpts);
        },
        listSubagents: async (sessionId?: string): Promise<readonly PluginSubagentInfo[]> => {
          assertActive();
          return await this.runGuardedListSubagents(pluginId, sessionId);
        },
        steer: async (
          text: string,
          steerOpts?: { readonly sessionId?: string; readonly interrupt?: boolean },
        ): Promise<PluginSessionSendMessageResult> => {
          assertActive();
          return await this.runGuardedSessionSteer(pluginId, text, steerOpts);
        },
      }),
      llm: Object.freeze<PluginLlmFacade>({
        complete: async (llmOpts: PluginLlmCompleteOptions): Promise<PluginLlmCompleteResult> => {
          assertActive();
          return await this.runGuardedLlmComplete(pluginId, llmOpts);
        },
      }),
      ui: Object.freeze<PluginUiFacade>({
        registerComposerAction: (action: PluginComposerActionDefinition): Disposable => {
          assertActive();
          const cleanId = action.id.trim();
          if (!cleanId) {
            throw new Error("Composer action requires a non-empty id.");
          }
          const qualifiedId = `${pluginId}:${cleanId}`;
          const entry = { pluginId, action: { ...action, id: cleanId }, timeoutMs, failurePolicy };
          this.composerActions.set(qualifiedId, entry);
          return pluginScope.onDispose(() => {
            if (this.composerActions.get(qualifiedId) === entry) {
              this.composerActions.delete(qualifiedId);
            }
          });
        },
        toast: Object.freeze({
          show: (toast: PluginUiToastDescriptor | string): string => {
            assertActive();
            return this.showPluginToast(pluginId, toast);
          },
          update: (
            id: string,
            patch: Partial<Omit<PluginUiToastDescriptor, "id">>,
          ): boolean => {
            assertActive();
            return this.updatePluginToast(pluginId, id, patch);
          },
          dismiss: (id?: string): boolean => {
            assertActive();
            return this.dismissPluginToast(pluginId, id);
          },
        }),
        draft: Object.freeze({
          get: (): PluginComposerDraftSnapshot => this.getDraftSnapshot(),
          apply: (directive: PluginComposerEditDirective): PluginUiDraftApplyResult => {
            assertActive();
            return this.applyDraftDirective(directive, pluginId);
          },
          watch: (listener: PluginUiDraftChangeListener): Disposable => {
            assertActive();
            const wrapped: PluginUiDraftChangeListener = (snapshot) => {
              if (!pluginScope.invalidated) return listener(snapshot);
            };
            this.draftWatchers.add(wrapped);
            return pluginScope.onDispose(() => {
              this.draftWatchers.delete(wrapped);
            });
          },
          undo: (sessionId?: string): PluginUiDraftApplyResult => {
            assertActive();
            return this.undoDraftEdit(sessionId);
          },
        }),
        registerSlot: (slot: PluginUiSlotDefinition): Disposable => {
          assertActive();
          const cleanId = slot.id.trim();
          if (!cleanId) {
            throw new Error("UI slot registration requires a non-empty id.");
          }
          const qualifiedId = `${pluginId}:${cleanId}`;
          const snapshot: PluginUiSlotSnapshot = Object.freeze({
            ...slot,
            id: qualifiedId,
            pluginId,
          });
          this.uiSlots.set(qualifiedId, snapshot);
          return pluginScope.onDispose(() => {
            if (this.uiSlots.get(qualifiedId) === snapshot) {
              this.uiSlots.delete(qualifiedId);
            }
          });
        },
        registerMascot: (mascot: PluginMascotDefinition): Disposable => {
          assertActive();
          const cleanId = mascot.id.trim();
          if (!cleanId) {
            throw new Error("Mascot registration requires a non-empty id.");
          }
          const qualifiedId = `${pluginId}:${cleanId}`;
          const snapshot: PluginMascotSnapshot = Object.freeze({
            ...mascot,
            id: qualifiedId,
            pluginId,
          });
          this.mascots.set(qualifiedId, snapshot);
          return pluginScope.onDispose(() => {
            if (this.mascots.get(qualifiedId) === snapshot) {
              this.mascots.delete(qualifiedId);
            }
          });
        },
        openPanel: (panelOpts: PluginPanelOpenOptions): string => {
          assertActive();
          return this.openPluginPanel(pluginId, panelOpts);
        },
        closePanel: (panelId?: string): boolean => {
          assertActive();
          return this.closePluginPanel(pluginId, panelId);
        },
      }),
      rpc: Object.freeze<PluginRpcFacade>({
        handle: (method: string, handler: PluginRpcHandler): Disposable => {
          assertActive();
          const cleanMethod = method.trim();
          if (!cleanMethod) {
            throw new Error("Plugin RPC handler requires a non-empty method name.");
          }
          const key = `${pluginId}:${cleanMethod}`;
          const entry = {
            pluginId,
            method: cleanMethod,
            handler,
            timeoutMs,
            failurePolicy,
          };
          this.rpcHandlers.set(key, entry);
          return pluginScope.onDispose(() => {
            if (this.rpcHandlers.get(key) === entry) {
              this.rpcHandlers.delete(key);
            }
          });
        },
      }),
      get invalidated(): boolean {
        return pluginScope.invalidated;
      },

      onDispose: (fn: DisposeFn): Disposable => {
        assertActive();
        return pluginScope.onDispose(fn);
      },

      provide: <T>(seam: SeamToken<T>, impl: T): Disposable => {
        assertActive();
        return this.seams.provide(seam, impl, pluginScope, pluginId);
      },

      consume: <T>(seam: SeamToken<T>, handler: SeamConsumerHandler<T>): Disposable => {
        assertActive();
        return this.seams.consume(seam, handler, pluginScope, pluginId);
      },

      registerTool: (tool: PluginToolDefinition): Disposable => {
        assertActive();
        if (this.tools.has(tool.name)) {
          throw new Error(`Tool "${tool.name}" is already registered.`);
        }
        const entry = { pluginId, tool, timeoutMs, failurePolicy };
        this.tools.set(tool.name, entry);
        return pluginScope.onDispose(() => {
          if (this.tools.get(tool.name) === entry) {
            this.tools.delete(tool.name);
          }
        });
      },

      registerCommand: (cmd: PluginCommandDefinition): Disposable => {
        assertActive();
        if (this.commands.has(cmd.name)) {
          throw new Error(`Command "${cmd.name}" is already registered.`);
        }
        const entry = { pluginId, command: cmd, timeoutMs, failurePolicy };
        this.commands.set(cmd.name, entry);
        return pluginScope.onDispose(() => {
          if (this.commands.get(cmd.name) === entry) {
            this.commands.delete(cmd.name);
          }
        });
      },

      registerHook: (event: PluginHookEvent, handler: PluginHookHandler): Disposable => {
        assertActive();
        const reg: HookRegistration = { pluginId, handler, timeoutMs, failurePolicy };
        let bucket = this.hooks.get(event);
        if (!bucket) {
          bucket = [];
          this.hooks.set(event, bucket);
        }
        bucket.push(reg);
        return pluginScope.onDispose(() => {
          const current = this.hooks.get(event);
          if (!current) {
            return;
          }
          const idx = current.indexOf(reg);
          if (idx !== -1) {
            current.splice(idx, 1);
          }
          if (current.length === 0) {
            this.hooks.delete(event);
          }
        });
      },

      registerSettingsPage: (page: PluginSettingsPageDefinition): Disposable => {
        assertActive();
        const snapshot: PluginSettingsPageSnapshot = Object.freeze({
          ...page,
          pluginId,
        });
        this.settingsPages.set(pluginId, snapshot);
        return pluginScope.onDispose(() => {
          if (this.settingsPages.get(pluginId) === snapshot) {
            this.settingsPages.delete(pluginId);
          }
        });
      },
    });

    const exposedContext =
      adapterKind === "compat/v1"
        ? createV1CompatAdapter(rawContext, {
            exposedApiVersion: apiVersion,
            onDeprecation: (notice) => this.recordDeprecation(notice),
          })
        : rawContext;

    const record: MountedPluginRecord = {
      pluginId,
      version,
      apiVersion,
      adapter: adapterKind,
      mountedAt: Date.now(),
      scope: pluginScope,
      pluginExport: plugin,
      timeoutMs,
      failurePolicy,
      ...(options.manifest ? { manifest: options.manifest } : {}),
      ...(options.entryPath ? { entryPath: options.entryPath } : {}),
      ...(compatReport ? { compatibility: compatReport } : {}),
    };

    // Clean up any plugin-owned toasts / panels on unmount
    pluginScope.onDispose(() => {
      this.dismissPluginToast(pluginId);
      this.closePluginPanel(pluginId);
    });

    // Auto-register declarative mascots declared in manifest.contributes.mascots
    if (options.manifest?.contributes?.mascots) {
      for (const mascot of options.manifest.contributes.mascots) {
        const cleanId = mascot.id?.trim();
        if (!cleanId) continue;
        const qualifiedId = `${pluginId}:${cleanId}`;
        const snapshot: PluginMascotSnapshot = Object.freeze({
          ...mascot,
          id: qualifiedId,
          pluginId,
        });
        this.mascots.set(qualifiedId, snapshot);
        pluginScope.onDispose(() => {
          if (this.mascots.get(qualifiedId) === snapshot) {
            this.mascots.delete(qualifiedId);
          }
        });
      }
    }

    this.mounted.set(pluginId, record);

    const activation = await executeGuarded(
      pluginId,
      "activate",
      async () => def.activate(exposedContext),
      {
        timeoutMs,
        failurePolicy,
        quarantine: this.quarantine,
      },
    );

    if (!activation.ok) {
      pluginScope.invalidate();
      this.mounted.delete(pluginId);
      await pluginScope.dispose();
      await this.seams.whenIdle();
      throw activation.error;
    }

    const ret = activation.value;
    if (typeof ret === "function") {
      pluginScope.onDispose(ret);
    } else if (isDisposable(ret)) {
      pluginScope.onDispose(() => ret.dispose());
    }

    await this.seams.whenIdle();

    if (options.recordKnownGood !== false) {
      const snapshot: PluginVersionSnapshot = {
        pluginId,
        version,
        pluginExport: plugin,
        recordedAt: Date.now(),
        ...(options.entryPath ? { entryPath: options.entryPath } : {}),
        ...(options.manifest ? { manifest: options.manifest } : {}),
        ...(options.manifest?.integrity?.sha256 ? { integrity: options.manifest.integrity.sha256 } : {}),
      };
      this.quarantine.recordKnownGood(snapshot);
    }

    return {
      pluginId,
      version,
      apiVersion,
      adapter: adapterKind,
      mountedAt: record.mountedAt,
      ...(record.manifest ? { manifest: record.manifest } : {}),
      ...(record.compatibility ? { compatibility: record.compatibility } : {}),
    };
  }

  /**
   * Unmount a plugin, invalidating its context, cascade-suspending downstream seam consumers,
   * and running all LIFO disposers so zero resources remain.
   */
  async unmountPlugin(pluginId: string): Promise<boolean> {
    const record = this.mounted.get(pluginId);
    if (!record) {
      return false;
    }
    this.mounted.delete(pluginId);
    // Disposers may await I/O. Revoke callable entries before yielding to them.
    for (const registry of [this.tools, this.commands, this.composerActions, this.rpcHandlers,
      this.settingsPages, this.uiSlots, this.mascots]) {
      for (const [key, entry] of registry) {
        if (entry.pluginId === pluginId) registry.delete(key);
      }
    }
    this.dismissPluginToast(pluginId);
    this.closePluginPanel(pluginId);
    record.scope.invalidate();
    await record.scope.dispose();
    await this.seams.whenIdle();
    return true;
  }

  /**
   * Hot-swap a plugin with a replacement implementation:
   * unmounts old instance (cascading downstream consumers C -> B -> A) and mounts new instance
   * (restoring A2 -> B -> C).
   */
  async hotSwapPlugin(
    pluginId: string,
    nextPlugin: PluginModuleExport,
    options: Omit<MountPluginOptions, "pluginId"> = {},
  ): Promise<MountedPluginInfo> {
    const existing = this.mounted.get(pluginId);
    if (existing) {
      await this.unmountPlugin(pluginId);
    }
    return this.mountPlugin(nextPlugin, {
      ...options,
      pluginId,
    });
  }

  /**
   * Roll back a broken or quarantined plugin to its last-known-good recorded version snapshot.
   */
  async rollbackPlugin(
    pluginId: string,
    loadFromSnapshot?: (snapshot: PluginVersionSnapshot) => Promise<PluginModuleExport>,
  ): Promise<RollbackResult> {
    if (this.mounted.has(pluginId)) {
      await this.unmountPlugin(pluginId);
    }
    return this.quarantine.rollbackPlugin(pluginId, async (snapshot) => {
      const pluginExport = snapshot.pluginExport ?? (loadFromSnapshot ? await loadFromSnapshot(snapshot) : undefined);
      if (!pluginExport) {
        throw new Error(`Snapshot for "${pluginId}@${snapshot.version}" has no mountable module export.`);
      }
      await this.mountPlugin(pluginExport, {
        pluginId,
        version: snapshot.version,
        ...(snapshot.manifest ? { manifest: snapshot.manifest } : {}),
        ...(snapshot.entryPath ? { entryPath: snapshot.entryPath } : {}),
        recordKnownGood: false,
      });
    });
  }

  /**
   * Invoke a plugin-registered tool inside fault & timeout isolation.
   */
  async invokeTool(
    name: string,
    args: Readonly<Record<string, unknown>> = {},
    ctx: Partial<PluginToolExecutionContext> = {},
  ): Promise<PluginToolResult> {
    const entry = this.tools.get(name);
    if (!entry) {
      throw new Error(`Tool "${name}" is not registered.`);
    }

    const guarded = await executeGuarded(
      entry.pluginId,
      `tool:${name}`,
      (signal) =>
        entry.tool.execute(args, {
          cwd: ctx.cwd ?? process.cwd(),
          signal,
          ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}),
        }),
      {
        timeoutMs: entry.timeoutMs,
        failurePolicy: entry.failurePolicy,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        quarantine: this.quarantine,
      },
    );

    if (this.tools.get(name) !== entry) return { content: "Plugin unavailable.", isError: true };
    if (!guarded.ok) {
      return {
        content: `Plugin tool "${name}" failed: ${guarded.error.message}`,
        isError: true,
        metadata: {
          pluginId: entry.pluginId,
          timedOut: guarded.timedOut,
          blocked: guarded.blocked,
        },
      };
    }

    return guarded.value;
  }

  /**
   * Invoke a plugin-registered command inside fault & timeout isolation.
   */
  async invokeCommand(
    name: string,
    args: readonly string[] = [],
    rawInput?: string,
    cwd?: string,
  ): Promise<PluginCommandResult | void> {
    const entry = this.commands.get(name);
    if (!entry) {
      throw new Error(`Command "${name}" is not registered.`);
    }

    const guarded = await executeGuarded(
      entry.pluginId,
      `command:${name}`,
      (signal) => {
        const commandCtx: PluginCommandContext = {
          args,
          rawInput: rawInput ?? `/${name}${args.length > 0 ? ` ${args.join(" ")}` : ""}`,
          cwd: cwd ?? process.cwd(),
          signal,
        };
        return entry.command.execute(commandCtx);
      },
      {
        timeoutMs: entry.timeoutMs,
        failurePolicy: entry.failurePolicy,
        quarantine: this.quarantine,
      },
    );

    if (this.commands.get(name) !== entry) return { handled: false };
    if (!guarded.ok) {
      return {
        handled: true,
        output: `Plugin command "${name}" failed: ${guarded.error.message}`,
        metadata: {
          pluginId: entry.pluginId,
          isError: true,
          timedOut: guarded.timedOut,
        },
      };
    }

    return guarded.value;
  }

  /**
   * Dispatch a lifecycle hook across all registered plugins.
   * Individual plugin faults are isolated so sibling plugins always continue executing;
   * `fail-closed` plugins cancel the operation if they fault.
   */
  async emitHook(
    event: PluginHookEvent | string,
    data: Readonly<Record<string, unknown>> = {},
    signal?: AbortSignal,
  ): Promise<HookDispatchReport> {
    const aliasMap: Readonly<Record<string, string>> = {
      beforeToolCall: "tool:before",
      "tool:before": "beforeToolCall",
      afterToolCall: "tool:after",
      "tool:after": "afterToolCall",
      sessionStart: "session:start",
      "session:start": "sessionStart",
      sessionEnd: "session:end",
      "session:end": "sessionEnd",
      beforePrompt: "turn:start",
      "turn:start": "beforePrompt",
      afterPrompt: "turn:end",
      "turn:end": "afterPrompt",
    };
    const alt = aliasMap[event];
    const registrations = [
      ...(this.hooks.get(event) ?? []),
      ...(alt ? (this.hooks.get(alt) ?? []) : []),
    ];
    const results: PluginHookResult[] = [];
    const faults: { readonly pluginId: string; readonly error: string }[] = [];
    let cancelled = false;
    let cancelReason: string | undefined;

    let currentData: Record<string, unknown> = { ...data };

    const isRegistered = (reg: HookRegistration) => this.mounted.has(reg.pluginId) &&
      (this.hooks.get(event)?.includes(reg) || (alt && this.hooks.get(alt)?.includes(reg)));
    for (const reg of registrations) {
      if (!isRegistered(reg)) continue;
      const snapshotData: Readonly<Record<string, unknown>> = { ...currentData };
      const guarded = await executeGuarded(
        reg.pluginId,
        `hook:${event}`,
        (innerSignal) => reg.handler({ event, data: snapshotData, signal: innerSignal }),
        {
          timeoutMs: reg.timeoutMs,
          failurePolicy: reg.failurePolicy,
          ...(signal ? { signal } : {}),
          quarantine: this.quarantine,
        },
      );

      if (!isRegistered(reg)) continue;
      if (!guarded.ok) {
        faults.push({ pluginId: reg.pluginId, error: guarded.error.message });
        if (reg.failurePolicy === "fail-closed") {
          cancelled = true;
          cancelReason = `Fail-closed hook in plugin "${reg.pluginId}" failed: ${guarded.error.message}`;
        }
        continue;
      }

      if (guarded.value) {
        results.push(guarded.value);
        // Pipeline sequential modifications (e.g. multiple `request:beforeSend` plugins)
        const patchObj =
          guarded.value.patch && typeof guarded.value.patch === "object"
            ? guarded.value.patch
            : undefined;
        const nextBody =
          guarded.value.body !== undefined ? guarded.value.body : patchObj?.["body"];
        if (nextBody !== undefined) {
          currentData = { ...currentData, body: nextBody };
        }
        const nextHeaders =
          guarded.value.headers !== undefined
            ? guarded.value.headers
            : patchObj?.["headers"] && typeof patchObj["headers"] === "object"
              ? (patchObj["headers"] as Readonly<Record<string, string>>)
              : undefined;
        if (nextHeaders !== undefined) {
          const prevHeaders =
            currentData["headers"] && typeof currentData["headers"] === "object"
              ? { ...(currentData["headers"] as Record<string, string>) }
              : {};
          for (const [hk, hv] of Object.entries(nextHeaders)) {
            const lower = hk.toLowerCase();
            for (const existingKey of Object.keys(prevHeaders)) {
              if (existingKey.toLowerCase() === lower) {
                delete prevHeaders[existingKey];
              }
            }
            if (hv !== "") {
              prevHeaders[hk] = hv;
            }
          }
          currentData = { ...currentData, headers: prevHeaders };
        }
        const nextUrl =
          typeof guarded.value.url === "string"
            ? guarded.value.url
            : typeof patchObj?.["url"] === "string"
              ? (patchObj["url"] as string)
              : undefined;
        if (nextUrl !== undefined) {
          currentData = { ...currentData, url: nextUrl };
        }
        if (guarded.value.cancel) {
          cancelled = true;
          if (guarded.value.reason && !cancelReason) {
            cancelReason = guarded.value.reason;
          }
          break;
        }
      }
    }

    return {
      event,
      cancelled,
      ...(cancelReason !== undefined ? { cancelReason } : {}),
      results,
      faults,
    };
  }

  /**
   * Dispose all mounted plugins in reverse mount order and release host seams.
   */
  async dispose(): Promise<void> {
    const ids = Array.from(this.mounted.keys()).reverse();
    for (const id of ids) {
      await this.unmountPlugin(id);
    }
    await this.hostScope.dispose();
    await this.seams.whenIdle();
  }
}
