/**
 * Frozen Zenshi plugin manifest schema (`zenshi-plugin.json`) and strict runtime validator.
 */

import type { PluginMascotDefinition } from "./context.js";
import type { ApiVersionString } from "./version.js";

export type PluginKind = "declarative" | "code" | "hybrid";
export type IsolationTier = "in-process-guarded" | "worker-isolated" | "ui-sandbox";
export type FailurePolicy = "fail-open" | "fail-closed";

export interface PluginManifestHeader {
  readonly id: string;
  readonly version: string;
  readonly apiVersion: ApiVersionString;
  readonly capabilities?: PluginCapabilitiesDecl;
}

export interface PluginEngines {
  readonly zenshi: string;
  readonly node?: string;
}

export interface PluginCapabilitiesDecl {
  readonly required?: readonly string[];
  readonly optional?: readonly string[];
}

export interface PluginPermissionsDecl {
  readonly filesystem?: readonly string[];
  readonly shell?: readonly string[];
  readonly network?: readonly string[];
  readonly env?: readonly string[];
}

export interface PluginIsolationDecl {
  readonly preferred?: IsolationTier;
  readonly timeoutMs?: number;
  readonly failurePolicy?: FailurePolicy;
}

export interface DeclarativeContributionRef {
  readonly schemaVersion?: number;
  readonly id?: string;
  readonly name?: string;
  readonly path?: string;
  readonly entry?: string;
  readonly slot?: string;
  readonly title?: string;
  readonly event?: string;
  readonly match?: string;
  readonly command?: string;
  readonly [key: string]: unknown;
}

export type ContributionEntry = string | DeclarativeContributionRef;

export interface PluginContributes {
  readonly skills?: readonly ContributionEntry[];
  readonly rules?: readonly ContributionEntry[];
  readonly themes?: readonly ContributionEntry[];
  readonly mcpServers?: readonly ContributionEntry[];
  readonly hooks?: readonly ContributionEntry[];
  readonly commands?: readonly ContributionEntry[];
  readonly uiPanes?: readonly DeclarativeContributionRef[];
  readonly mascots?: readonly PluginMascotDefinition[];
}

export interface PluginIntegrity {
  readonly sha256: string;
  readonly signature?: string;
  readonly signatureKeyId?: string;
}

export interface ZenshiPluginManifest extends PluginManifestHeader {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly publisher?: string;
  readonly license?: string;
  readonly apiVersion: ApiVersionString;
  readonly engines: PluginEngines;
  readonly kind: PluginKind;
  readonly entry?: string;
  readonly capabilities?: PluginCapabilitiesDecl;
  readonly permissions?: PluginPermissionsDecl;
  readonly isolation?: PluginIsolationDecl;
  readonly contributes?: PluginContributes;
  readonly integrity?: PluginIntegrity;
}

export type ManifestValidationErrorCode =
  | "INVALID_TYPE"
  | "REQUIRED_FIELD"
  | "INVALID_SCHEMA_VERSION"
  | "INVALID_ID"
  | "INVALID_SEMVER"
  | "INVALID_API_VERSION"
  | "INVALID_ENGINE_RANGE"
  | "INVALID_KIND"
  | "ENTRY_REQUIRED"
  | "INVALID_ENTRY_PATH"
  | "INVALID_CAPABILITIES"
  | "INVALID_PERMISSIONS"
  | "INVALID_ISOLATION"
  | "INVALID_CONTRIBUTES"
  | "INVALID_INTEGRITY"
  | "UNKNOWN_FIELD";

export interface ManifestValidationError {
  readonly path: string;
  readonly code: ManifestValidationErrorCode;
  readonly message: string;
}

export interface ValidateManifestOptions {
  /** Reject unrecognized top-level fields instead of tolerating forward extensions. */
  readonly rejectUnknownFields?: boolean;
  /** Reject open-ended wildcard engine ranges such as "*". */
  readonly disallowUnboundedEngineRange?: boolean;
}

export type ManifestValidationResult =
  | {
      readonly ok: true;
      readonly manifest: ZenshiPluginManifest;
      readonly errors: readonly [];
    }
  | {
      readonly ok: false;
      readonly errors: readonly ManifestValidationError[];
    };

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const API_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_RE = /^(?:sha256-)?[a-fA-F0-9]{64}$/;
const ENGINE_COMPARATOR_TOKEN_RE =
  /^(?:\*|(?:>=|<=|>|<|=|\^|~)?(?:\d+|x|\*)(?:\.(?:\d+|x|\*))?(?:\.(?:\d+|x|\*))?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;

const VALID_KINDS = new Set<string>(["declarative", "code", "hybrid"]);
const VALID_ISOLATION_TIERS = new Set<string>([
  "in-process-guarded",
  "worker-isolated",
  "ui-sandbox",
]);
const VALID_FAILURE_POLICIES = new Set<string>(["fail-open", "fail-closed"]);
const KNOWN_TOP_LEVEL_KEYS = new Set<string>([
  "schemaVersion",
  "id",
  "name",
  "version",
  "description",
  "publisher",
  "license",
  "apiVersion",
  "engines",
  "kind",
  "entry",
  "capabilities",
  "permissions",
  "isolation",
  "contributes",
  "integrity",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeRelativePath(candidate: string): boolean {
  if (!candidate || candidate.trim() !== candidate) {
    return false;
  }
  if (candidate.startsWith("/") || candidate.startsWith("\\") || /^[a-zA-Z]:/.test(candidate)) {
    return false;
  }
  if (candidate.includes("\0")) {
    return false;
  }
  const segments = candidate.split(/[/\\]+/);
  return !segments.some((seg) => seg === "..");
}

function isValidEngineRange(range: string, disallowWildcard: boolean): boolean {
  const trimmed = range.trim();
  if (!trimmed) {
    return false;
  }
  if (disallowWildcard && (trimmed === "*" || trimmed === "x" || trimmed === "X")) {
    return false;
  }
  const orBranches = trimmed.split("||").map((part) => part.trim());
  if (orBranches.some((part) => part.length === 0)) {
    return false;
  }
  for (const branch of orBranches) {
    // Support hyphen range "1.0.0 - 2.0.0"
    if (branch.includes(" - ")) {
      const hyphenParts = branch.split(" - ").map((p) => p.trim());
      if (
        hyphenParts.length !== 2 ||
        !hyphenParts[0] ||
        !hyphenParts[1] ||
        !ENGINE_COMPARATOR_TOKEN_RE.test(hyphenParts[0]) ||
        !ENGINE_COMPARATOR_TOKEN_RE.test(hyphenParts[1])
      ) {
        return false;
      }
      continue;
    }
    const tokens = branch.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      return false;
    }
    for (const token of tokens) {
      if (!ENGINE_COMPARATOR_TOKEN_RE.test(token)) {
        return false;
      }
    }
  }
  return true;
}

function validateStringArray(
  value: unknown,
  fieldPath: string,
  errorCode: ManifestValidationErrorCode,
  errors: ManifestValidationError[],
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    errors.push({
      path: fieldPath,
      code: errorCode,
      message: `${fieldPath} must be an array of non-empty strings.`,
    });
    return undefined;
  }
  const result: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== "string" || item.trim().length === 0) {
      errors.push({
        path: `${fieldPath}[${i}]`,
        code: errorCode,
        message: `${fieldPath}[${i}] must be a non-empty string.`,
      });
    } else {
      result.push(item);
    }
  }
  return result;
}

function validateContributionArray(
  value: unknown,
  fieldPath: string,
  allowStrings: boolean,
  errors: ManifestValidationError[],
): readonly ContributionEntry[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    errors.push({
      path: fieldPath,
      code: "INVALID_CONTRIBUTES",
      message: `${fieldPath} must be an array.`,
    });
    return undefined;
  }
  const result: ContributionEntry[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = `${fieldPath}[${i}]`;
    if (typeof item === "string") {
      if (!allowStrings) {
        errors.push({
          path: itemPath,
          code: "INVALID_CONTRIBUTES",
          message: `${itemPath} must be a contribution object.`,
        });
        continue;
      }
      if (item.trim().length === 0) {
        errors.push({
          path: itemPath,
          code: "INVALID_CONTRIBUTES",
          message: `${itemPath} must be a non-empty string.`,
        });
        continue;
      }
      result.push(item);
      continue;
    }

    if (!isPlainRecord(item)) {
      errors.push({
        path: itemPath,
        code: "INVALID_CONTRIBUTES",
        message: `${itemPath} must be a ${allowStrings ? "string or object" : "plain object"}.`,
      });
      continue;
    }

    if (item["schemaVersion"] !== undefined) {
      const sv = item["schemaVersion"];
      if (typeof sv !== "number" || !Number.isInteger(sv) || sv < 1) {
        errors.push({
          path: `${itemPath}.schemaVersion`,
          code: "INVALID_CONTRIBUTES",
          message: `${itemPath}.schemaVersion must be a positive integer.`,
        });
      }
    }

    for (const pathKey of ["path", "entry"] as const) {
      const rawPath = item[pathKey];
      if (rawPath !== undefined) {
        if (typeof rawPath !== "string" || !isSafeRelativePath(rawPath)) {
          errors.push({
            path: `${itemPath}.${pathKey}`,
            code: "INVALID_CONTRIBUTES",
            message: `${itemPath}.${pathKey} must be a safe relative path without parent traversal.`,
          });
        }
      }
    }

    result.push({ ...item } as DeclarativeContributionRef);
  }
  return result;
}

/**
 * Strictly validate an untrusted `zenshi-plugin.json` payload and return typed errors.
 */
export function validatePluginManifest(
  input: unknown,
  options: ValidateManifestOptions = {},
): ManifestValidationResult {
  const errors: ManifestValidationError[] = [];

  if (!isPlainRecord(input)) {
    return {
      ok: false,
      errors: [
        {
          path: "$",
          code: "INVALID_TYPE",
          message: "Plugin manifest must be a JSON object.",
        },
      ],
    };
  }

  if (options.rejectUnknownFields) {
    for (const key of Object.keys(input)) {
      if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
        errors.push({
          path: key,
          code: "UNKNOWN_FIELD",
          message: `Unrecognized manifest field "${key}".`,
        });
      }
    }
  }

  // schemaVersion
  const schemaVersion = input["schemaVersion"];
  if (schemaVersion === undefined) {
    errors.push({
      path: "schemaVersion",
      code: "REQUIRED_FIELD",
      message: "schemaVersion is required and must be 1.",
    });
  } else if (schemaVersion !== 1) {
    errors.push({
      path: "schemaVersion",
      code: "INVALID_SCHEMA_VERSION",
      message: `Unsupported manifest schemaVersion: ${String(schemaVersion)}. Expected 1.`,
    });
  }

  // id
  const id = input["id"];
  if (typeof id !== "string" || id.length === 0) {
    errors.push({
      path: "id",
      code: "REQUIRED_FIELD",
      message: "id is required and must be a non-empty string.",
    });
  } else if (!PLUGIN_ID_RE.test(id) || id.includes("..")) {
    errors.push({
      path: "id",
      code: "INVALID_ID",
      message: `Invalid plugin id "${id}". Must match ${PLUGIN_ID_RE.source} without "..".`,
    });
  }

  // name
  const name = input["name"];
  if (typeof name !== "string" || name.trim().length === 0) {
    errors.push({
      path: "name",
      code: "REQUIRED_FIELD",
      message: "name is required and must be a non-empty string.",
    });
  }

  // version
  const version = input["version"];
  if (typeof version !== "string" || version.length === 0) {
    errors.push({
      path: "version",
      code: "REQUIRED_FIELD",
      message: "version is required and must be a SemVer string.",
    });
  } else if (!SEMVER_RE.test(version)) {
    errors.push({
      path: "version",
      code: "INVALID_SEMVER",
      message: `Invalid SemVer version "${version}".`,
    });
  }

  // apiVersion
  const apiVersion = input["apiVersion"];
  if (typeof apiVersion !== "string" || apiVersion.length === 0) {
    errors.push({
      path: "apiVersion",
      code: "REQUIRED_FIELD",
      message: 'apiVersion is required (for example "1.0").',
    });
  } else if (!API_VERSION_RE.test(apiVersion)) {
    errors.push({
      path: "apiVersion",
      code: "INVALID_API_VERSION",
      message: `Invalid apiVersion "${apiVersion}". Expected "<major>.<minor>" format.`,
    });
  }

  // engines
  const enginesRaw = input["engines"];
  let engines: PluginEngines | undefined;
  if (!isPlainRecord(enginesRaw)) {
    errors.push({
      path: "engines",
      code: "REQUIRED_FIELD",
      message: "engines object with engines.zenshi is required.",
    });
  } else {
    const zenshiRange = enginesRaw["zenshi"];
    const nodeRange = enginesRaw["node"];
    if (typeof zenshiRange !== "string" || zenshiRange.trim().length === 0) {
      errors.push({
        path: "engines.zenshi",
        code: "REQUIRED_FIELD",
        message: "engines.zenshi must be a non-empty SemVer range string.",
      });
    } else if (
      !isValidEngineRange(zenshiRange, options.disallowUnboundedEngineRange ?? false)
    ) {
      errors.push({
        path: "engines.zenshi",
        code: "INVALID_ENGINE_RANGE",
        message: `Invalid engines.zenshi SemVer range "${zenshiRange}".`,
      });
    }
    if (nodeRange !== undefined && (typeof nodeRange !== "string" || !isValidEngineRange(nodeRange, false))) {
      errors.push({
        path: "engines.node",
        code: "INVALID_ENGINE_RANGE",
        message: `Invalid engines.node SemVer range "${String(nodeRange)}".`,
      });
    }
    if (typeof zenshiRange === "string") {
      engines =
        typeof nodeRange === "string"
          ? { zenshi: zenshiRange, node: nodeRange }
          : { zenshi: zenshiRange };
    }
  }

  // kind
  const kind = input["kind"];
  if (typeof kind !== "string" || !VALID_KINDS.has(kind)) {
    errors.push({
      path: "kind",
      code: "INVALID_KIND",
      message: 'kind must be one of "declarative", "code", or "hybrid".',
    });
  }

  // entry
  const entry = input["entry"];
  if (kind === "code" || kind === "hybrid") {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      errors.push({
        path: "entry",
        code: "ENTRY_REQUIRED",
        message: `entry is required when kind is "${kind}".`,
      });
    } else if (!isSafeRelativePath(entry)) {
      errors.push({
        path: "entry",
        code: "INVALID_ENTRY_PATH",
        message: `entry "${entry}" must be a safe relative path without parent traversal.`,
      });
    }
  } else if (entry !== undefined) {
    if (typeof entry !== "string" || !isSafeRelativePath(entry)) {
      errors.push({
        path: "entry",
        code: "INVALID_ENTRY_PATH",
        message: `entry "${String(entry)}" must be a safe relative path without parent traversal.`,
      });
    }
  }

  // optional string metadata
  for (const metaKey of ["description", "publisher", "license"] as const) {
    const val = input[metaKey];
    if (val !== undefined && typeof val !== "string") {
      errors.push({
        path: metaKey,
        code: "INVALID_TYPE",
        message: `${metaKey} must be a string when provided.`,
      });
    }
  }

  // capabilities
  let capabilities: PluginCapabilitiesDecl | undefined;
  if (input["capabilities"] !== undefined) {
    const capRaw = input["capabilities"];
    if (!isPlainRecord(capRaw)) {
      errors.push({
        path: "capabilities",
        code: "INVALID_CAPABILITIES",
        message: "capabilities must be an object with optional required/optional arrays.",
      });
    } else {
      const required = validateStringArray(
        capRaw["required"],
        "capabilities.required",
        "INVALID_CAPABILITIES",
        errors,
      );
      const optional = validateStringArray(
        capRaw["optional"],
        "capabilities.optional",
        "INVALID_CAPABILITIES",
        errors,
      );
      capabilities = {
        ...(required !== undefined ? { required } : {}),
        ...(optional !== undefined ? { optional } : {}),
      };
    }
  }

  // permissions
  let permissions: PluginPermissionsDecl | undefined;
  if (input["permissions"] !== undefined) {
    const permRaw = input["permissions"];
    if (!isPlainRecord(permRaw)) {
      errors.push({
        path: "permissions",
        code: "INVALID_PERMISSIONS",
        message: "permissions must be an object.",
      });
    } else {
      const filesystem = validateStringArray(
        permRaw["filesystem"],
        "permissions.filesystem",
        "INVALID_PERMISSIONS",
        errors,
      );
      const shell = validateStringArray(
        permRaw["shell"],
        "permissions.shell",
        "INVALID_PERMISSIONS",
        errors,
      );
      const network = validateStringArray(
        permRaw["network"],
        "permissions.network",
        "INVALID_PERMISSIONS",
        errors,
      );
      const env = validateStringArray(
        permRaw["env"],
        "permissions.env",
        "INVALID_PERMISSIONS",
        errors,
      );
      permissions = {
        ...(filesystem !== undefined ? { filesystem } : {}),
        ...(shell !== undefined ? { shell } : {}),
        ...(network !== undefined ? { network } : {}),
        ...(env !== undefined ? { env } : {}),
      };
    }
  }

  // isolation
  let isolation: PluginIsolationDecl | undefined;
  if (input["isolation"] !== undefined) {
    const isoRaw = input["isolation"];
    if (!isPlainRecord(isoRaw)) {
      errors.push({
        path: "isolation",
        code: "INVALID_ISOLATION",
        message: "isolation must be an object.",
      });
    } else {
      const preferred = isoRaw["preferred"];
      const timeoutMs = isoRaw["timeoutMs"];
      const failurePolicy = isoRaw["failurePolicy"];
      if (
        preferred !== undefined &&
        (typeof preferred !== "string" || !VALID_ISOLATION_TIERS.has(preferred))
      ) {
        errors.push({
          path: "isolation.preferred",
          code: "INVALID_ISOLATION",
          message:
            'isolation.preferred must be "in-process-guarded", "worker-isolated", or "ui-sandbox".',
        });
      }
      if (
        timeoutMs !== undefined &&
        (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
      ) {
        errors.push({
          path: "isolation.timeoutMs",
          code: "INVALID_ISOLATION",
          message: "isolation.timeoutMs must be a positive number.",
        });
      }
      if (
        failurePolicy !== undefined &&
        (typeof failurePolicy !== "string" || !VALID_FAILURE_POLICIES.has(failurePolicy))
      ) {
        errors.push({
          path: "isolation.failurePolicy",
          code: "INVALID_ISOLATION",
          message: 'isolation.failurePolicy must be "fail-open" or "fail-closed".',
        });
      }
      isolation = {
        ...(typeof preferred === "string" && VALID_ISOLATION_TIERS.has(preferred)
          ? { preferred: preferred as IsolationTier }
          : {}),
        ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
        ...(typeof failurePolicy === "string" && VALID_FAILURE_POLICIES.has(failurePolicy)
          ? { failurePolicy: failurePolicy as FailurePolicy }
          : {}),
      };
    }
  }

  // contributes
  let contributes: PluginContributes | undefined;
  if (input["contributes"] !== undefined) {
    const contribRaw = input["contributes"];
    if (!isPlainRecord(contribRaw)) {
      errors.push({
        path: "contributes",
        code: "INVALID_CONTRIBUTES",
        message: "contributes must be an object.",
      });
    } else {
      const skills = validateContributionArray(
        contribRaw["skills"],
        "contributes.skills",
        true,
        errors,
      );
      const rules = validateContributionArray(
        contribRaw["rules"],
        "contributes.rules",
        true,
        errors,
      );
      const themes = validateContributionArray(
        contribRaw["themes"],
        "contributes.themes",
        true,
        errors,
      );
      const mcpServers = validateContributionArray(
        contribRaw["mcpServers"],
        "contributes.mcpServers",
        true,
        errors,
      );
      const hooks = validateContributionArray(
        contribRaw["hooks"],
        "contributes.hooks",
        true,
        errors,
      );
      const commands = validateContributionArray(
        contribRaw["commands"],
        "contributes.commands",
        true,
        errors,
      );
      const uiPanes = validateContributionArray(
        contribRaw["uiPanes"],
        "contributes.uiPanes",
        false,
        errors,
      ) as readonly DeclarativeContributionRef[] | undefined;

      let mascots: readonly PluginMascotDefinition[] | undefined;
      if (contribRaw["mascots"] !== undefined) {
        const rawMascots = contribRaw["mascots"];
        if (!Array.isArray(rawMascots)) {
          errors.push({
            path: "contributes.mascots",
            code: "INVALID_CONTRIBUTES",
            message: "contributes.mascots must be an array of mascot definitions.",
          });
        } else {
          const validMascots: PluginMascotDefinition[] = [];
          for (let i = 0; i < rawMascots.length; i += 1) {
            const item = rawMascots[i];
            const itemPath = `contributes.mascots[${i}]`;
            if (
              !isPlainRecord(item) ||
              typeof item["id"] !== "string" ||
              item["id"].trim().length === 0 ||
              typeof item["name"] !== "string" ||
              item["name"].trim().length === 0 ||
              !isPlainRecord(item["poses"])
            ) {
              errors.push({
                path: itemPath,
                code: "INVALID_CONTRIBUTES",
                message: `${itemPath} must be an object with non-empty id, name, and poses.`,
              });
              continue;
            }
            validMascots.push(item as unknown as PluginMascotDefinition);
          }
          mascots = validMascots;
        }
      }

      contributes = {
        ...(skills !== undefined ? { skills } : {}),
        ...(rules !== undefined ? { rules } : {}),
        ...(themes !== undefined ? { themes } : {}),
        ...(mcpServers !== undefined ? { mcpServers } : {}),
        ...(hooks !== undefined ? { hooks } : {}),
        ...(commands !== undefined ? { commands } : {}),
        ...(uiPanes !== undefined ? { uiPanes } : {}),
        ...(mascots !== undefined ? { mascots } : {}),
      };
    }
  }

  // integrity
  let integrity: PluginIntegrity | undefined;
  if (input["integrity"] !== undefined) {
    const intRaw = input["integrity"];
    if (!isPlainRecord(intRaw)) {
      errors.push({
        path: "integrity",
        code: "INVALID_INTEGRITY",
        message: "integrity must be an object with a sha256 digest.",
      });
    } else {
      const sha256 = intRaw["sha256"];
      const signature = intRaw["signature"];
      const signatureKeyId = intRaw["signatureKeyId"];
      if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
        errors.push({
          path: "integrity.sha256",
          code: "INVALID_INTEGRITY",
          message: "integrity.sha256 must be a 64-character hex SHA-256 digest (optionally prefixed with sha256-).",
        });
      }
      if (signature !== undefined && (typeof signature !== "string" || signature.trim().length === 0)) {
        errors.push({
          path: "integrity.signature",
          code: "INVALID_INTEGRITY",
          message: "integrity.signature must be a non-empty string when provided.",
        });
      }
      if (
        signatureKeyId !== undefined &&
        (typeof signatureKeyId !== "string" || signatureKeyId.trim().length === 0)
      ) {
        errors.push({
          path: "integrity.signatureKeyId",
          code: "INVALID_INTEGRITY",
          message: "integrity.signatureKeyId must be a non-empty string when provided.",
        });
      }
      if (typeof sha256 === "string") {
        integrity = {
          sha256,
          ...(typeof signature === "string" ? { signature } : {}),
          ...(typeof signatureKeyId === "string" ? { signatureKeyId } : {}),
        };
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const manifest: ZenshiPluginManifest = {
    schemaVersion: 1,
    id: id as string,
    name: name as string,
    version: version as string,
    apiVersion: apiVersion as ApiVersionString,
    engines: engines as PluginEngines,
    kind: kind as PluginKind,
    ...(typeof input["description"] === "string" ? { description: input["description"] } : {}),
    ...(typeof input["publisher"] === "string" ? { publisher: input["publisher"] } : {}),
    ...(typeof input["license"] === "string" ? { license: input["license"] } : {}),
    ...(typeof entry === "string" ? { entry } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(permissions !== undefined ? { permissions } : {}),
    ...(isolation !== undefined ? { isolation } : {}),
    ...(contributes !== undefined ? { contributes } : {}),
    ...(integrity !== undefined ? { integrity } : {}),
  };

  return {
    ok: true,
    manifest,
    errors: [],
  };
}
