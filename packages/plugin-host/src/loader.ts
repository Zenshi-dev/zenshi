/**
 * Unified Dual-Distribution Plugin Host (`ZenshiPluginHost`).
 *
 * Orchestrates:
 * - `MicroSeamKernel` (LIFO scopes, reactive seam cascades, fault isolation, rollback)
 * - Local zero-upload discovery & Node 24 `.ts`/`.mjs` `/reload`
 * - Declarative `zenshi.patch.yml` filtering (`disabled` / `config`)
 * - Backend Registry verified downloads & lockfile persistence
 */

import path from "node:path";
import type {
  PluginProviderInfo,
  PluginRoutingGroupInfo,
  PluginRpcCallResult,
  PluginSessionCompactOptions,
  PluginSessionCompactResult,
  PluginSessionCreateOptions,
  PluginSessionCreateResult,
  PluginSessionInfo,
  PluginSessionMessageSnapshot,
  PluginSessionSendMessageResult,
  PluginSettingsPageSnapshot,
  PluginSubagentInfo,
  ZenshiPluginManifest,
  PluginModuleExport,
} from "@zenshi/plugin-sdk";
import {
  MicroSeamKernel,
  type MicroSeamKernelOptions,
  type MountedPluginInfo,
} from "./kernel.js";
import {
  discoverLocalPlugins,
  loadLocalPluginModule,
  prepareLocalPluginModule,
  type DiscoveredPluginCandidate,
  type LocalDiscoveryOptions,
  type LocalDiscoveryReport,
} from "./local-loader.js";
import type { ResolvedPatchConfig } from "./patch-loader.js";
import type { PluginVersionSnapshot, RollbackResult } from "./quarantine.js";
import type {
  DownloadVerifyOptions,
  InstallFromRegistryOptions,
  InstalledRegistryArtifact,
  PluginRegistryClient,
} from "./registry-client.js";

export interface ZenshiPluginHostOptions extends MicroSeamKernelOptions {
  readonly discovery?: LocalDiscoveryOptions;
  readonly patchConfig?: ResolvedPatchConfig;
  readonly registryClient?: PluginRegistryClient;
}

export interface LoadLocalSummary {
  readonly discovery: LocalDiscoveryReport;
  readonly mounted: readonly MountedPluginInfo[];
  readonly skippedDisabled: readonly string[];
  readonly declarativePlugins: readonly ZenshiPluginManifest[];
  readonly errors: readonly { readonly pluginId: string; readonly error: string }[];
}

interface TrackedFilePlugin {
  readonly pluginId: string;
  readonly entryPath: string;
  readonly pluginRootDir?: string;
  readonly manifest?: ZenshiPluginManifest;
  reloadEpoch: number;
}

/**
 * High-level plugin host integrating local zero-upload discovery, `.ts`/`.mjs` hot-reload,
 * declarative patch gating, fault isolation, rollback, and verified registry installs.
 */
export class ZenshiPluginHost {
  readonly kernel: MicroSeamKernel;
  readonly registryClient?: PluginRegistryClient;
  private readonly discoveryOptions: LocalDiscoveryOptions;
  private patchConfig?: ResolvedPatchConfig;
  private readonly trackedFiles = new Map<string, TrackedFilePlugin>();
  private readonly declarativeManifests = new Map<string, ZenshiPluginManifest>();

  constructor(options: ZenshiPluginHostOptions = {}) {
    this.kernel = new MicroSeamKernel(options);
    this.discoveryOptions = options.discovery ?? {};
    if (options.patchConfig) {
      this.patchConfig = options.patchConfig;
    }
    if (options.registryClient) {
      this.registryClient = options.registryClient;
    }
  }

  setPatchConfig(patchConfig: ResolvedPatchConfig): void {
    this.patchConfig = patchConfig;
  }

  getDeclarativeManifests(): readonly ZenshiPluginManifest[] {
    return Array.from(this.declarativeManifests.values());
  }

  async updateProviders(
    providers: readonly PluginProviderInfo[],
    groups: readonly PluginRoutingGroupInfo[] = [],
  ): Promise<void> {
    await this.kernel.updateProviders(providers, groups);
  }

  listSettingsPages(): readonly PluginSettingsPageSnapshot[] {
    return this.kernel.listSettingsPages();
  }

  getPluginConfig(pluginId: string): Readonly<Record<string, unknown>> {
    return this.kernel.getPluginConfig(pluginId);
  }

  async setPluginConfig(
    pluginId: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.kernel.setPluginConfig(pluginId, patch);
  }

  setSessionCompactor(
    compactor: (
      options?: PluginSessionCompactOptions,
    ) => Promise<PluginSessionCompactResult>,
  ): void {
    this.kernel.setSessionCompactor(compactor);
  }

  setSessionInfoProvider(
    provider: (
      sessionId?: string,
    ) => Promise<PluginSessionInfo | undefined> | PluginSessionInfo | undefined,
  ): void {
    this.kernel.setSessionInfoProvider(provider);
  }

  setSessionMessagesProvider(
    provider: (options?: {
      readonly sessionId?: string;
      readonly limit?: number;
    }) => Promise<readonly PluginSessionMessageSnapshot[]> | readonly PluginSessionMessageSnapshot[],
  ): void {
    this.kernel.setSessionMessagesProvider(provider);
  }

  setSessionCreator(
    creator: (options: PluginSessionCreateOptions) => Promise<PluginSessionCreateResult>,
  ): void {
    this.kernel.setSessionCreator(creator);
  }

  setSubagentsProvider(
    provider: (
      sessionId?: string,
    ) => Promise<readonly PluginSubagentInfo[]> | readonly PluginSubagentInfo[],
  ): void {
    this.kernel.setSubagentsProvider(provider);
  }

  setSessionSteerer(
    steerer: (
      text: string,
      options?: { readonly sessionId?: string; readonly interrupt?: boolean },
    ) => Promise<PluginSessionSendMessageResult>,
  ): void {
    this.kernel.setSessionSteerer(steerer);
  }

  async callPluginRpc(
    pluginId: string,
    method: string,
    payload?: unknown,
  ): Promise<PluginRpcCallResult> {
    return await this.kernel.callPluginRpc(pluginId, method, payload);
  }

  private isDisabledByPatch(pluginId: string): boolean {
    return this.patchConfig?.plugins[pluginId]?.disabled === true;
  }

  /**
   * Discover and mount all eligible local plugins and `.ts`/`.mjs` extensions.
   */
  async loadLocalPlugins(
    overrideDiscovery?: LocalDiscoveryOptions,
    live?: { readonly disabled: ReadonlySet<string>; readonly preserveMounted: boolean },
  ): Promise<LoadLocalSummary> {
    const discovery = discoverLocalPlugins({
      ...this.discoveryOptions,
      ...(overrideDiscovery ?? {}),
    });

    const mounted: MountedPluginInfo[] = [];
    const skippedDisabled: string[] = [];
    const declarativePlugins: ZenshiPluginManifest[] = [];
    const errors: { readonly pluginId: string; readonly error: string }[] = [];

    const allCandidates: readonly DiscoveredPluginCandidate[] = [
      ...discovery.plugins,
      ...discovery.extensions,
    ];

    const eligible = allCandidates.filter((candidate) => {
      const id = candidate.manifest?.id ?? candidate.id;
      const aliases = [id, `local.${id}`, `local.plugin.${id}`, `local.pkg.${id}`, `dev.plugin.${id}`, ...(candidate.legacyIds ?? [])];
      if (candidate.isExtensionFile) aliases.push(`local.extension.${id.slice(4)}`);
      else aliases.push(`local.${path.basename(candidate.directory)}`);
      if (aliases.some((alias) => this.isDisabledByPatch(alias) || live?.disabled.has(alias))) {
        skippedDisabled.push(id);
        return false;
      }
      return true;
    });
    if (live) {
      const next = new Map(eligible.map((candidate) => [candidate.id, candidate.entryPath]));
      this.declarativeManifests.clear();
      const pending: Promise<boolean>[] = [];
      for (const [id, file] of this.trackedFiles) {
        if (next.get(id) === file.entryPath) continue;
        this.trackedFiles.delete(id);
        pending.push(this.kernel.unmountPlugin(id));
      }
      await Promise.all(pending);
    }

    for (const candidate of eligible) {
      if (live?.preserveMounted && this.trackedFiles.has(candidate.id)) {
        if (candidate.manifest) this.declarativeManifests.set(candidate.id, candidate.manifest);
        continue;
      }

      if (candidate.manifest && candidate.manifest.kind === "declarative") {
        this.declarativeManifests.set(candidate.manifest.id, candidate.manifest);
        declarativePlugins.push(candidate.manifest);
        continue;
      }

      if (!candidate.entryPath) {
        continue;
      }

      try {
        const info = await this.loadFromFile(
          candidate.entryPath,
          candidate.id,
          candidate.manifest,
          candidate.directory,
        );
        mounted.push(info);
        if (candidate.manifest) {
          this.declarativeManifests.set(candidate.manifest.id, candidate.manifest);
        }
      } catch (err: unknown) {
        const previous = this.trackedFiles.get(candidate.id);
        if (previous?.manifest && this.kernel.hasPlugin(candidate.id)) {
          this.declarativeManifests.set(candidate.id, previous.manifest);
        }
        errors.push({
          pluginId: candidate.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      discovery,
      mounted,
      skippedDisabled,
      declarativePlugins,
      errors,
    };
  }

  /**
   * Load and mount a single local `.ts` / `.mjs` / `.js` plugin or extension file.
   */
  async loadFromFile(
    entryPath: string,
    pluginId: string,
    manifest?: ZenshiPluginManifest,
    pluginRootDir?: string,
  ): Promise<MountedPluginInfo> {
    const existing = this.trackedFiles.get(pluginId);
    const nextEpoch = (existing?.reloadEpoch ?? 0) + 1;
    const { loaded, restore } = await prepareLocalPluginModule(entryPath, nextEpoch, pluginRootDir);
    const options = {
      ...(manifest ? { manifest } : {}),
      entryPath: loaded.entryPath,
      version: manifest?.version ?? `0.0.0-reload.${nextEpoch}`,
    };
    const previous = existing && this.kernel.hasPlugin(pluginId)
      ? this.kernel.getPluginHealth(pluginId).lastKnownGood
      : undefined;
    let info: MountedPluginInfo;
    try {
      info = existing
        ? await this.kernel.hotSwapPlugin(pluginId, loaded.plugin, options)
        : await this.kernel.mountPlugin(loaded.plugin, { pluginId, ...options });
    } catch (error) {
      restore();
      // Failed activation already disposed the candidate. Re-activate the known
      // good export without reading the replacement from disk or releasing quarantine.
      if (previous?.pluginExport && this.trackedFiles.get(pluginId) === existing &&
          !this.kernel.hasPlugin(pluginId) && !this.kernel.quarantine.isBlocked(pluginId)) {
        try {
          await this.kernel.mountPlugin(previous.pluginExport, {
            pluginId, version: previous.version, manifest: previous.manifest,
            entryPath: previous.entryPath, recordKnownGood: false,
          });
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], `Plugin reload failed: ${String(error)}. Rollback failed: ${String(rollbackError)}`);
        }
      }
      throw error;
    }

    this.trackedFiles.set(pluginId, {
      pluginId,
      entryPath: loaded.entryPath,
      pluginRootDir,
      ...(manifest ? { manifest } : {}),
      reloadEpoch: nextEpoch,
    });

    return info;
  }

  /**
   * Hot-reload an already-loaded local `.ts` / `.mjs` extension or plugin (backing `/reload`).
   * Cleans up the previous instance in strict LIFO order and imports the latest source from disk.
   */
  async reloadPlugin(pluginId: string): Promise<MountedPluginInfo> {
    const tracked = this.trackedFiles.get(pluginId);
    if (!tracked) {
      throw new Error(`Cannot reload plugin "${pluginId}": no tracked local entry file.`);
    }
    return this.loadFromFile(tracked.entryPath, pluginId, tracked.manifest, tracked.pluginRootDir);
  }

  /**
   * Hot-reload every tracked local file-backed plugin/extension.
   */
  async reloadAll(): Promise<{
    readonly reloaded: readonly MountedPluginInfo[];
    readonly errors: readonly { readonly pluginId: string; readonly error: string }[];
  }> {
    const reloaded: MountedPluginInfo[] = [];
    const errors: { readonly pluginId: string; readonly error: string }[] = [];

    for (const pluginId of Array.from(this.trackedFiles.keys())) {
      try {
        reloaded.push(await this.reloadPlugin(pluginId));
      } catch (err: unknown) {
        errors.push({
          pluginId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { reloaded, errors };
  }

  /**
   * Roll back a broken or quarantined plugin to its last-known-good recorded version.
   */
  async rollbackPlugin(pluginId: string): Promise<RollbackResult> {
    return this.kernel.rollbackPlugin(pluginId, async (snapshot: PluginVersionSnapshot): Promise<PluginModuleExport> => {
      if (snapshot.entryPath) {
        const tracked = this.trackedFiles.get(pluginId);
        const nextEpoch = (tracked?.reloadEpoch ?? 0) + 1;
        const loaded = await loadLocalPluginModule(
          snapshot.entryPath, nextEpoch,
          tracked?.entryPath === snapshot.entryPath ? tracked.pluginRootDir : undefined,
        );
        return loaded.plugin;
      }
      throw new Error(`No entryPath or pluginExport on snapshot for "${pluginId}@${snapshot.version}".`);
    });
  }

  /**
   * Download, verify (Ed25519 + SHA-256 + revocation), cache, and lock a plugin from the backend registry.
   */
  async installFromRegistry(
    pluginId: string,
    version: string,
    options: InstallFromRegistryOptions & DownloadVerifyOptions,
  ): Promise<InstalledRegistryArtifact> {
    if (!this.registryClient) {
      throw new Error("No registryClient configured on ZenshiPluginHost.");
    }
    return this.registryClient.installVerifiedArtifact(pluginId, version, options);
  }

  async dispose(): Promise<void> {
    this.trackedFiles.clear();
    this.declarativeManifests.clear();
    await this.kernel.dispose();
  }
}
