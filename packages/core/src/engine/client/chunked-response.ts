/**
 * Multi-frame response accumulation for tracked commands that stream chunks
 * under a single request id (`memory.list`).
 */

import type { CapabilityName } from "@haruyuki/protocol";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a capability streams multiple reply frames sharing one correlation id
 * until `done: true`.
 */
export function isChunkedCapability(capability: CapabilityName): boolean {
  return capability === "memory.list";
}

/**
 * Whether a decoded payload is an intermediate chunk (`done === false`) whose
 * entries should be buffered while the request stays in flight.
 */
export function isIncompleteListChunk(data: unknown): data is Record<string, unknown> {
  return isPlainRecord(data) && Array.isArray(data["entries"]) && data["done"] === false;
}

/**
 * Merge buffered intermediate chunks into the final `done: true` payload.
 *
 * Keeps the final chunk's non-list fields while concatenating all `entries` in
 * arrival order and computing the highest reported `total`.
 */
export function mergeChunkedListData(
  buffered: readonly Record<string, unknown>[],
  finalData: unknown,
): unknown {
  if (!isPlainRecord(finalData) || !Array.isArray(finalData["entries"])) {
    return finalData;
  }

  const entries: unknown[] = [];
  let maxTotal = 0;
  let hasNumericTotal = false;
  let memfsEnabled: boolean | undefined;
  let memfsInitialized: boolean | undefined;

  for (const chunk of [...buffered, finalData]) {
    const chunkEntries = chunk["entries"];
    if (Array.isArray(chunkEntries)) {
      entries.push(...chunkEntries);
    }

    const total = chunk["total"];
    if (typeof total === "number" && Number.isSafeInteger(total) && total >= 0) {
      maxTotal = Math.max(maxTotal, total);
      hasNumericTotal = true;
    }

    if (typeof chunk["memfs_enabled"] === "boolean") {
      memfsEnabled = chunk["memfs_enabled"];
    }
    if (typeof chunk["memfs_initialized"] === "boolean") {
      memfsInitialized = chunk["memfs_initialized"];
    }
  }

  return {
    ...finalData,
    entries,
    total: hasNumericTotal ? Math.max(maxTotal, entries.length) : entries.length,
    done: finalData["done"] === true,
    ...(memfsEnabled === undefined ? {} : { memfs_enabled: memfsEnabled }),
    ...(memfsInitialized === undefined ? {} : { memfs_initialized: memfsInitialized }),
  };
}
