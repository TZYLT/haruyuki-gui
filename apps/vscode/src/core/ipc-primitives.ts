/**
 * The narrowing vocabulary every host/child message family shares.
 *
 * Why this is its own module
 *   The pipe's contract is narrow-checked field by field, and each family module
 *   (the command call, a backend word, the mod command family) needs the same
 *   handful of predicates and the same refusal shape. Keeping them beside the
 *   message union made every family either import the union's module back --
 *   which is a cycle -- or grow a second copy of "is this a record". This module
 *   is the one place they live, so a family can be checked without knowing the
 *   union and without a second opinion about what JSON-safe means.
 *
 * What belongs here, and what does not
 *   Only the checks that are true of every message: plain-object shape, JSON
 *   safety, a non-empty string, an optional string or string list, membership of
 *   a closed set, the refusal value and the short rendering of a bad kind. Any
 *   rule about a *particular* message stays in that message's module.
 *
 * The JSON rule is load-bearing
 *   `fork` serializes with JSON, so a `Date`, a `Map`, a `BigInt` or a cycle
 *   would either be silently mangled or throw on send. {@link isJsonValue} is the
 *   single check for that, and a caller uses it before it mints an id, so a bad
 *   value fails at the caller instead of corrupting the pipe.
 */

/**
 * A narrowed message, or the reason it was refused. Never throws.
 *
 * The refusal is a value rather than an exception for the same reason the
 * command layer's failures are: the caller is a message loop that must degrade a
 * feature, never a process.
 */
export type NarrowResult<T> =
  { readonly ok: true; readonly message: T } | { readonly ok: false; readonly reason: string };

/** Maximum nesting {@link isJsonValue} walks before refusing the value. */
const JSON_DEPTH_LIMIT = 32;

/** How much of an offending `kind` is quoted back in a refusal reason. */
const KIND_QUOTE_LIMIT = 32;

/**
 * Whether a value is a non-array object.
 *
 * The check is intentionally shallow: the families only decide whether a message
 * is shaped like a record, and the per-kind narrowing decides the rest.
 *
 * @param value any value, typically one that arrived from another process
 * @returns `true` for a non-null, non-array object
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a value survives the child pipe unchanged.
 *
 * `undefined` is permitted (JSON.stringify drops it, and callers build optional
 * fields that way). Everything else outside JSON is refused: functions, symbols,
 * bigints, non-finite numbers, class instances, `Date`, `Map`, `Set`, `RegExp`,
 * and any cycle.
 *
 * @param value candidate payload
 * @returns `true` when `JSON.stringify` can carry the value without loss
 */
export function isJsonValue(value: unknown): boolean {
  return walkJsonValue(value, 0, new Set<object>());
}

/**
 * Recursion body of {@link isJsonValue}.
 *
 * @param value candidate
 * @param depth current nesting depth
 * @param ancestors objects on the current path, used to detect cycles
 * @returns whether the value is JSON-safe
 */
function walkJsonValue(value: unknown, depth: number, ancestors: Set<object>): boolean {
  if (value === null || value === undefined) return true;

  if (depth > JSON_DEPTH_LIMIT) return false;

  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object":
      break;
    default:
      return false;
  }

  const object = value as object;

  if (ancestors.has(object)) return false;

  ancestors.add(object);

  try {
    if (Array.isArray(object)) {
      return object.every((item) => walkJsonValue(item, depth + 1, ancestors));
    }

    const prototype: unknown = Object.getPrototypeOf(object);

    // A class instance, `Date`, `Map`, `Set` or typed array: JSON would keep only
    // its enumerable own fields and silently change what the other side reads.
    if (prototype !== Object.prototype && prototype !== null) return false;

    return Object.values(object as Record<string, unknown>).every((item) =>
      walkJsonValue(item, depth + 1, ancestors),
    );
  } finally {
    ancestors.delete(object);
  }
}

/** @returns whether the value is a non-empty string */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** @returns whether the value is a string or absent */
export function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** @returns whether the value is a list of strings, or absent */
export function isOptionalStringList(value: unknown): value is readonly string[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string"))
  );
}

/** @returns whether the value is one of the closed set */
export function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

/** @returns a short, human-readable rendering of an offending `kind` */
export function describeKind(kind: unknown): string {
  if (typeof kind === "string") return JSON.stringify(kind.slice(0, KIND_QUOTE_LIMIT));
  return typeof kind;
}

/**
 * Build a refusal.
 *
 * @param reason the English ASCII sentence naming the field that failed
 * @returns the failure arm
 */
export function refuse<T>(reason: string): NarrowResult<T> {
  return { ok: false, reason };
}
