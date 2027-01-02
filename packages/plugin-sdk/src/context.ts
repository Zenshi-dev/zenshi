/**
 * Frozen v1 host facade (`PluginContext`) and plugin authoring helper (`definePlugin`).
 */

import type { Disposable, DisposeFn, EffectScope } from "./disposable.js";
import type { PluginCapabilitiesDecl } from "./manifest.js";
import type { SeamToken } from "./seam.js";
import type { ApiVersionString, CapabilityId } from "./version.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface PluginLogger {
  debug(message: string, meta?: Readonly<Record<string, unknown>>): void;
  info(message: string, meta?: Readonly<Record<string, unknown>>): void;
  warn(message: string, meta?: Readonly<Record<string, unknown>>): void;
  error(message: string, meta?: Readonly<Record<string, unknown>>): void;
}

export interface PluginJsonSchema {
  readonly type?: string;
  readonly description?: string;
  readonly properties?: Readonly<Record<string, PluginJsonSchema>>;
  readonly required?: readonly string[];
  readonly items?: PluginJsonSchema;
  readonly enum?: readonly (string | number | boolean)[];
  readonly additionalProperties?: boolean | PluginJsonSchema;
}

export interface PluginToolExecutionContext {
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly sessionId?: string;
}

export interface PluginToolResult {
  readonly content: string;
  readonly isError?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface PluginToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: PluginJsonSchema;
  execute(
    args: Readonly<Record<string, unknown>>,
    context: PluginToolExecutionContext,
  ): Promise<PluginToolResult> | PluginToolResult;
}

export interface PluginCommandContext {
  readonly args: readonly string[];
  readonly rawInput: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
}

export interface PluginCommandResult {
  readonly output?: string;
  readonly handled?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface PluginCommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly usage?: string;
  readonly aliases?: readonly string[];
  execute(
    context: PluginCommandContext,
  ): Promise<PluginCommandResult | void> | PluginCommandResult | void;
}

export type PluginHookEvent =
  | "session:start"
  | "session:end"
  | "session:idle"
  | "turn:before"
  | "turn:after"
  | "turn:complete"
  | "step:before"
  | "subagent:start"
  | "subagent:end"
  | "tool:before"
  | "tool:after"
  | "context:transform"
  | "request:beforeSend"
  | "request:afterError"
  | "config:changed"
  | "providers:updated"
  | "plugin:reload"
  | (string & {});

export interface StepBeforeHookData {
  readonly sessionId: string;
  readonly turn: number;
  readonly step: number;
  readonly providerId: string;
  readonly model: string;
  readonly callCount: number;
  readonly callsByProvider: Readonly<Record<string, number>>;
  readonly isSubagent: boolean;
  readonly parentSessionId?: string;
}

export interface SubagentStartHookData {
  readonly id: string;
  readonly runId: string;
  readonly name: string;
  readonly parentSessionId: string;
  readonly providerId?: string;
  readonly model?: string;
}

export interface SubagentEndHookData {
  readonly id: string;
  readonly runId: string;
  readonly name: string;
  readonly parentSessionId: string;
  readonly stopReason?: string;
  readonly lastAssistantText?: string;
}

export interface PluginProviderInfo {
  /** Stable provider/endpoint ID matching `providerId` / `endpointId` in `request:beforeSend`. */
  readonly id: string;
  /** Endpoint display name, falling back to its ID. */
  readonly name: string;
  /** User-defined provider name, when configured. */
  readonly providerLabel?: string;
  /** Canonical model name configured for this provider/endpoint. */
  readonly model: string;
  /** Wire protocol dialect (`openai-chat`, `openai-responses`, `anthropic-messages`, `gemini`). */
  readonly protocol: string;
  /** Upstream base URL (safe metadata only; never exposes API keys or secrets). */
  readonly baseUrl?: string;
  /** Whether this provider is currently enabled in routing. */
  readonly enabled: boolean;
  readonly tier?: "fast" | "balanced" | "flagship";
  readonly billing?: "local" | "free" | "subscription" | "included" | "payg";
  /** Routing group IDs referencing this provider/endpoint. */
  readonly groupIds?: readonly string[];
}

export interface PluginRoutingGroupInfo {
  readonly id: string;
  readonly strategy: string;
  readonly endpointIds: readonly string[];
  readonly description?: string;
}

export type PluginProvidersChangeListener = (
  providers: readonly PluginProviderInfo[],
  groups: readonly PluginRoutingGroupInfo[],
) => void;

export interface PluginProvidersFacade {
  list(): readonly PluginProviderInfo[];
  get(id: string): PluginProviderInfo | undefined;
  listGroups(): readonly PluginRoutingGroupInfo[];
  onChange(listener: PluginProvidersChangeListener): Disposable;
}

export type PluginConfigChangeListener<T = Record<string, unknown>> = (
  next: Readonly<T>,
  prev: Readonly<T>,
) => void;

export interface PluginConfigFacade {
  get<T = Record<string, unknown>>(): Readonly<T>;
  get<T = unknown>(key: string, defaultValue?: T): T;
  set(patch: Readonly<Record<string, unknown>>): Promise<void>;
  set(key: string, value: unknown): Promise<void>;
  onChange<T = Record<string, unknown>>(
    listener: PluginConfigChangeListener<T>,
  ): Disposable;
}

export interface PluginSettingsSelectOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

export interface PluginSettingsProviderColumn {
  readonly key: string;
  readonly label: string;
  readonly type: "boolean" | "string" | "number" | "select";
  readonly placeholder?: string;
  readonly defaultValue?: unknown;
  readonly options?: readonly PluginSettingsSelectOption[];
}

export interface PluginSettingsField {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly type: "boolean" | "string" | "number" | "select" | "multi-select" | "provider-table";
  readonly section?: string;
  readonly placeholder?: string;
  readonly defaultValue?: unknown;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly PluginSettingsSelectOption[];
  /** Per-provider row columns when `type === "provider-table"`. Stored under `config[key][providerId][col.key]`. */
  readonly columns?: readonly PluginSettingsProviderColumn[];
}

export interface PluginSettingsPageDefinition {
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly fields?: readonly PluginSettingsField[];
  /** Optional custom standalone HTML page rendered inside a sandboxed iframe with `window.zenshiPlugin` bridge. */
  readonly html?: string;
}

export interface PluginSettingsPageSnapshot extends PluginSettingsPageDefinition {
  readonly pluginId: string;
}

export interface RequestBeforeSendHookData {
  readonly providerId: string;
  readonly endpointId: string;
  readonly groupId: string;
  readonly model: string;
  readonly protocol: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly sessionId?: string;
  readonly attempt: number;
}

export interface RequestAfterErrorHookData {
  readonly providerId: string;
  readonly endpointId: string;
  readonly groupId: string;
  readonly model: string;
  readonly protocol: string;
  readonly statusCode?: number;
  readonly errorCode: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly attempt: number;
  readonly maxRetries: number | null;
  readonly sessionId?: string;
}

export interface PluginSessionCompactOptions {
  readonly customInstructions?: string;
  readonly reason?: "manual" | "auto" | "overflow";
}

export interface PluginSessionCompactResult {
  readonly compacted: boolean;
  readonly summary?: string;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly reason?: string;
}

export interface PluginSessionSendMessageResult {
  readonly queued: boolean;
  readonly reason?: string;
}

export interface PluginSessionInfo {
  readonly id: string;
  readonly cwd: string;
  readonly groupId?: string;
  readonly providerId?: string;
  readonly model: string;
  readonly reasoningEffort?: string;
  readonly status: "idle" | "running";
  readonly callCount: number;
  readonly callsByProvider: Readonly<Record<string, number>>;
  readonly turnCount: number;
  readonly queuedCount: number;
  readonly isSubagent: boolean;
  readonly parentSessionId?: string;
}

export interface PluginSessionMessageSnapshot {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly providerId?: string;
  readonly model?: string;
  readonly interrupted?: boolean;
  readonly timestamp: number;
}

export interface PluginSessionCreateOptions {
  readonly cwd?: string;
  readonly groupId?: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly initialPrompt?: string;
  readonly start?: boolean;
  readonly parentSessionId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface PluginSessionCreateResult {
  readonly ok: boolean;
  readonly sessionId?: string;
  readonly error?: string;
}

export interface PluginSubagentInfo {
  readonly id: string;
  readonly runId: string;
  readonly name: string;
  readonly status: string;
  readonly parentSessionId: string;
  readonly providerId?: string;
  readonly model?: string;
}

export type PluginRpcHandler = (
  payload: unknown,
  context: {
    readonly method: string;
    readonly signal: AbortSignal;
  },
) => Promise<unknown> | unknown;

export interface PluginRpcFacade {
  /** Register a host-guarded RPC method callable by UI surfaces via `window.zenshiPlugin.call(method, payload)`. */
  handle(method: string, handler: PluginRpcHandler): Disposable;
}

export interface PluginRpcCallResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

export interface PluginLlmCompleteOptions {
  readonly prompt: string;
  readonly system?: string;
  /** Target routing group/model id; defaults to `"auxiliary"` tier or active session model. */
  readonly model?: string;
  /** Prefer lightweight auxiliary model (`"auxiliary"`) or primary chat model (`"primary"`). */
  readonly tier?: "auxiliary" | "primary";
  readonly maxTokens?: number;
  readonly temperature?: number;
}

export interface PluginLlmCompleteResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly model?: string;
  readonly error?: string;
}

export interface PluginLlmFacade {
  /** Run a host-proxied completion using Zenshi's configured models without exposing API keys. */
  complete(options: PluginLlmCompleteOptions): Promise<PluginLlmCompleteResult>;
}

export type PluginUiToastStatus = "info" | "success" | "warning" | "error" | "loading";

export interface PluginUiToastDescriptor {
  readonly id?: string;
  readonly message: string;
  readonly status?: PluginUiToastStatus;
  readonly durationMs?: number;
  readonly dismissible?: boolean;
}

export interface PluginUiToastSnapshot {
  readonly id: string;
  readonly pluginId: string;
  readonly message: string;
  readonly status: PluginUiToastStatus;
  readonly durationMs?: number;
  readonly dismissible?: boolean;
  readonly updatedAt: number;
}

export interface PluginUiToastFacade {
  show(toast: PluginUiToastDescriptor | string): string;
  update(id: string, patch: Partial<Omit<PluginUiToastDescriptor, "id">>): boolean;
  dismiss(id?: string): boolean;
}

export type PluginComposerActionPlacement = "menu" | "toolbar-left" | "toolbar-right" | "sidebar";
export type PluginPanelPlacement = "modal" | "popover" | "drawer-right" | "composer-above";

export type PluginSidebarContext =
  | { readonly slot: "sidebar.navigation" | "sidebar.footer"; readonly slotId: string }
  | { readonly slot: "sidebar.project.actions"; readonly slotId: string; readonly projectId: string; readonly cwd: string }
  | { readonly slot: "sidebar.session.actions"; readonly slotId: string; readonly projectId: string; readonly cwd: string; readonly sessionId: string };

export interface PluginComposerDraftSnapshot {
  /** Present only for a sidebar trigger. Its empty, unsynced snapshot never replaces the editor draft. */
  readonly sidebar?: PluginSidebarContext;
  /** False on the host's initial placeholder. A synchronized empty draft has `synced: true`. */
  readonly synced?: boolean;
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectedText: string;
  readonly sessionId?: string;
  readonly version?: number;
}

export type PluginComposerEditDirective =
  | {
      readonly action: "insert" | "replaceSelection" | "replaceAll";
      readonly text: string;
      readonly cursor?: number;
      readonly notice?: string;
      readonly expectedSessionId?: string;
      readonly expectedVersion?: number;
      readonly toast?: PluginUiToastDescriptor;
    }
  | {
      readonly action: "setCursor";
      readonly cursor: number;
      readonly notice?: string;
      readonly expectedSessionId?: string;
      readonly expectedVersion?: number;
      readonly toast?: PluginUiToastDescriptor;
    }
  | {
      readonly action: "openPanel";
      readonly title: string;
      readonly html: string;
      readonly panelId?: string;
      readonly width?: number;
      readonly height?: number;
      readonly placement?: PluginPanelPlacement;
      readonly closable?: boolean;
      readonly notice?: string;
      readonly toast?: PluginUiToastDescriptor;
    }
  | {
      readonly action: "closePanel";
      readonly panelId?: string;
      readonly notice?: string;
      readonly toast?: PluginUiToastDescriptor;
    }
  | {
      readonly action: "noop";
      readonly notice?: string;
      readonly toast?: PluginUiToastDescriptor;
    };

export interface PluginComposerActionDefinition {
  readonly id: string;
  readonly label: string;
  readonly tooltip?: string;
  /** Optional sandboxed HTML panel opened directly when triggered (backed by `window.zenshiPlugin.call`). */
  readonly panelHtml?: string;
  readonly icon?: string;
  readonly placement?: PluginComposerActionPlacement;
  readonly defaultPinned?: boolean;
  /** Optional sibling action ID opened as this action's settings from the host context menu. */
  readonly settingsActionId?: string;
  /** When true, hide this action's duplicate row in the `+` menu while pinned to the toolbar. */
  readonly hideMenuWhenPinned?: boolean;
  readonly shortcut?: string;
  readonly order?: number;
  readonly loadingLabel?: string;
  readonly allowConcurrent?: boolean;
  readonly onTrigger: (
    draft: PluginComposerDraftSnapshot,
  ) => Promise<PluginComposerEditDirective | void> | PluginComposerEditDirective | void;
}

export interface PluginComposerActionSnapshot {
  readonly id: string;
  readonly pluginId: string;
  readonly label: string;
  readonly tooltip?: string;
  readonly panelHtml?: string;
  readonly icon?: string;
  readonly placement?: PluginComposerActionPlacement;
  readonly defaultPinned?: boolean;
  readonly settingsActionId?: string;
  readonly hideMenuWhenPinned?: boolean;
  readonly shortcut?: string;
  readonly order?: number;
  readonly loadingLabel?: string;
  readonly allowConcurrent?: boolean;
}

export interface PluginUiDraftApplyResult {
  readonly applied: boolean;
  readonly reason?: string;
  readonly draft: PluginComposerDraftSnapshot;
}

export type PluginUiDraftChangeListener = (draft: PluginComposerDraftSnapshot) => void;

export interface PluginUiDraftFacade {
  /** Last host snapshot. Composer actions synchronize it before entering `onTrigger`. */
  get(): PluginComposerDraftSnapshot;
  apply(directive: PluginComposerEditDirective): PluginUiDraftApplyResult;
  /** Observe accepted snapshots and host edits/undo. No initial replay or per-keystroke stream. */
  watch(listener: PluginUiDraftChangeListener): Disposable;
  undo(sessionId?: string): PluginUiDraftApplyResult;
}

export type PluginUiSlotLocation =
  | "composer.above"
  | "composer.below"
  | "titlebar.right"
  | "statusbar.left"
  | "statusbar.right"
  | "contextMenu.message"
  | "contextMenu.composer"
  | PluginSidebarContext["slot"];

export interface PluginUiSlotDefinition {
  readonly id: string;
  readonly slot: PluginUiSlotLocation;
  readonly kind: "button" | "badge" | "chip" | "menuItem";
  readonly label: string;
  readonly tooltip?: string;
  readonly icon?: string;
  readonly tone?: "neutral" | "primary" | "success" | "warning" | "danger";
  readonly order?: number;
  readonly priority?: number;
  readonly actionId?: string;
}

export interface PluginUiSlotSnapshot extends PluginUiSlotDefinition {
  readonly pluginId: string;
}

export interface PluginMascotPoseDefinition {
  readonly frames: readonly string[];
  readonly fps?: number;
  readonly loop?: boolean;
}

export interface PluginMascotDefinition {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly width?: number;
  readonly height?: number;
  readonly defaultFps?: number;
  readonly spriteSheet?: string;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
  readonly staticFrame?: string;
  readonly poses: Readonly<Record<string, PluginMascotPoseDefinition>>;
}

export interface PluginMascotSnapshot extends PluginMascotDefinition {
  readonly pluginId: string;
}

export interface PluginPanelOpenOptions {
  readonly panelId?: string;
  readonly title: string;
  readonly html: string;
  readonly width?: number;
  readonly height?: number;
  readonly placement?: PluginPanelPlacement;
  readonly closable?: boolean;
}

export interface PluginUiFacade {
  /** Register a declarative action button/item inside the chat composer toolbar. */
  registerComposerAction(action: PluginComposerActionDefinition): Disposable;
  /** Ephemeral status toasts with show / update / dismiss lifecycle. */
  readonly toast: PluginUiToastFacade;
  /** Guarded composer draft read / CAS apply / watch / undo facade. */
  readonly draft: PluginUiDraftFacade;
  /** Register a declarative UI slot item (`composer.above`, `composer.below`, etc.). */
  registerSlot(slot: PluginUiSlotDefinition): Disposable;
  /** Register a custom animated mascot companion. */
  registerMascot(mascot: PluginMascotDefinition): Disposable;
  /** Programmatically open a sandboxed plugin panel. */
  openPanel(options: PluginPanelOpenOptions): string;
  /** Programmatically close a sandboxed plugin panel by id (or active panel if omitted). */
  closePanel(panelId?: string): boolean;
}

export interface PluginSessionFacade {
  /** Trigger host-guarded session compaction with re-entrancy protection and timeout isolation. */
  compact(options?: PluginSessionCompactOptions): Promise<PluginSessionCompactResult>;
  /** Queue a guarded follow-up user message into the active session (e.g. for custom auto-continue plugins). */
  sendMessage?(text: string): Promise<PluginSessionSendMessageResult>;
  /** Inspect the current session. A supplied ID must match it or the result is undefined. */
  getInfo?(sessionId?: string): Promise<PluginSessionInfo | undefined>;
  /** Read recent messages from the current session. An unmatched ID returns an empty list. */
  getMessages?(options?: {
    readonly sessionId?: string;
    readonly limit?: number;
  }): Promise<readonly PluginSessionMessageSnapshot[]>;
  /** Create a new host-managed session (guarded against re-entrancy and runaway loops). */
  create?(options: PluginSessionCreateOptions): Promise<PluginSessionCreateResult>;
  /** List subagents and swarm workers owned by the session. */
  listSubagents?(sessionId?: string): Promise<readonly PluginSubagentInfo[]>;
  /** Inject a mid-turn steering instruction into the session, optionally interrupting the current step. */
  steer?(
    text: string,
    options?: { readonly sessionId?: string; readonly interrupt?: boolean },
  ): Promise<PluginSessionSendMessageResult>;
}

export interface PluginHookPayload {
  readonly event: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly signal?: AbortSignal;
}

export interface PluginHookResult {
  readonly cancel?: boolean;
  readonly reason?: string;
  readonly patch?: Readonly<Record<string, unknown>>;
  /** Optional modified request body returned directly by `request:beforeSend` hooks. */
  readonly body?: unknown;
  /** Optional header overrides returned directly by `request:beforeSend` hooks. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Optional target URL override returned directly by `request:beforeSend` hooks. */
  readonly url?: string;
  /** Optional control decision returned by `request:afterError` or `turn:complete` / `session:idle` hooks. */
  readonly action?: "retry" | "abort" | "continue" | "default";
  /** Optional follow-up prompt returned by `turn:complete` / `session:idle` hooks when `action === "continue"`. */
  readonly continuePrompt?: string;
  /** Optional prompt instruction appended cleanly by `step:before` hooks for that step. */
  readonly injectPrompt?: string;
  /** Optional backoff delay override in ms returned by `request:afterError` hooks (clamped to 0..60000). */
  readonly delayMs?: number;
  /** Optional request to run guarded session compaction before retrying from `request:afterError`. */
  readonly compactFirst?: boolean;
}

export type PluginHookHandler = (
  payload: PluginHookPayload,
) => Promise<PluginHookResult | void> | PluginHookResult | void;

export interface PluginStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  keys(): Promise<readonly string[]>;
  clear(): Promise<void>;
}

export interface PluginCapabilitiesFacade {
  has(capability: CapabilityId): boolean;
  list(): readonly string[];
}

export type SeamConsumerHandler<T> = (
  impl: T,
  consumerScope: EffectScope,
) => void | DisposeFn | Disposable | Promise<void | DisposeFn | Disposable>;

export interface PluginContext {
  readonly pluginId: string;
  readonly apiVersion: ApiVersionString;
  readonly hostVersion: string;
  readonly logger: PluginLogger;
  readonly capabilities: PluginCapabilitiesFacade;
  readonly storage: PluginStorage;
  readonly providers: PluginProvidersFacade;
  readonly config: PluginConfigFacade;
  readonly session: PluginSessionFacade;
  readonly llm?: PluginLlmFacade;
  readonly ui?: PluginUiFacade;
  readonly rpc?: PluginRpcFacade;
  readonly invalidated: boolean;
  onDispose(fn: DisposeFn): Disposable;
  provide<T>(seam: SeamToken<T>, impl: T): Disposable;
  consume<T>(seam: SeamToken<T>, handler: SeamConsumerHandler<T>): Disposable;
  registerTool(tool: PluginToolDefinition): Disposable;
  registerCommand(cmd: PluginCommandDefinition): Disposable;
  registerHook(event: PluginHookEvent, handler: PluginHookHandler): Disposable;
  registerSettingsPage(page: PluginSettingsPageDefinition): Disposable;
}

export type PluginActivateReturn =
  | void
  | DisposeFn
  | Disposable
  | Promise<void | DisposeFn | Disposable>;

export type PluginActivateFn = (ctx: PluginContext) => PluginActivateReturn;

export interface PluginDefinition {
  readonly id?: string;
  readonly apiVersion?: ApiVersionString;
  readonly capabilities?: PluginCapabilitiesDecl;
  readonly activate: PluginActivateFn;
}

export type PluginModuleExport = PluginActivateFn | PluginDefinition;

/**
 * Define a Zenshi plugin from an activation factory or structured definition object.
 */
export function definePlugin(
  factoryOrDefinition: PluginActivateFn | PluginDefinition,
): PluginDefinition {
  if (typeof factoryOrDefinition === "function") {
    return Object.freeze({
      activate: factoryOrDefinition,
    });
  }
  if (
    typeof factoryOrDefinition !== "object" ||
    factoryOrDefinition === null ||
    typeof factoryOrDefinition.activate !== "function"
  ) {
    throw new TypeError("definePlugin() expects an activation function or an object with an activate(ctx) method.");
  }
  return Object.freeze({ ...factoryOrDefinition });
}

/**
 * Normalize a raw plugin module export (function or PluginDefinition) into a PluginDefinition.
 */
export function normalizePluginExport(value: unknown): PluginDefinition {
  if (typeof value === "function") {
    return definePlugin(value as PluginActivateFn);
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "activate" in value &&
    typeof (value as { activate?: unknown }).activate === "function"
  ) {
    return definePlugin(value as PluginDefinition);
  }
  throw new TypeError(
    "Plugin module must export an activation function or a PluginDefinition created with definePlugin().",
  );
}
