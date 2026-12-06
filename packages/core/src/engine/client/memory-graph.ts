/**
 * The memory graph: the per-agent node/link set the engine's own `memory.list`
 * answer states, shaped into something a surface can draw.
 *
 * ## Where every fact comes from
 *
 * The engine resolves wiki links. Given `include_references: true`, each
 * markdown entry of a `memory.list` answer carries `references`, already
 * resolved against the files that exist in the agent's memory directory:
 * `[[target]]` and `[[target|label]]` in a body become a path, `[[core]]` can
 * become `system/core.md`, and a target that names no real file produces no
 * reference at all. That resolution is the engine's, and this module never
 * repeats it: a reference is used exactly as the answer spelled it, because the
 * engine's `system/` fallback and extension rules are not guessable from a
 * rendered body. Reading a body for `[[...]]` here would produce a second,
 * divergent resolver and edges that point at nothing.
 *
 * Two properties of the field decide the whole shape:
 *
 * - **Absent is not empty.** The engine omits `references` unless the flag was
 *   asked for, and the decoder models that as `null` (`memory-codec.ts`
 *   `readReferenceList`). `[]` means "asked, and this file links nowhere";
 *   `null` means "the answer does not state this file's links". A graph built
 *   from an answer whose entries are all `null` therefore is not an empty
 *   graph, it is an unreadable one, and {@link memoryGraphOf} says so.
 * - **References are stated, never inferred.** Every link in the result is one
 *   the answer carried. A link whose target is not among the answer's entries
 *   is dropped and recorded, never turned into a node: a node exists because
 *   an entry exists, and nothing else makes one.
 *
 * ## The permission question is the existing one
 *
 * Whether this reader may draw a path is decided by {@link readMemoryPath},
 * the same check `memory.readFile` applies before a file is opened (the path
 * must be a non-empty relative path inside the memory root, with no drive
 * letter, control character or `..` segment). Reusing it means a node is drawn
 * only when opening that file would be permitted by the same rule that already
 * governs the page's reader, and a path the rule refuses is reported with the
 * host's own sentence rather than silently skipped. There is no second
 * permission rule here.
 *
 * ## No I/O
 *
 * The reader is a pure function over one answer it is handed. It does not list,
 * read or stat anything, does not know a shell, and never asks a second time:
 * a graph is a reading of exactly the answer in hand, which is what lets a
 * shell stamp it with the scope it was read under and clears it with that scope.
 */

import { memoryPathFailure, readMemoryPath } from "./memory.js";

/** One node: a file entry the answer carried, in the engine's own spelling. */
export interface MemoryGraphNode {
  /** The entry's path as the answer spelled it. */
  readonly path: string;
  /** Whether the engine marks this file as part of the system set. */
  readonly isSystem: boolean;
  /** The entry's description, or `null` when the engine reported none. */
  readonly description: string | null;
  /** What the engine says the entry is, or `null` when it did not say. */
  readonly kind: "markdown" | "image" | null;
}

/** One link: a reference one entry stated, resolved by the engine. */
export interface MemoryGraphLink {
  /** The path of the entry that carried the reference. */
  readonly from: string;
  /** The referenced path, as the answer spelled it. */
  readonly to: string;
}

/** A path the existing scope check refused, with the host's sentence. */
export interface MemoryGraphRefusal {
  /** The path the answer or the reference named. */
  readonly path: string;
  /** The host's own refusal sentence; never this module's paraphrase. */
  readonly message: string;
}

/** A reference whose target is not among the answer's entries: never a node. */
export interface MemoryGraphMissing {
  /** The referenced path the answer stated. */
  readonly path: string;
  /** The entry that referenced it. */
  readonly from: string;
}

/**
 * One graph as a surface draws it.
 *
 * `partial` is the answer's own incompleteness: the listing was cut short, it
 * carried links for only some entries, or a reference named a target that is
 * not an entry. A partial graph is drawn and said to be partial, never
 * presented as the whole store.
 */
export interface MemoryGraph {
  /** One node per entry the answer carried, in the engine's order. */
  readonly nodes: readonly MemoryGraphNode[];
  /** One link per stated reference whose target is a node, deduplicated. */
  readonly links: readonly MemoryGraphLink[];
  /** The listing was cut short or a stated link could not be drawn. */
  readonly partial: boolean;
  /** The answer's own entry count, or `null` when it reported none. */
  readonly total: number | null;
  /** References the scope check refused; their paths are not drawn. */
  readonly refused: readonly MemoryGraphRefusal[];
  /** References whose target is not a node; their paths are not drawn. */
  readonly missing: readonly MemoryGraphMissing[];
}

/** What one answer states about this agent's memory graph. */
export type MemoryGraphReading =
  /** The answer did not state any entry's references: nothing here is readable. */
  | { readonly kind: "unreadable" }
  /** The answer states the entries, and for at least one entry its references. */
  | { readonly kind: "graph"; readonly graph: MemoryGraph };

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One entry as this reader uses it: the members a node needs, and its links. */
interface GraphEntry {
  readonly path: string;
  readonly isSystem: boolean;
  readonly description: string | null;
  readonly kind: "markdown" | "image" | null;
  /** `[]` when the answer stated no links; `null` when it stated nothing. */
  readonly references: readonly string[] | null;
}

/**
 * Read one entry of an answer, or `null` when it cannot be read.
 *
 * The strictness mirrors the reply codec: `path` and `references` decide what
 * the graph says, so an unreadable one refuses the answer instead of being
 * guessed at. Display members fall back, because a missing description is not a
 * claim about the graph.
 *
 * @param value the entry the answer carried
 * @returns the entry, or `null` when a structural member is unreadable
 */
function readGraphEntry(value: unknown): GraphEntry | null {
  if (!isRecord(value)) return null;

  const path = value["path"];
  const isSystem = value["isSystem"];
  if (typeof path !== "string" || path === "") return null;
  if (typeof isSystem !== "boolean") return null;

  const description = value["description"];
  if (description !== null && description !== undefined && typeof description !== "string") {
    return null;
  }

  // A display member: an unstated or unrecognised word is `null`, not a refusal,
  // exactly as the reply codec treats it.
  const kindWord = value["kind"];
  const kind = kindWord === "markdown" || kindWord === "image" ? kindWord : null;

  const references = value["references"];
  if (references !== null && references !== undefined) {
    if (!Array.isArray(references)) return null;
    if (!references.every((item) => typeof item === "string" && item !== "")) return null;
  }

  return {
    path,
    isSystem,
    description: typeof description === "string" ? description : null,
    kind,
    references: Array.isArray(references) ? references : null,
  };
}

/**
 * Build this agent's memory graph from one `memory.list` answer.
 *
 * The answer is the action's own reading — the object a shell hands its route,
 * with an `entries` array — and the flag it must have been read with is
 * `include_references: true`. Every rule below is a statement about that answer
 * and nothing else:
 *
 * 1. **Nodes are entries.** One node per entry, in the answer's order, images
 *    included: an entry is the only thing that makes a node. No synthetic root,
 *    no directory, no node for a link target.
 * 2. **Links are stated references.** For each entry whose `references` is an
 *    array, each reference becomes a link to the entry it names, deduplicated
 *    on the pair, in the answer's order. A self-reference is not drawn (the
 *    engine already drops those; this is the same rule kept at the boundary).
 * 3. **A target that is not a node is not drawn.** It is recorded as
 *    {@link MemoryGraphMissing} and raises `partial`, because a stated link the
 *    graph cannot draw means the graph is less than the answer. The engine
 *    resolves against files that exist, so this can only happen when the answer
 *    is inconsistent with itself (a cut-short listing, or an answer assembled
 *    from more than one read); the surface reports it rather than inventing a
 *    node for it.
 * 4. **A refused path is not drawn.** Both entry paths and reference targets
 *    pass through {@link readMemoryPath}. A path it refuses is recorded with
 *    the host's sentence in {@link MemoryGraphRefusal} and is not a node or a
 *    link; it is never silently skipped.
 * 5. **All-null references is unreadable, not empty.** If the answer carried
 *    entries and stated no entry's references, the answer does not say what
 *    this agent's links are, and no graph can be honestly derived from it. An
 *    answer with zero entries is the opposite case: a real, empty graph.
 * 6. **Incompleteness travels.** `truncated` on the reading, a mixture of
 *    stated and unstated entry references, and a dropped link all raise
 *    `partial`.
 *
 * @param answer the `memory.list` reading, with references requested
 * @returns the graph the answer states, or that it states none
 */
export function memoryGraphOf(answer: unknown): MemoryGraphReading {
  if (!isRecord(answer)) return { kind: "unreadable" };

  const rawEntries = answer["entries"];
  if (!Array.isArray(rawEntries)) return { kind: "unreadable" };

  const entries: GraphEntry[] = [];
  for (const raw of rawEntries) {
    const entry = readGraphEntry(raw);
    if (entry === null) return { kind: "unreadable" };
    entries.push(entry);
  }

  const stated = entries.filter((entry) => entry.references !== null).length;
  if (entries.length > 0 && stated === 0) return { kind: "unreadable" };

  const total = answer["total"];
  const truncated = answer["truncated"] === true;

  const nodes: MemoryGraphNode[] = [];
  /** The entry path a normalised path names; the first spelling wins. */
  const byPath = new Map<string, string>();
  const refused: MemoryGraphRefusal[] = [];

  for (const entry of entries) {
    const read = readMemoryPath(entry.path);
    if (!read.ok) {
      refused.push({ path: entry.path, message: memoryPathFailure(read.problem).message });
      continue;
    }
    if (byPath.has(read.path)) continue;
    byPath.set(read.path, entry.path);
    nodes.push({
      path: entry.path,
      isSystem: entry.isSystem,
      description: entry.description,
      kind: entry.kind,
    });
  }

  const links: MemoryGraphLink[] = [];
  const missing: MemoryGraphMissing[] = [];
  const seenLinks = new Set<string>();

  for (const entry of entries) {
    const references = entry.references;
    if (references === null) continue;

    const from = readMemoryPath(entry.path);
    if (!from.ok) continue;

    for (const reference of references) {
      const target = readMemoryPath(reference);
      if (!target.ok) {
        refused.push({ path: reference, message: memoryPathFailure(target.problem).message });
        continue;
      }

      const to = byPath.get(target.path);
      if (to === undefined) {
        missing.push({ path: reference, from: entry.path });
        continue;
      }
      if (to === entry.path) continue;

      const key = `${from.path}\u0000${target.path}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      links.push({ from: entry.path, to });
    }
  }

  return {
    kind: "graph",
    graph: {
      nodes,
      links,
      partial:
        truncated ||
        refused.length > 0 ||
        missing.length > 0 ||
        (stated > 0 && stated < entries.length && entries.length > 0),
      total: typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : null,
      refused,
      missing,
    },
  };
}
