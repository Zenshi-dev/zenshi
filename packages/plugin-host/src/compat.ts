/**
 * Multi-version ABI compatibility matrix, SemVer engine checker, `compat/v1` adapter,
 * structured deprecation notices, and capability negotiation.
 */

import {
  PLUGIN_SDK_API_VERSION,
  SUPPORTED_API_VERSIONS,
  type ApiVersionString,
  type CapabilityId,
  type Disposable,
  type ZenshiPluginManifest,
  type PluginCapabilitiesDecl,
  type PluginContext,
  type PluginHookEvent,
  type PluginHookHandler,
} from "@zenshi/plugin-sdk";

export interface ParsedSemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
}

export interface DeprecationNotice {
  readonly code: string;
  readonly pluginId: string;
  readonly apiVersion: ApiVersionString;
  readonly feature: string;
  readonly replacement: string;
  readonly removeAfter: string;
  readonly timestamp: number;
}

export interface ApiVersionCompatResult {
  readonly compatible: boolean;
  readonly adapter: "native" | "compat/v1" | "unsupported";
  readonly requestedApiVersion: ApiVersionString;
  readonly hostApiVersion: ApiVersionString;
  readonly diagnostic?: string;
  readonly deprecation?: DeprecationNotice;
}

export interface CapabilityNegotiationResult {
  readonly ok: boolean;
  readonly granted: readonly string[];
  readonly missingRequired: readonly string[];
  readonly missingOptional: readonly string[];
  readonly diagnostics: readonly string[];
}

export interface VersionExemptionRecord {
  readonly allowedZenshiVersions: readonly string[];
  readonly acceptedRiskAt: string;
}

export interface HostCompatibilityEnvironment {
  readonly hostVersion: string;
  readonly hostApiVersion?: ApiVersionString;
  readonly supportedApiVersions?: readonly ApiVersionString[];
  readonly capabilities: ReadonlySet<string> | readonly string[];
  readonly versionExemptions?: Readonly<Record<string, VersionExemptionRecord>>;
}

export interface PluginCompatibilityReport {
  readonly ok: boolean;
  readonly adapter: "native" | "compat/v1" | "unsupported";
  readonly apiCompat: ApiVersionCompatResult;
  readonly engineSatisfied: boolean;
  readonly exempted: boolean;
  readonly capabilities: CapabilityNegotiationResult;
  readonly diagnostics: readonly string[];
  readonly warnings: readonly DeprecationNotice[];
}

const SEMVER_PARSE_RE =
  /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Parse a SemVer 2.0.0 version string (allowing partial versions like "1.2" for range comparators).
 */
export function parseSemVer(input: string, allowPartial = false): ParsedSemVer | null {
  const trimmed = input.trim().replace(/^v/, "");
  const match = SEMVER_PARSE_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const majorStr = match[1];
  const minorStr = match[2];
  const patchStr = match[3];
  const preStr = match[4];

  if (!allowPartial && (minorStr === undefined || patchStr === undefined)) {
    return null;
  }

  const major = Number(majorStr);
  const minor = minorStr !== undefined ? Number(minorStr) : 0;
  const patch = patchStr !== undefined ? Number(patchStr) : 0;
  const prerelease: (string | number)[] = preStr
    ? preStr.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];

  return { major, minor, patch, prerelease };
}

/**
 * Compare two SemVer versions according to SemVer 2.0.0 precedence rules.
 * Returns -1 if a < b, 0 if a === b, 1 if a > b.
 */
export function compareSemVer(a: ParsedSemVer, b: ParsedSemVer): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = typeof ai === "number";
    const bNum = typeof bi === "number";
    if (aNum && bNum) return ai < bi ? -1 : 1;
    if (aNum && !bNum) return -1;
    if (!aNum && bNum) return 1;
    return String(ai) < String(bi) ? -1 : 1;
  }
  return 0;
}

function satisfiesSingleComparator(version: ParsedSemVer, rawToken: string): boolean {
  const token = rawToken.trim();
  if (!token || token === "*" || token === "x" || token === "X") {
    return true;
  }

  // Wildcard forms: 1.x, 1.2.x, 1.*
  if (/^\d+\.(?:x|X|\*)(?:\.(?:x|X|\*))?$/.test(token)) {
    const major = Number(token.split(".")[0]);
    return version.major === major;
  }
  if (/^\d+\.\d+\.(?:x|X|\*)$/.test(token)) {
    const parts = token.split(".");
    return version.major === Number(parts[0]) && version.minor === Number(parts[1]);
  }

  // Caret range: ^major.minor.patch
  if (token.startsWith("^")) {
    const base = parseSemVer(token.slice(1), true);
    if (!base) return false;
    if (compareSemVer(version, base) < 0) return false;
    if (base.major > 0) {
      return compareSemVer(version, { major: base.major + 1, minor: 0, patch: 0, prerelease: [] }) < 0;
    }
    if (base.minor > 0) {
      return compareSemVer(version, { major: 0, minor: base.minor + 1, patch: 0, prerelease: [] }) < 0;
    }
    return compareSemVer(version, { major: 0, minor: 0, patch: base.patch + 1, prerelease: [] }) < 0;
  }

  // Tilde range: ~major.minor.patch
  if (token.startsWith("~")) {
    const raw = token.slice(1);
    const parts = raw.split(".");
    const base = parseSemVer(raw, true);
    if (!base) return false;
    if (compareSemVer(version, base) < 0) return false;
    if (parts.length === 1) {
      return compareSemVer(version, { major: base.major + 1, minor: 0, patch: 0, prerelease: [] }) < 0;
    }
    return compareSemVer(version, { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [] }) < 0;
  }

  const opMatch = /^(>=|<=|>|<|=)(.+)$/.exec(token);
  if (opMatch) {
    const op = opMatch[1];
    const target = parseSemVer(opMatch[2] ?? "", true);
    if (!target) return false;
    const cmp = compareSemVer(version, target);
    switch (op) {
      case ">=":
        return cmp >= 0;
      case "<=":
        return cmp <= 0;
      case ">":
        return cmp > 0;
      case "<":
        return cmp < 0;
      case "=":
        return cmp === 0;
      default:
        return false;
    }
  }

  const exact = parseSemVer(token, false);
  if (!exact) return false;
  return compareSemVer(version, exact) === 0;
}

/**
 * Evaluate whether `version` satisfies a SemVer range expression supporting
 * `||`, space-separated AND comparators, hyphen ranges (`a - b`), `^`, `~`, `>=`, `<=`, `>`, `<`, `=`, `*`.
 */
export function satisfiesSemVerRange(version: string, range: string): boolean {
  const parsed = parseSemVer(version, false);
  if (!parsed) {
    return false;
  }
  const branches = range
    .split("||")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (branches.length === 0) {
    return false;
  }

  for (const branch of branches) {
    if (branch.includes(" - ")) {
      const [lowRaw, highRaw] = branch.split(" - ").map((s) => s.trim());
      if (!lowRaw || !highRaw) {
        continue;
      }
      const low = parseSemVer(lowRaw, true);
      const high = parseSemVer(highRaw, true);
      if (low && high && compareSemVer(parsed, low) >= 0 && compareSemVer(parsed, high) <= 0) {
        return true;
      }
      continue;
    }

    const tokens = branch.split(/\s+/).filter(Boolean);
    if (tokens.length > 0 && tokens.every((tok) => satisfiesSingleComparator(parsed, tok))) {
      return true;
    }
  }

  return false;
}

function parseApiVersion(apiVersion: ApiVersionString): { major: number; minor: number } | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(apiVersion);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
  };
}

/**
 * Evaluate plugin `apiVersion` compatibility against host supported ABI versions.
 */
export function checkApiVersionCompat(
  pluginApiVersion: ApiVersionString,
  options: {
    readonly pluginId?: string;
    readonly hostApiVersion?: ApiVersionString;
    readonly supportedApiVersions?: readonly ApiVersionString[];
  } = {},
): ApiVersionCompatResult {
  const hostApiVersion = options.hostApiVersion ?? PLUGIN_SDK_API_VERSION;
  const supported = options.supportedApiVersions ?? SUPPORTED_API_VERSIONS;
  const req = parseApiVersion(pluginApiVersion);
  const host = parseApiVersion(hostApiVersion);

  if (!req || !host) {
    return {
      compatible: false,
      adapter: "unsupported",
      requestedApiVersion: pluginApiVersion,
      hostApiVersion,
      diagnostic: `Malformed apiVersion "${pluginApiVersion}" or host apiVersion "${hostApiVersion}".`,
    };
  }

  // Same major line: additive-only guarantee lets older minor plugins run natively on newer minor hosts.
  if (req.major === host.major) {
    if (req.minor <= host.minor) {
      return {
        compatible: true,
        adapter: req.major === 1 && req.minor < host.minor ? "compat/v1" : "native",
        requestedApiVersion: pluginApiVersion,
        hostApiVersion,
      };
    }
    return {
      compatible: false,
      adapter: "unsupported",
      requestedApiVersion: pluginApiVersion,
      hostApiVersion,
      diagnostic: `Plugin requires apiVersion ${pluginApiVersion}, which is newer than host apiVersion ${hostApiVersion}. Upgrade Zenshi to load this plugin.`,
    };
  }

  // Forward major host (e.g., host 2.x running v1.x plugins via compat/v1 adapter).
  if (req.major === 1 && host.major >= 2 && supported.some((v) => v.startsWith("1."))) {
    const deprecation: DeprecationNotice = {
      code: "PLUGIN_API_V1_COMPAT_SHIM",
      pluginId: options.pluginId ?? "unknown",
      apiVersion: pluginApiVersion,
      feature: `apiVersion ${pluginApiVersion}`,
      replacement: `apiVersion ${hostApiVersion}`,
      removeAfter: `host ${host.major + 1}.0`,
      timestamp: Date.now(),
    };
    return {
      compatible: true,
      adapter: "compat/v1",
      requestedApiVersion: pluginApiVersion,
      hostApiVersion,
      deprecation,
    };
  }

  return {
    compatible: false,
    adapter: "unsupported",
    requestedApiVersion: pluginApiVersion,
    hostApiVersion,
    diagnostic: `Unsupported plugin apiVersion "${pluginApiVersion}". Host supports: ${supported.join(", ")}.`,
  };
}

/**
 * Negotiate required and optional capabilities against the active host surface.
 * - Missing required capability -> clean rejection with actionable diagnostics.
 * - Missing optional capability -> accepted with graceful degradation diagnostics.
 */
export function negotiateCapabilities(
  decl: PluginCapabilitiesDecl | undefined,
  hostCapabilities: ReadonlySet<string> | readonly string[],
): CapabilityNegotiationResult {
  const hostSet =
    hostCapabilities instanceof Set
      ? hostCapabilities
      : new Set<string>(hostCapabilities);
  const required = decl?.required ?? [];
  const optional = decl?.optional ?? [];

  const missingRequired: string[] = [];
  const missingOptional: string[] = [];
  const granted: string[] = [];
  const diagnostics: string[] = [];

  for (const cap of required) {
    if (hostSet.has(cap)) {
      granted.push(cap);
    } else {
      missingRequired.push(cap);
      diagnostics.push(`Missing required capability "${cap}".`);
    }
  }

  for (const cap of optional) {
    if (hostSet.has(cap)) {
      if (!granted.includes(cap)) {
        granted.push(cap);
      }
    } else {
      missingOptional.push(cap);
      diagnostics.push(
        `Optional capability "${cap}" is unavailable on this host surface; plugin will degrade gracefully.`,
      );
    }
  }

  return {
    ok: missingRequired.length === 0,
    granted,
    missingRequired,
    missingOptional,
    diagnostics,
  };
}

/**
 * Combined pre-activation compatibility evaluation: apiVersion + engines.zenshi + capabilities.
 */
export function evaluatePluginCompatibility(
  manifest: Pick<ZenshiPluginManifest, "id" | "version" | "apiVersion" | "engines" | "capabilities">,
  env: HostCompatibilityEnvironment,
): PluginCompatibilityReport {
  const diagnostics: string[] = [];
  const warnings: DeprecationNotice[] = [];

  const apiCompat = checkApiVersionCompat(manifest.apiVersion, {
    pluginId: manifest.id,
    ...(env.hostApiVersion !== undefined ? { hostApiVersion: env.hostApiVersion } : {}),
    ...(env.supportedApiVersions !== undefined
      ? { supportedApiVersions: env.supportedApiVersions }
      : {}),
  });

  if (!apiCompat.compatible && apiCompat.diagnostic) {
    diagnostics.push(apiCompat.diagnostic);
  }
  if (apiCompat.deprecation) {
    warnings.push(apiCompat.deprecation);
  }

  let engineSatisfied = satisfiesSemVerRange(env.hostVersion, manifest.engines.zenshi);
  let exempted = false;
  if (!engineSatisfied && env.versionExemptions) {
    const exactKey = `${manifest.id}@${manifest.version}`;
    const exemption = env.versionExemptions[exactKey];
    if (exemption && exemption.allowedZenshiVersions.includes(env.hostVersion)) {
      engineSatisfied = true;
      exempted = true;
      diagnostics.push(
        `Plugin ${exactKey} allowed on Zenshi ${env.hostVersion} via explicit version exemption (accepted ${exemption.acceptedRiskAt}).`,
      );
    }
  }

  if (!engineSatisfied) {
    diagnostics.push(
      `Plugin "${manifest.id}@${manifest.version}" requires engines.zenshi "${manifest.engines.zenshi}", incompatible with host "${env.hostVersion}".`,
    );
  }

  const capabilities = negotiateCapabilities(manifest.capabilities, env.capabilities);
  diagnostics.push(...capabilities.diagnostics);

  const ok = apiCompat.compatible && engineSatisfied && capabilities.ok;

  return {
    ok,
    adapter: apiCompat.adapter,
    apiCompat,
    engineSatisfied,
    exempted,
    capabilities,
    diagnostics,
    warnings,
  };
}

export interface V1CompatAdapterOptions {
  /** Map deprecated v1 event names to canonical host event names. */
  readonly eventAliases?: Readonly<Record<string, PluginHookEvent>>;
  /** Callback invoked when a deprecated v1 feature is exercised. */
  readonly onDeprecation?: (notice: DeprecationNotice) => void;
  /** Override reported apiVersion exposed to the v1 plugin (defaults to "1.0"). */
  readonly exposedApiVersion?: ApiVersionString;
}

const DEFAULT_V1_EVENT_ALIASES: Readonly<Record<string, PluginHookEvent>> = {
  beforeToolCall: "tool:before",
  afterToolCall: "tool:after",
  contextTransform: "context:transform",
  sessionStart: "session:start",
  sessionEnd: "session:end",
};

/**
 * `compat/v1` adapter wrapping a host `PluginContext` into a frozen v1-compatible facade,
 * transparently translating legacy hook aliases and emitting structured deprecation notices.
 */
export function createV1CompatAdapter(
  inner: PluginContext,
  options: V1CompatAdapterOptions = {},
): PluginContext {
  const aliases = { ...DEFAULT_V1_EVENT_ALIASES, ...(options.eventAliases ?? {}) };
  const exposedApiVersion: ApiVersionString = options.exposedApiVersion ?? "1.0";

  const emitDeprecation = (code: string, feature: string, replacement: string): void => {
    const notice: DeprecationNotice = {
      code,
      pluginId: inner.pluginId,
      apiVersion: exposedApiVersion,
      feature,
      replacement,
      removeAfter: "apiVersion 2.2",
      timestamp: Date.now(),
    };
    options.onDeprecation?.(notice);
  };

  const adapted: PluginContext = {
    pluginId: inner.pluginId,
    apiVersion: exposedApiVersion,
    hostVersion: inner.hostVersion,
    logger: inner.logger,
    capabilities: Object.freeze({
      has(cap: CapabilityId): boolean {
        return inner.capabilities.has(cap);
      },
      list(): readonly string[] {
        return inner.capabilities.list();
      },
    }),
    storage: inner.storage,
    providers: inner.providers,
    config: inner.config,
    session: inner.session,
    ...(inner.llm !== undefined ? { llm: inner.llm } : {}),
    ...(inner.ui !== undefined ? { ui: inner.ui } : {}),
    ...(inner.rpc !== undefined ? { rpc: inner.rpc } : {}),
    get invalidated(): boolean {
      return inner.invalidated;
    },
    onDispose: (fn) => inner.onDispose(fn),
    provide: (seam, impl) => inner.provide(seam, impl),
    consume: (seam, handler) => inner.consume(seam, handler),
    registerTool: (tool) => inner.registerTool(tool),
    registerCommand: (cmd) => inner.registerCommand(cmd),
    registerHook(event: PluginHookEvent, handler: PluginHookHandler): Disposable {
      const mapped = aliases[event];
      if (mapped && mapped !== event) {
        emitDeprecation(
          "DEPRECATED_HOOK_EVENT_ALIAS",
          `hook event "${event}"`,
          `hook event "${mapped}"`,
        );
        return inner.registerHook(mapped, handler);
      }
      return inner.registerHook(event, handler);
    },
    registerSettingsPage: (page) => inner.registerSettingsPage(page),
  };

  return Object.freeze(adapted);
}
