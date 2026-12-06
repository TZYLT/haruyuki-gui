/**
 * Decoding the memory graph one host answer carries.
 *
 * The webview re-decodes every field it trusts, and the graph is no exception:
 * it arrives as an untyped member of a `postMessage` payload, and a row this
 * module cannot read must never be drawn as a smaller store. A member the frame
 * did not carry at all is `unreadable` -- the read stated no file's links, which
 * is not the claim that the store has no links.
 *
 * This lives beside the page container rather than inside it because that file
 * is already close to the repository's per-file line limit, and a decoder is a
 * unit of its own: the container asks it for a reading and draws whatever it
 * certifies.
 */

import type {
  MemoryGraph,
  MemoryGraphLink,
  MemoryGraphMissing,
  MemoryGraphNode,
  MemoryGraphReading,
  MemoryGraphRefusal,
} from "@haruyuki/ui";

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the node, or `null` when it is not one */
function readNode(value: unknown): MemoryGraphNode | null {
  if (!isRecord(value)) return null;

  const path = value["path"];
  const isSystem = value["isSystem"];
  const description = value["description"];
  const kind = value["kind"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof isSystem !== "boolean") return null;
  if (description !== null && typeof description !== "string") return null;
  if (kind !== null && kind !== "markdown" && kind !== "image") return null;

  return { path, isSystem, description, kind };
}

/** @param value any value @returns the link, or `null` when it is not one */
function readLink(value: unknown): MemoryGraphLink | null {
  if (!isRecord(value)) return null;

  const from = value["from"];
  const to = value["to"];

  if (typeof from !== "string" || from === "") return null;
  if (typeof to !== "string" || to === "") return null;

  return { from, to };
}

/** @param value any value @returns the refusal, or `null` when it is not one */
function readRefusal(value: unknown): MemoryGraphRefusal | null {
  if (!isRecord(value)) return null;

  const path = value["path"];
  const message = value["message"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof message !== "string") return null;

  return { path, message };
}

/** @param value any value @returns the missing reference, or `null` when it is not one */
function readMissing(value: unknown): MemoryGraphMissing | null {
  if (!isRecord(value)) return null;

  const path = value["path"];
  const from = value["from"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof from !== "string" || from === "") return null;

  return { path, from };
}

/**
 * Read one row list, refusing the whole list on a bad row.
 *
 * A skipped row would draw a smaller store than the answer stated, which is the
 * one thing a graph must not do silently. One unreadable row therefore makes the
 * graph unreadable and the page says so.
 *
 * @param value the row list
 * @param read the row reader
 * @returns the rows, or `null` when any row is unreadable
 */
function readRows<Row>(value: unknown, read: (row: unknown) => Row | null): readonly Row[] | null {
  if (!Array.isArray(value)) return null;

  const rows: Row[] = [];

  for (const raw of value) {
    const row = read(raw);

    if (row === null) return null;

    rows.push(row);
  }

  return rows;
}

/**
 * Read one host answer's graph member.
 *
 * @param value the frame's `graph` member
 * @returns the graph reading
 */
export function readMemoryGraphReading(value: unknown): MemoryGraphReading {
  if (!isRecord(value)) return { kind: "unreadable" };

  const kind = value["kind"];
  if (kind === "unreadable") return { kind: "unreadable" };
  if (kind !== "graph") return { kind: "unreadable" };

  const raw = value["graph"];
  if (!isRecord(raw)) return { kind: "unreadable" };

  const nodes = readRows(raw["nodes"], readNode);
  const links = readRows(raw["links"], readLink);
  const refused = readRows(raw["refused"], readRefusal);
  const missing = readRows(raw["missing"], readMissing);
  const partial = raw["partial"];
  const total = raw["total"];

  if (nodes === null || links === null || refused === null || missing === null) {
    return { kind: "unreadable" };
  }
  if (typeof partial !== "boolean") return { kind: "unreadable" };
  if (total !== null && (typeof total !== "number" || !Number.isFinite(total) || total < 0)) {
    return { kind: "unreadable" };
  }

  const graph: MemoryGraph = { nodes, links, partial, total, refused, missing };

  return { kind: "graph", graph };
}
