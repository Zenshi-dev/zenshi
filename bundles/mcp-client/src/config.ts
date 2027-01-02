import fs from "node:fs";
import { McpClient } from "./client.js";
import { mcpFailureDetail, parseMcpTimeouts } from "./timeouts.js";
import type {
  McpConfigFile,
  McpImplementation,
  McpServerConfig,
  NamespacedMcpTool,
} from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Expand `${VAR_NAME}` references using `env` (unresolved placeholders become empty strings).
 */
function interpolateEnv(value: string, env: Readonly<Record<string, string | undefined>>): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, key: string) => env[key] ?? "");
}

function interpolateStringMap(
  raw: Record<string, unknown>,
  fieldLabel: string,
  env: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") {
      throw new Error(`Invalid ${fieldLabel} entry "${k}": expected string.`);
    }
    out[k] = interpolateEnv(v, env);
  }
  return out;
}

/**
 * Parse and validate an `mcp_config.json` document supporting both stdio
 * (`command` + `args` + `env`) and Streamable HTTP (`url` + `headers`) entries.
 */
export function parseMcpConfigJson(
  jsonText: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): McpConfigFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Invalid mcp_config.json syntax.");
  }

  if (!isRecord(parsed) || !isRecord(parsed["mcpServers"])) {
    throw new Error('mcp_config.json must contain a top-level "mcpServers" object.');
  }

  const servers: Record<string, McpServerConfig> = Object.create(null);

  for (const [serverName, rawEntry] of Object.entries(parsed["mcpServers"])) {
    if (!serverName.trim()) {
      throw new Error("mcpServers contains an empty server name.");
    }
    if (!isRecord(rawEntry)) {
      throw new Error(`mcpServers["${serverName}"] must be an object.`);
    }

    const disabled = rawEntry["disabled"] === true;
    const timeouts = parseMcpTimeouts(rawEntry);
    for (const key of ["headers", "env"]) {
      if (rawEntry[key] !== undefined && !isRecord(rawEntry[key])) {
        throw new Error(`mcpServers["${serverName}"].${key} must be an object.`);
      }
    }

    const rawType = rawEntry["type"];
    if (
      rawType !== undefined &&
      rawType !== "http" &&
      rawType !== "streamable-http" &&
      rawType !== "sse" &&
      rawType !== "stdio"
    ) {
      // Ignore benign transport type metadata; only warn/error if non-string
      if (typeof rawType !== "string") {
        throw new Error(`mcpServers["${serverName}"].type must be a string when provided.`);
      }
    }

    const hasCommand = typeof rawEntry["command"] === "string" && rawEntry["command"].trim().length > 0;
    const rawUrl =
      typeof rawEntry["url"] === "string" && rawEntry["url"].trim().length > 0
        ? rawEntry["url"]
        : typeof rawEntry["serverUrl"] === "string" && rawEntry["serverUrl"].trim().length > 0
          ? rawEntry["serverUrl"]
          : undefined;
    const hasUrl = rawUrl !== undefined;

    if (hasCommand && hasUrl) {
      throw new Error(
        `mcpServers["${serverName}"] cannot declare both "command" (stdio) and "url"/"serverUrl" (http).`,
      );
    }
    if (!hasCommand && !hasUrl) {
      throw new Error(
        `mcpServers["${serverName}"] must declare either "command" (stdio) or "url"/"serverUrl" (http).`,
      );
    }

    if (hasCommand) {
      const command = interpolateEnv(rawEntry["command"] as string, env);
      let args: readonly string[] | undefined;
      if (rawEntry["args"] !== undefined) {
        if (!Array.isArray(rawEntry["args"]) || !rawEntry["args"].every((a) => typeof a === "string")) {
          throw new Error(`mcpServers["${serverName}"].args must be an array of strings.`);
        }
        args = (rawEntry["args"] as string[]).map((a) => interpolateEnv(a, env));
      }
      const entryEnv = isRecord(rawEntry["env"])
        ? interpolateStringMap(rawEntry["env"], `mcpServers["${serverName}"].env`, env)
        : undefined;
      const cwd =
        typeof rawEntry["cwd"] === "string"
          ? interpolateEnv(rawEntry["cwd"], env)
          : undefined;

      servers[serverName] = {
        transport: "stdio",
        command,
        ...(args ? { args } : {}),
        ...(entryEnv ? { env: entryEnv } : {}),
        ...(cwd ? { cwd } : {}),
        ...(disabled ? { disabled: true } : {}),
        ...timeouts,
      };
    } else {
      const url = interpolateEnv(rawUrl as string, env);
      // Validate URL
      try {
        const parsedUrl = new URL(url);
        if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || parsedUrl.username || parsedUrl.password) {
          throw new Error();
        }
      } catch {
        throw new Error(`mcpServers["${serverName}"].url must be HTTP(S) without embedded credentials.`);
      }

      const headers = isRecord(rawEntry["headers"])
        ? interpolateStringMap(rawEntry["headers"], `mcpServers["${serverName}"].headers`, env)
        : undefined;

      servers[serverName] = {
        transport: "http",
        url,
        ...(headers ? { headers } : {}),
        ...(disabled ? { disabled: true } : {}),
        ...timeouts,
      };
    }
  }

  return { mcpServers: servers };
}

/**
 * Read and validate an `mcp_config.json` file from disk.
 */
export function loadMcpConfigFile(
  filePath: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): McpConfigFile {
  const raw = fs.readFileSync(filePath, "utf8");
  return parseMcpConfigJson(raw, env);
}

/**
 * Lifecycle manager coordinating multiple configured {@link McpClient} instances,
 * collecting namespaced `mcp_<server>_<tool>` tools, and guaranteeing clean disposal.
 */
export class McpClientManager {
  private readonly clients = new Map<string, McpClient>();
  private readonly serverErrors = new Map<string, string>();
  private readonly clientInfo?: McpImplementation;
  private readonly catalog = new Map<string, readonly NamespacedMcpTool[]>();
  private readonly changed = new Set<string>();
  private changeTimer?: NodeJS.Timeout;
  private onChanges?: (names: readonly string[]) => void;

  private register(name: string, client: McpClient): void {
    this.clients.set(name, client);
    this.serverErrors.delete(name);
    client.onNotification(({ method }) => {
      if (method !== "notifications/tools/list_changed" || this.clients.get(name) !== client) return;
      this.changed.add(name);
      this.scheduleChanges();
    });
  }

  private scheduleChanges(): void {
    if (!this.onChanges || !this.changed.size || this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined;
      const names = [...this.changed];
      this.changed.clear();
      this.onChanges?.(names);
    }, 250);
    this.changeTimer.unref?.();
  }

  /** Listen only on initialized sessions. Notifications invalidate discovery, never execute tools. */
  public watchToolChanges(listener: (names: readonly string[]) => void): void {
    this.onChanges = listener;
    this.scheduleChanges();
    for (const client of this.clients.values()) {
      if (client.serverInfo?.capabilities.tools?.["listChanged"] === true) {
        client.transport.startNotifications?.();
      }
    }
  }

  constructor(clientInfo?: McpImplementation) {
    this.clientInfo = clientInfo;
  }

  /**
   * Connect and initialize all enabled servers declared in `config` (strict mode: throws on first failure).
   */
  public async connectAll(config: McpConfigFile, signal?: AbortSignal): Promise<void> {
    const entries = Object.entries(config.mcpServers).filter(([, cfg]) => !cfg.disabled);
    for (const [name, cfg] of entries) {
      if (this.clients.has(name)) {
        throw new Error(`MCP server "${name}" is already registered in manager.`);
      }
      const client = McpClient.fromConfig(name, cfg, this.clientInfo);
      try {
        await client.initialize(signal);
        this.register(name, client);
      } catch (err) {
        this.serverErrors.set(name, `initialize: ${mcpFailureDetail(err)}`);
        await client.dispose().catch(() => undefined);
        throw err;
      }
    }
  }

  /**
   * Fault-isolated multi-server startup: connects all healthy servers in parallel
   * while recording per-server errors instead of aborting sibling servers.
   */
  public async connectAllSettled(
    config: McpConfigFile,
    signal?: AbortSignal,
  ): Promise<{
    readonly connected: readonly string[];
    readonly errors: Readonly<Record<string, string>>;
  }> {
    const entries = Object.entries(config.mcpServers).filter(([, cfg]) => !cfg.disabled);
    await Promise.all(
      entries.map(async ([name, cfg]) => {
        if (this.clients.has(name)) return;
        let client: McpClient | undefined;
        try {
          signal?.throwIfAborted();
          client = McpClient.fromConfig(name, cfg, this.clientInfo);
          await client.initialize(signal);
          this.register(name, client);
        } catch (err) {
          this.serverErrors.set(name, `initialize: ${mcpFailureDetail(err)}`);
          await client?.dispose().catch(() => undefined);
        }
      }),
    );
    return {
      connected: [...this.clients.keys()],
      errors: Object.fromEntries(this.serverErrors.entries()),
    };
  }

  public getServerErrors(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.serverErrors.entries());
  }

  public getClient(serverName: string): McpClient | undefined {
    return this.clients.get(serverName);
  }

  public listServerNames(): readonly string[] {
    return [...this.clients.keys()];
  }

  /** Discover independently so an unavailable tools/list cannot hide healthy siblings.
   * On refresh keep the previous snapshot until the affected server answers successfully. */
  public async discoverTools(names = this.listServerNames(), signal?: AbortSignal): Promise<readonly NamespacedMcpTool[]> {
    await Promise.all(names.map(async (name) => {
      const client = this.clients.get(name);
      if (!client) return;
      try {
        const tools = await client.toCoreTools(signal);
        if (this.clients.get(name) !== client) return;
        this.catalog.set(name, tools);
        this.serverErrors.delete(name);
      } catch (err) {
        if (this.clients.get(name) === client) this.serverErrors.set(name, `tools/list: ${mcpFailureDetail(err)}`);
      }
    }));
    signal?.throwIfAborted();
    const out = new Map<string, NamespacedMcpTool>();
    for (const name of this.clients.keys()) {
      for (const tool of this.catalog.get(name) ?? []) {
        if (out.has(tool.schema.name)) {
          this.serverErrors.set(name, `tools/list: Duplicate tool name ${tool.schema.name}`);
          continue;
        }
        out.set(tool.schema.name, tool);
      }
    }
    return [...out.values()];
  }

  /**
   * Collect all namespaced `mcp_<server>_<tool>` tools across all connected servers.
   */
  public async toCoreTools(signal?: AbortSignal): Promise<readonly NamespacedMcpTool[]> {
    const aggregated: NamespacedMcpTool[] = [];
    const seen = new Set<string>();

    for (const client of this.clients.values()) {
      const tools = await client.toCoreTools(signal);
      for (const tool of tools) {
        if (seen.has(tool.schema.name)) {
          throw new Error(`Duplicate namespaced MCP tool detected: "${tool.schema.name}".`);
        }
        seen.add(tool.schema.name);
        aggregated.push(tool);
      }
    }

    return aggregated;
  }

  /**
   * Dispose all connected MCP clients cleanly in reverse registration (LIFO) order.
   */
  public async dispose(): Promise<void> {
    const ordered = [...this.clients.values()].reverse();
    this.clients.clear();
    this.catalog.clear();
    this.changed.clear();
    this.onChanges = undefined;
    clearTimeout(this.changeTimer);
    this.changeTimer = undefined;
    await Promise.allSettled(ordered.map((c) => c.dispose()));
  }
}
