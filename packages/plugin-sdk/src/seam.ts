/**
 * Capability Seam tokens for decoupled Definition / Provider / Consumer composition.
 */

const SEAM_TOKEN_MARKER = Symbol.for("zenshi.seam.token");
const SEAM_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*(?:[.:/-][a-zA-Z0-9]+)*$/;

declare const SEAM_TYPE_BRAND: unique symbol;

export interface SeamToken<T> {
  readonly id: string;
  readonly description: string;
  readonly symbol: symbol;
  readonly [SEAM_TOKEN_MARKER]: true;
  readonly [SEAM_TYPE_BRAND]?: T;
}

/**
 * Define a strongly-typed Capability Seam token.
 * Tokens with the same `id` share a deterministic global symbol so providers and
 * consumers resolve consistently across module boundaries.
 */
export function defineSeam<T>(id: string, description: string): SeamToken<T> {
  const trimmedId = id.trim();
  if (!trimmedId || !SEAM_ID_PATTERN.test(trimmedId)) {
    throw new Error(
      `Invalid seam id "${id}". Expected an alphanumeric identifier with optional ".", ":", "/", or "-" separators.`,
    );
  }
  const trimmedDescription = description.trim();
  if (!trimmedDescription) {
    throw new Error(`Seam "${trimmedId}" must provide a non-empty description.`);
  }

  const token: SeamToken<T> = Object.freeze({
    id: trimmedId,
    description: trimmedDescription,
    symbol: Symbol.for(`zenshi.seam:${trimmedId}`),
    [SEAM_TOKEN_MARKER]: true as const,
  });

  return token;
}

/**
 * Runtime type guard for SeamToken values.
 */
export function isSeamToken(value: unknown): value is SeamToken<unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<PropertyKey, unknown>;
  return (
    candidate[SEAM_TOKEN_MARKER] === true &&
    typeof candidate["id"] === "string" &&
    typeof candidate["description"] === "string" &&
    typeof candidate["symbol"] === "symbol"
  );
}
