/**
 * The one rule about what can cross the panel channel at all.
 *
 * Why this is its own module
 *   The bridge is the message plumbing: it routes, it correlates, it counts. The
 *   question "would this value survive the host's serialization unchanged" is a
 *   property of the value rather than of the routing, and it is the larger half of
 *   the two. Keeping them together pushed the bridge to the file-size limit, and
 *   the rule there is to split by responsibility rather than to grow a baseline.
 *
 * Why it is a local copy rather than an import
 *   The host applies the same rule from its own package. This module runs in the
 *   browser, and pulling the host's pipe contract into the panel bundle is the
 *   failure the module-graph rule exists to prevent.
 */

/** Deepest nesting {@link isJsonValue} walks before answering `false`. */
const JSON_DEPTH_LIMIT = 32;

/**
 * Whether a value survives the host's serialization unchanged.
 *
 * @param value candidate
 * @returns `true` when the value is JSON
 */
export function isJsonValue(value: unknown): boolean {
  return walkJsonValue(value, 0, new Set<object>());
}

/**
 * Recursion body of {@link isJsonValue}.
 *
 * @param value candidate
 * @param depth current nesting
 * @param ancestors objects on the current path, to detect cycles
 * @returns whether the value is JSON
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

    if (prototype !== Object.prototype && prototype !== null) return false;

    return Object.values(object as Record<string, unknown>).every((item) =>
      walkJsonValue(item, depth + 1, ancestors),
    );
  } finally {
    ancestors.delete(object);
  }
}
