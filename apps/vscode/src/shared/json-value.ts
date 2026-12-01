/**
 * Whether one value can cross a page message as JSON at all.
 *
 * Why this module exists
 *   A page's params are carried as JSON in both directions: the host writes them
 *   onto the document with `JSON.stringify`, and a re-open compares two records
 *   by that same encoding. A value JSON would drop (a function, `undefined`,
 *   `NaN`) or refuse (a cycle, a `BigInt`) is therefore not a params record this
 *   shell can carry. Accepting one only moves the failure to a `JSON.stringify`
 *   call that cannot name the request it was carrying, where it reads as a
 *   generic failure. This module is the one rule both the reader in the webview
 *   and the writer in the extension host answer with.
 *
 * Why not `JSON.stringify` alone
 *   It answers the cycle and the `BigInt`, and silently drops everything else: a
 *   record whose field vanished would reach the page as a smaller record than the
 *   caller wrote, which is the same class of bug and harder to see. The walk
 *   refuses every value JSON cannot reproduce.
 *
 * Why the depth is bounded
 *   `JSON.stringify` refuses a cycle but happily encodes a very deep tree, and a
 *   params record is a small piece of routing data rather than a document. The
 *   bound turns a pathological value into a refusal instead of a stack the panel
 *   has to walk.
 */

/** Deepest nesting {@link isJsonValue} walks before answering `false`. */
const JSON_DEPTH_LIMIT = 32;

/**
 * Whether a value survives a JSON round trip unchanged.
 *
 * @param value the candidate
 * @returns `true` when the value is JSON this shell can carry
 */
export function isJsonValue(value: unknown): boolean {
  return walkJsonValue(value, 0, new Set<object>());
}

/**
 * Recursion body of {@link isJsonValue}.
 *
 * @param value the candidate at this level
 * @param depth its nesting depth
 * @param ancestors objects on the current path, to detect a cycle
 * @returns whether the value is JSON
 */
function walkJsonValue(value: unknown, depth: number, ancestors: Set<object>): boolean {
  if (depth > JSON_DEPTH_LIMIT) return false;

  if (value === null || typeof value === "string" || typeof value === "boolean") return true;

  // `undefined`, a function and a symbol would be dropped from an object and
  // become `null` in an array; a `BigInt` would throw. None of them is carried.
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;

  const object: object = value;

  if (ancestors.has(object)) return false;

  ancestors.add(object);

  try {
    if (Array.isArray(object)) {
      return object.every((item) => walkJsonValue(item, depth + 1, ancestors));
    }

    // A `Date`, a `Map`, a class instance: `JSON.stringify` would keep only the
    // enumerable fields and silently change what the page receives. Only a plain
    // record is a params record.
    const prototype: unknown = Object.getPrototypeOf(object);

    if (prototype !== Object.prototype && prototype !== null) return false;

    return Object.values(object as Record<string, unknown>).every((item) =>
      walkJsonValue(item, depth + 1, ancestors),
    );
  } finally {
    ancestors.delete(object);
  }
}
