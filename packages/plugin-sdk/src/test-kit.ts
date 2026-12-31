/**
 * `@zenshi/plugin-sdk/test-kit` — Lightweight mock plugin host for third-party plugin authors
 * to unit-test plugins against frozen `@zenshi/plugin-sdk` contracts.
 */

import type {
  LogLevel,
  PluginCommandContext,
  PluginCommandDefinition,
  PluginCommandResult,
  PluginConfigChangeListener,
  PluginConfigFacade,
  PluginContext,
  PluginHookEvent,
  PluginHookHandler,
  PluginHookResult,
  PluginLogger,
  PluginModuleExport,
  PluginProviderInfo,
  PluginProvidersChangeListener,
  PluginProvidersFacade,
  PluginRoutingGroupInfo,
  PluginSessionCompactOptions,
  PluginSessionCompactResult,
  PluginSessionFacade,
  PluginSettingsPageDefinition,
  PluginSettingsPageSnapshot,
  PluginStorage,
  PluginToolDefinition,
  PluginToolExecutionContext,
  PluginToolResult,
  SeamConsumerHandler,
} from "./context.js";
import { normalizePluginExport } from "./context.js";
import { createEffectScope, isDisposable, type Disposable, type DisposeFn, type EffectScope } from "./disposable.js";
import type { SeamToken } from "./seam.js";
import {
  PLUGIN_SDK_API_VERSION,
  STANDARD_CAPABILITIES,
  type ApiVersionString,
  type CapabilityId,
} from "./version.js";

export interface MockLogEntry {
  readonly pluginId: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly timestamp: number;
}

export interface MockPluginHostOptions {
  readonly apiVersion?: ApiVersionString;
  readonly hostVersion?: string;
  readonly capabilities?: readonly CapabilityId[];
  readonly initialStorage?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly initialConfig?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly initialProviders?: readonly PluginProviderInfo[];
  readonly initialGroups?: readonly PluginRoutingGroupInfo[];
  readonly onCompactSession?: (
    options?: PluginSessionCompactOptions,
  ) => Promise<PluginSessionCompactResult>;
}

export interface MountMockPluginOptions {
  readonly pluginId?: string;
}

export interface MountedMockPlugin {
  readonly pluginId: string;
  readonly context: PluginContext;
  dispose(): Promise<void>;
}

export interface MockHostActiveCounts {
  readonly plugins: number;
  readonly tools: number;
  readonly commands: number;
  readonly hooks: number;
  readonly seams: number;
  readonly seamConsumers: number;
}

export interface MockPluginHost {
  readonly apiVersion: ApiVersionString;
  readonly hostVersion: string;
  mount(
    plugin: PluginModuleExport,
    options?: MountMockPluginOptions,
  ): Promise<MountedMockPlugin>;
  unmount(pluginId: string): Promise<void>;
  reload(pluginId: string, nextPlugin?: PluginModuleExport): Promise<MountedMockPlugin>;
  disposeAll(): Promise<void>;
  provide<T>(seam: SeamToken<T>, impl: T): Disposable;
  getSeam<T>(seam: SeamToken<T>): T | undefined;
  getTool(name: string): PluginToolDefinition | undefined;
  listTools(): readonly PluginToolDefinition[];
  invokeTool(
    name: string,
    args?: Readonly<Record<string, unknown>>,
    ctx?: Partial<PluginToolExecutionContext>,
  ): Promise<PluginToolResult>;
  getCommand(name: string): PluginCommandDefinition | undefined;
  listCommands(): readonly PluginCommandDefinition[];
  invokeCommand(
    name: string,
    args?: readonly string[],
    rawInput?: string,
  ): Promise<PluginCommandResult | void>;
  emitHook(
    event: PluginHookEvent,
    data?: Readonly<Record<string, unknown>>,
  ): Promise<readonly PluginHookResult[]>;
  getLogs(pluginId?: string): readonly MockLogEntry[];
  getStorageSnapshot(pluginId: string): Readonly<Record<string, unknown>>;
  setProviders(
    providers: readonly PluginProviderInfo[],
    groups?: readonly PluginRoutingGroupInfo[],
  ): void;
  getPluginConfig(pluginId: string): Readonly<Record<string, unknown>>;
  setPluginConfig(pluginId: string, patch: Readonly<Record<string, unknown>>): Promise<void>;
  listSettingsPages(): readonly PluginSettingsPageSnapshot[];
  getActiveCounts(): MockHostActiveCounts;
}

interface MockSeamSubscription {
  readonly seamId: string;
  readonly handler: SeamConsumerHandler<unknown>;
  activeScope: EffectScope | null;
}

interface MountedRecord {
  readonly pluginId: string;
  readonly plugin: PluginModuleExport;
  readonly scope: EffectScope;
  readonly context: PluginContext;
  invalidated: boolean;
}

function createScopedStorage(store: Map<string, unknown>): PluginStorage {
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return store.get(key) as T | undefined;
    },
    async set<T = unknown>(key: string, value: T): Promise<void> {
      store.set(key, value);
    },
    async delete(key: string): Promise<boolean> {
      return store.delete(key);
    },
    async keys(): Promise<readonly string[]> {
      return Array.from(store.keys());
    },
    async clear(): Promise<void> {
      store.clear();
    },
  };
}

/**
 * Create a self-contained mock Zenshi plugin host for deterministic unit tests.
 */
export function createMockPluginHost(options: MockPluginHostOptions = {}): MockPluginHost {
  const apiVersion: ApiVersionString = options.apiVersion ?? PLUGIN_SDK_API_VERSION;
  const hostVersion = options.hostVersion ?? "0.2.0";
  const capabilitySet = new Set<string>(options.capabilities ?? STANDARD_CAPABILITIES);

  const mounted = new Map<string, MountedRecord>();
  const tools = new Map<string, PluginToolDefinition>();
  const commands = new Map<string, PluginCommandDefinition>();
  const hooks = new Map<string, Set<PluginHookHandler>>();
  const seams = new Map<string, unknown>();
  const seamConsumers = new Map<string, Set<MockSeamSubscription>>();
  const storages = new Map<string, Map<string, unknown>>();
  const configs = new Map<string, Record<string, unknown>>();
  const configListeners = new Map<string, Set<PluginConfigChangeListener<Record<string, unknown>>>>();
  let currentProviders: readonly PluginProviderInfo[] = [...(options.initialProviders ?? [])];
  let currentGroups: readonly PluginRoutingGroupInfo[] = [...(options.initialGroups ?? [])];
  const providerListeners = new Set<PluginProvidersChangeListener>();
  const settingsPages = new Map<string, PluginSettingsPageSnapshot>();
  const logs: MockLogEntry[] = [];
  let pluginCounter = 0;

  if (options.initialStorage) {
    for (const [pluginId, entries] of Object.entries(options.initialStorage)) {
      storages.set(pluginId, new Map(Object.entries(entries)));
    }
  }
  if (options.initialConfig) {
    for (const [pluginId, entries] of Object.entries(options.initialConfig)) {
      configs.set(pluginId, { ...entries });
    }
  }

  function getPluginConfigObj(pluginId: string): Record<string, unknown> {
    let cfg = configs.get(pluginId);
    if (!cfg) {
      cfg = {};
      configs.set(pluginId, cfg);
    }
    return cfg;
  }

  async function applyPluginConfigPatch(
    pluginId: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const prev = { ...getPluginConfigObj(pluginId) };
    const next = { ...prev, ...patch };
    configs.set(pluginId, next);
    const listeners = configListeners.get(pluginId);
    if (listeners) {
      for (const fn of Array.from(listeners)) {
        fn(Object.freeze({ ...next }), Object.freeze({ ...prev }));
      }
    }
    await host.emitHook("config:changed", { pluginId, next, prev });
  }

  function getOrCreateStorage(pluginId: string): Map<string, unknown> {
    let bucket = storages.get(pluginId);
    if (!bucket) {
      bucket = new Map<string, unknown>();
      storages.set(pluginId, bucket);
    }
    return bucket;
  }

  function createLogger(pluginId: string): PluginLogger {
    const emit = (level: LogLevel, message: string, meta?: Readonly<Record<string, unknown>>): void => {
      logs.push({
        pluginId,
        level,
        message,
        ...(meta !== undefined ? { meta } : {}),
        timestamp: Date.now(),
      });
    };
    return {
      debug: (msg, meta) => emit("debug", msg, meta),
      info: (msg, meta) => emit("info", msg, meta),
      warn: (msg, meta) => emit("warn", msg, meta),
      error: (msg, meta) => emit("error", msg, meta),
    };
  }

  async function activateConsumer(sub: MockSeamSubscription, impl: unknown): Promise<void> {
    if (sub.activeScope) {
      await sub.activeScope.dispose();
      sub.activeScope = null;
    }
    const actScope = createEffectScope();
    sub.activeScope = actScope;
    const ret = await sub.handler(impl, actScope);
    if (typeof ret === "function") {
      actScope.onDispose(ret);
    } else if (isDisposable(ret)) {
      actScope.onDispose(() => ret.dispose());
    }
  }

  async function deactivateConsumer(sub: MockSeamSubscription): Promise<void> {
    if (sub.activeScope) {
      const target = sub.activeScope;
      sub.activeScope = null;
      await target.dispose();
    }
  }

  function provideSeamInternal<T>(seam: SeamToken<T>, impl: T): Disposable {
    if (seams.has(seam.id)) {
      throw new Error(`Seam "${seam.id}" already has an active provider.`);
    }
    seams.set(seam.id, impl);
    const subs = seamConsumers.get(seam.id);
    if (subs) {
      for (const sub of Array.from(subs)) {
        void activateConsumer(sub, impl);
      }
    }
    let active = true;
    return {
      async dispose(): Promise<void> {
        if (!active) {
          return;
        }
        active = false;
        const currentSubs = seamConsumers.get(seam.id);
        if (currentSubs) {
          for (const sub of Array.from(currentSubs).reverse()) {
            await deactivateConsumer(sub);
          }
        }
        seams.delete(seam.id);
      },
    };
  }

  const host: MockPluginHost = {
    apiVersion,
    hostVersion,

    async mount(
      plugin: PluginModuleExport,
      mountOptions: MountMockPluginOptions = {},
    ): Promise<MountedMockPlugin> {
      const def = normalizePluginExport(plugin);
      pluginCounter += 1;
      const pluginId = mountOptions.pluginId ?? def.id ?? `mock-plugin-${pluginCounter}`;
      if (mounted.has(pluginId)) {
        throw new Error(`Plugin "${pluginId}" is already mounted in MockPluginHost.`);
      }

      const scope = createEffectScope();
      let invalidated = false;

      const assertValid = (): void => {
        if (invalidated || scope.disposed) {
          throw new Error(`PluginContext for "${pluginId}" has been invalidated.`);
        }
      };

      const context: PluginContext = Object.freeze({
        pluginId,
        apiVersion,
        hostVersion,
        logger: createLogger(pluginId),
        capabilities: Object.freeze({
          has(cap: CapabilityId): boolean {
            return capabilitySet.has(cap);
          },
          list(): readonly string[] {
            return Array.from(capabilitySet);
          },
        }),
        storage: createScopedStorage(getOrCreateStorage(pluginId)),
        providers: Object.freeze<PluginProvidersFacade>({
          list: () => [...currentProviders],
          get: (id: string) => currentProviders.find((p) => p.id === id),
          listGroups: () => [...currentGroups],
          onChange(listener: PluginProvidersChangeListener): Disposable {
            assertValid();
            providerListeners.add(listener);
            return scope.onDispose(() => {
              providerListeners.delete(listener);
            });
          },
        }),
        config: Object.freeze<PluginConfigFacade>({
          get<T = Record<string, unknown>>(key?: string, defaultValue?: T): T {
            const cfg = getPluginConfigObj(pluginId);
            if (key === undefined) {
              return Object.freeze({ ...cfg }) as unknown as T;
            }
            return (key in cfg ? cfg[key] : defaultValue) as T;
          },
          async set(
            keyOrPatch: string | Readonly<Record<string, unknown>>,
            value?: unknown,
          ): Promise<void> {
            assertValid();
            const patch =
              typeof keyOrPatch === "string" ? { [keyOrPatch]: value } : keyOrPatch;
            await applyPluginConfigPatch(pluginId, patch);
          },
          onChange<T = Record<string, unknown>>(
            listener: PluginConfigChangeListener<T>,
          ): Disposable {
            assertValid();
            let set = configListeners.get(pluginId);
            if (!set) {
              set = new Set();
              configListeners.set(pluginId, set);
            }
            const wrapped = listener as PluginConfigChangeListener<Record<string, unknown>>;
            set.add(wrapped);
            return scope.onDispose(() => {
              set?.delete(wrapped);
            });
          },
        }),
        session: Object.freeze<PluginSessionFacade>({
          async compact(compactOpts?: PluginSessionCompactOptions): Promise<PluginSessionCompactResult> {
            assertValid();
            if (options.onCompactSession) {
              return await options.onCompactSession(compactOpts);
            }
            return { compacted: false, reason: "Session compaction unavailable in mock host." };
          },
        }),
        get invalidated(): boolean {
          return invalidated || scope.disposed;
        },

        onDispose(fn: DisposeFn): Disposable {
          assertValid();
          return scope.onDispose(fn);
        },

        provide<T>(seam: SeamToken<T>, impl: T): Disposable {
          assertValid();
          const d = provideSeamInternal(seam, impl);
          return scope.onDispose(() => d.dispose());
        },

        consume<T>(seam: SeamToken<T>, handler: SeamConsumerHandler<T>): Disposable {
          assertValid();
          const sub: MockSeamSubscription = {
            seamId: seam.id,
            handler: handler as SeamConsumerHandler<unknown>,
            activeScope: null,
          };
          let bucket = seamConsumers.get(seam.id);
          if (!bucket) {
            bucket = new Set();
            seamConsumers.set(seam.id, bucket);
          }
          bucket.add(sub);

          if (seams.has(seam.id)) {
            void activateConsumer(sub, seams.get(seam.id));
          }

          return scope.onDispose(async () => {
            await deactivateConsumer(sub);
            const current = seamConsumers.get(seam.id);
            if (current) {
              current.delete(sub);
              if (current.size === 0) {
                seamConsumers.delete(seam.id);
              }
            }
          });
        },

        registerTool(tool: PluginToolDefinition): Disposable {
          assertValid();
          if (tools.has(tool.name)) {
            throw new Error(`Tool "${tool.name}" is already registered.`);
          }
          tools.set(tool.name, tool);
          return scope.onDispose(() => {
            if (tools.get(tool.name) === tool) {
              tools.delete(tool.name);
            }
          });
        },

        registerCommand(cmd: PluginCommandDefinition): Disposable {
          assertValid();
          if (commands.has(cmd.name)) {
            throw new Error(`Command "${cmd.name}" is already registered.`);
          }
          commands.set(cmd.name, cmd);
          return scope.onDispose(() => {
            if (commands.get(cmd.name) === cmd) {
              commands.delete(cmd.name);
            }
          });
        },

        registerHook(event: PluginHookEvent, handler: PluginHookHandler): Disposable {
          assertValid();
          let bucket = hooks.get(event);
          if (!bucket) {
            bucket = new Set();
            hooks.set(event, bucket);
          }
          bucket.add(handler);
          return scope.onDispose(() => {
            const current = hooks.get(event);
            if (current) {
              current.delete(handler);
              if (current.size === 0) {
                hooks.delete(event);
              }
            }
          });
        },

        registerSettingsPage(page: PluginSettingsPageDefinition): Disposable {
          assertValid();
          const snap: PluginSettingsPageSnapshot = Object.freeze({
            ...page,
            pluginId,
          });
          settingsPages.set(pluginId, snap);
          return scope.onDispose(() => {
            if (settingsPages.get(pluginId) === snap) {
              settingsPages.delete(pluginId);
            }
          });
        },
      });

      const record: MountedRecord = {
        pluginId,
        plugin,
        scope,
        context,
        get invalidated(): boolean {
          return invalidated;
        },
        set invalidated(v: boolean) {
          invalidated = v;
        },
      };

      mounted.set(pluginId, record);

      try {
        const ret = await def.activate(context);
        if (typeof ret === "function") {
          scope.onDispose(ret);
        } else if (isDisposable(ret)) {
          scope.onDispose(() => ret.dispose());
        }
      } catch (err: unknown) {
        record.invalidated = true;
        mounted.delete(pluginId);
        await scope.dispose();
        throw err;
      }

      return {
        pluginId,
        context,
        dispose: () => host.unmount(pluginId),
      };
    },

    async unmount(pluginId: string): Promise<void> {
      const record = mounted.get(pluginId);
      if (!record) {
        return;
      }
      record.invalidated = true;
      mounted.delete(pluginId);
      await record.scope.dispose();
    },

    async reload(pluginId: string, nextPlugin?: PluginModuleExport): Promise<MountedMockPlugin> {
      const existing = mounted.get(pluginId);
      const pluginToLoad = nextPlugin ?? existing?.plugin;
      if (!pluginToLoad) {
        throw new Error(`Cannot reload unknown plugin "${pluginId}" without supplying nextPlugin.`);
      }
      await host.unmount(pluginId);
      return host.mount(pluginToLoad, { pluginId });
    },

    async disposeAll(): Promise<void> {
      const ids = Array.from(mounted.keys()).reverse();
      for (const id of ids) {
        await host.unmount(id);
      }
    },

    provide<T>(seam: SeamToken<T>, impl: T): Disposable {
      return provideSeamInternal(seam, impl);
    },

    getSeam<T>(seam: SeamToken<T>): T | undefined {
      return seams.get(seam.id) as T | undefined;
    },

    getTool(name: string): PluginToolDefinition | undefined {
      return tools.get(name);
    },

    listTools(): readonly PluginToolDefinition[] {
      return Array.from(tools.values());
    },

    async invokeTool(
      name: string,
      args: Readonly<Record<string, unknown>> = {},
      ctx: Partial<PluginToolExecutionContext> = {},
    ): Promise<PluginToolResult> {
      const tool = tools.get(name);
      if (!tool) {
        throw new Error(`Tool "${name}" is not registered in MockPluginHost.`);
      }
      const controller = new AbortController();
      return tool.execute(args, {
        cwd: ctx.cwd ?? process.cwd(),
        signal: ctx.signal ?? controller.signal,
        ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}),
      });
    },

    getCommand(name: string): PluginCommandDefinition | undefined {
      return commands.get(name);
    },

    listCommands(): readonly PluginCommandDefinition[] {
      return Array.from(commands.values());
    },

    async invokeCommand(
      name: string,
      args: readonly string[] = [],
      rawInput?: string,
    ): Promise<PluginCommandResult | void> {
      const cmd = commands.get(name);
      if (!cmd) {
        throw new Error(`Command "${name}" is not registered in MockPluginHost.`);
      }
      const controller = new AbortController();
      const commandContext: PluginCommandContext = {
        args,
        rawInput: rawInput ?? `/${name}${args.length > 0 ? ` ${args.join(" ")}` : ""}`,
        cwd: process.cwd(),
        signal: controller.signal,
      };
      return cmd.execute(commandContext);
    },

    async emitHook(
      event: PluginHookEvent,
      data: Readonly<Record<string, unknown>> = {},
    ): Promise<readonly PluginHookResult[]> {
      const bucket = hooks.get(event);
      if (!bucket) {
        return [];
      }
      const results: PluginHookResult[] = [];
      for (const handler of Array.from(bucket)) {
        const res = await handler({ event, data });
        if (res) {
          results.push(res);
        }
      }
      return results;
    },

    getLogs(pluginId?: string): readonly MockLogEntry[] {
      if (!pluginId) {
        return [...logs];
      }
      return logs.filter((entry) => entry.pluginId === pluginId);
    },

    getStorageSnapshot(pluginId: string): Readonly<Record<string, unknown>> {
      const bucket = storages.get(pluginId);
      if (!bucket) {
        return {};
      }
      return Object.fromEntries(bucket.entries());
    },

    setProviders(
      providers: readonly PluginProviderInfo[],
      groups: readonly PluginRoutingGroupInfo[] = [],
    ): void {
      currentProviders = [...providers];
      currentGroups = [...groups];
      for (const listener of Array.from(providerListeners)) {
        listener([...currentProviders], [...currentGroups]);
      }
      void host.emitHook("providers:updated", {
        providers: currentProviders,
        groups: currentGroups,
      });
    },

    getPluginConfig(pluginId: string): Readonly<Record<string, unknown>> {
      return Object.freeze({ ...getPluginConfigObj(pluginId) });
    },

    async setPluginConfig(
      pluginId: string,
      patch: Readonly<Record<string, unknown>>,
    ): Promise<void> {
      await applyPluginConfigPatch(pluginId, patch);
    },

    listSettingsPages(): readonly PluginSettingsPageSnapshot[] {
      return Array.from(settingsPages.values());
    },

    getActiveCounts(): MockHostActiveCounts {
      let hookCount = 0;
      for (const set of hooks.values()) {
        hookCount += set.size;
      }
      let consumerCount = 0;
      for (const set of seamConsumers.values()) {
        consumerCount += set.size;
      }
      return {
        plugins: mounted.size,
        tools: tools.size,
        commands: commands.size,
        hooks: hookCount,
        seams: seams.size,
        seamConsumers: consumerCount,
      };
    },
  };

  return host;
}

export interface AssertCleanDisposeOptions extends MockPluginHostOptions {
  readonly pluginId?: string;
  readonly exercise?: (host: MockPluginHost, mounted: MountedMockPlugin) => void | Promise<void>;
}

/**
 * Mount a plugin, optionally exercise its hooks/tools/commands, unmount it, and assert
 * that zero tools, commands, hooks, seams, or consumers remain registered.
 */
export async function assertCleanDispose(
  plugin: PluginModuleExport,
  options: AssertCleanDisposeOptions = {},
): Promise<void> {
  const host = createMockPluginHost(options);
  const mounted = await host.mount(
    plugin,
    options.pluginId !== undefined ? { pluginId: options.pluginId } : {},
  );
  if (options.exercise) {
    await options.exercise(host, mounted);
  }
  await mounted.dispose();
  const counts = host.getActiveCounts();
  const leaked = Object.entries(counts).filter(([, count]) => count !== 0);
  if (leaked.length > 0) {
    const detail = leaked.map(([k, v]) => `${k}=${v}`).join(", ");
    throw new Error(`Plugin "${mounted.pluginId}" leaked resources after dispose: ${detail}`);
  }
}
