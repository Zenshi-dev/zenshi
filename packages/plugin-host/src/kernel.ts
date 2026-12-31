/**
 * Micro-Seam Plugin Kernel (`MicroSeamKernel`).
 *
 * Composes `HostEffectScope`, `SeamRegistry`, compatibility negotiation,
 * `compat/v1` adapters, fault isolation, quarantine, and rollback into a clean
 * zero-leak plugin runtime container.
 */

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
  type PluginContext,
  type PluginHookEvent,
  type PluginHookHandler,
  type PluginHookResult,
  type PluginLogger,
  type PluginModuleExport,
  type PluginStorage,
  type PluginToolDefinition,
  type PluginToolExecutionContext,
  type PluginToolResult,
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

function createInMemoryStorage(bucket: Map<string, unknown>): PluginStorage {
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return bucket.get(key) as T | undefined;
    },
    async set<T = unknown>(key: string, value: T): Promise<void> {
      bucket.set(key, value);
    },
    async delete(key: string): Promise<boolean> {
      return bucket.delete(key);
    },
    async keys(): Promise<readonly string[]> {
      return Array.from(bucket.keys());
    },
    async clear(): Promise<void> {
      bucket.clear();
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
    this.capabilities = new Set<string>(options.capabilities ?? STANDARD_CAPABILITIES);
    this.versionExemptions = options.versionExemptions ?? {};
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
    let bucket = this.storages.get(pluginId);
    if (!bucket) {
      bucket = new Map<string, unknown>();
      this.storages.set(pluginId, bucket);
    }
    return createInMemoryStorage(bucket);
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

    for (const reg of registrations) {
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
              ? (currentData["headers"] as Record<string, string>)
              : {};
          currentData = { ...currentData, headers: { ...prevHeaders, ...nextHeaders } };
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
