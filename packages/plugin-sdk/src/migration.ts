/**
 * Declarative schema migration registry with forward-compatible unknown-field preservation.
 */

export interface DeclarativeDocument {
  readonly schemaVersion: number;
  readonly [key: string]: unknown;
}

export interface SchemaMigrationContext {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly warnings: string[];
}

export interface SchemaMigrationStep {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly description?: string;
  /** Keys intentionally removed or renamed by this step so unknown-field preservation does not resurrect them. */
  readonly consumedKeys?: readonly string[];
  migrate(
    doc: Readonly<Record<string, unknown>>,
    context: SchemaMigrationContext,
  ): Record<string, unknown>;
}

export type MigrationStatus = "unchanged" | "migrated" | "forward-compatible";

export type MigrationErrorCode =
  | "INVALID_DOCUMENT"
  | "INVALID_SCHEMA_VERSION"
  | "UNSUPPORTED_FORWARD_VERSION"
  | "MISSING_MIGRATION_PATH";

export interface MigrationError {
  readonly code: MigrationErrorCode;
  readonly message: string;
  readonly fromVersion?: number;
  readonly targetVersion?: number;
}

export interface MigrateDeclarativeOptions {
  /** Custom registry of schema migrations. Defaults to an empty registry if omitted. */
  readonly registry?: SchemaMigrationRegistry;
  /** Known keys at targetVersion (used to report preserved unknown fields). */
  readonly knownFields?: readonly string[];
  /** Reject documents newer than targetVersion instead of tolerating them forward-compatibly. */
  readonly strictForward?: boolean;
  /** Default schemaVersion to assume when omitted on legacy inputs. */
  readonly defaultSchemaVersion?: number;
}

export type MigrateDeclarativeResult =
  | {
      readonly ok: true;
      readonly status: MigrationStatus;
      readonly sourceVersion: number;
      readonly targetVersion: number;
      readonly document: DeclarativeDocument;
      readonly appliedSteps: readonly number[];
      readonly preservedUnknownFields: readonly string[];
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: MigrationError;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepCloneValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => deepCloneValue(item));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepCloneValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Registry storing deterministic version-to-version migration steps for declarative configs.
 */
export class SchemaMigrationRegistry {
  private readonly stepsByFrom = new Map<number, SchemaMigrationStep[]>();

  register(step: SchemaMigrationStep): this {
    if (
      !Number.isInteger(step.fromVersion) ||
      step.fromVersion < 1 ||
      !Number.isInteger(step.toVersion) ||
      step.toVersion <= step.fromVersion
    ) {
      throw new Error(
        `Invalid migration step ${step.fromVersion} -> ${step.toVersion}: versions must be positive integers with toVersion > fromVersion.`,
      );
    }
    const existing = this.stepsByFrom.get(step.fromVersion) ?? [];
    if (existing.some((candidate) => candidate.toVersion === step.toVersion)) {
      throw new Error(
        `Duplicate migration step registered for ${step.fromVersion} -> ${step.toVersion}.`,
      );
    }
    existing.push(step);
    // Prefer largest valid step first if multiple edges exist, without overshooting targetVersion.
    existing.sort((a, b) => b.toVersion - a.toVersion);
    this.stepsByFrom.set(step.fromVersion, existing);
    return this;
  }

  findNextStep(currentVersion: number, targetVersion: number): SchemaMigrationStep | undefined {
    const candidates = this.stepsByFrom.get(currentVersion);
    if (!candidates) {
      return undefined;
    }
    return candidates.find((step) => step.toVersion <= targetVersion);
  }

  listSteps(): readonly SchemaMigrationStep[] {
    const all: SchemaMigrationStep[] = [];
    for (const steps of this.stepsByFrom.values()) {
      all.push(...steps);
    }
    return all.sort((a, b) => a.fromVersion - b.fromVersion || a.toVersion - b.toVersion);
  }
}

export function createMigrationRegistry(
  steps: readonly SchemaMigrationStep[] = [],
): SchemaMigrationRegistry {
  const registry = new SchemaMigrationRegistry();
  for (const step of steps) {
    registry.register(step);
  }
  return registry;
}

const DEFAULT_DECLARATIVE_REGISTRY = new SchemaMigrationRegistry();

/**
 * Register a migration step on the default declarative migration registry.
 */
export function registerDeclarativeMigration(step: SchemaMigrationStep): void {
  DEFAULT_DECLARATIVE_REGISTRY.register(step);
}

/**
 * Migrate a declarative configuration document to `targetVersion` while preserving unknown fields
 * for both forward compatibility (newer docs on older hosts) and backward upgrades.
 */
export function migrateDeclarativeConfig(
  doc: unknown,
  targetVersion: number,
  options: MigrateDeclarativeOptions = {},
): MigrateDeclarativeResult {
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    return {
      ok: false,
      error: {
        code: "INVALID_SCHEMA_VERSION",
        message: `Target schemaVersion must be a positive integer, got ${String(targetVersion)}.`,
        targetVersion,
      },
    };
  }

  if (!isPlainObject(doc)) {
    return {
      ok: false,
      error: {
        code: "INVALID_DOCUMENT",
        message: "Declarative configuration document must be a plain object.",
        targetVersion,
      },
    };
  }

  const rawVersion = doc["schemaVersion"] ?? options.defaultSchemaVersion;
  if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion) || rawVersion < 1) {
    return {
      ok: false,
      error: {
        code: "INVALID_SCHEMA_VERSION",
        message: `Document schemaVersion must be a positive integer, got ${String(rawVersion)}.`,
        targetVersion,
      },
    };
  }

  const knownSet = options.knownFields ? new Set<string>(["schemaVersion", ...options.knownFields]) : null;
  const detectUnknownFields = (record: Readonly<Record<string, unknown>>): string[] => {
    if (!knownSet) {
      return [];
    }
    return Object.keys(record).filter((key) => !knownSet.has(key));
  };

  const cloned = deepCloneValue(doc) as Record<string, unknown>;
  cloned["schemaVersion"] = rawVersion;

  if (rawVersion === targetVersion) {
    return {
      ok: true,
      status: "unchanged",
      sourceVersion: rawVersion,
      targetVersion,
      document: cloned as DeclarativeDocument,
      appliedSteps: [],
      preservedUnknownFields: detectUnknownFields(cloned),
      warnings: [],
    };
  }

  if (rawVersion > targetVersion) {
    if (options.strictForward) {
      return {
        ok: false,
        error: {
          code: "UNSUPPORTED_FORWARD_VERSION",
          message: `Document schemaVersion ${rawVersion} is newer than supported targetVersion ${targetVersion}.`,
          fromVersion: rawVersion,
          targetVersion,
        },
      };
    }
    const unknownFields = detectUnknownFields(cloned);
    return {
      ok: true,
      status: "forward-compatible",
      sourceVersion: rawVersion,
      targetVersion,
      document: cloned as DeclarativeDocument,
      appliedSteps: [],
      preservedUnknownFields: unknownFields,
      warnings: [
        `Document schemaVersion ${rawVersion} exceeds host targetVersion ${targetVersion}; loaded in forward-compatible mode with unknown fields preserved.`,
      ],
    };
  }

  const registry = options.registry ?? DEFAULT_DECLARATIVE_REGISTRY;
  let currentVersion = rawVersion;
  let currentDoc: Record<string, unknown> = cloned;
  const appliedSteps: number[] = [];
  const warnings: string[] = [];

  while (currentVersion < targetVersion) {
    const step = registry.findNextStep(currentVersion, targetVersion);
    if (!step) {
      return {
        ok: false,
        error: {
          code: "MISSING_MIGRATION_PATH",
          message: `No declarative schema migration registered from version ${currentVersion} toward ${targetVersion}.`,
          fromVersion: currentVersion,
          targetVersion,
        },
      };
    }

    const beforeKeys = Object.keys(currentDoc);
    const consumed = new Set<string>(step.consumedKeys ?? []);
    const nextRaw = step.migrate(deepCloneValue(currentDoc) as Record<string, unknown>, {
      fromVersion: step.fromVersion,
      toVersion: step.toVersion,
      warnings,
    });
    const nextDoc: Record<string, unknown> = { ...nextRaw };

    // Preserve any unknown/extra fields from the source document not explicitly consumed or overwritten.
    for (const key of beforeKeys) {
      if (key === "schemaVersion" || consumed.has(key)) {
        continue;
      }
      if (!(key in nextDoc)) {
        nextDoc[key] = deepCloneValue(currentDoc[key]);
      }
    }

    nextDoc["schemaVersion"] = step.toVersion;
    currentDoc = nextDoc;
    currentVersion = step.toVersion;
    appliedSteps.push(step.toVersion);
  }

  return {
    ok: true,
    status: "migrated",
    sourceVersion: rawVersion,
    targetVersion,
    document: currentDoc as DeclarativeDocument,
    appliedSteps,
    preservedUnknownFields: detectUnknownFields(currentDoc),
    warnings,
  };
}
