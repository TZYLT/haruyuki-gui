/**
 * The memory page's desktop-side mapping layer.
 *
 * ## What this module owns
 *
 * Everything that is a pure function of an answer: the pane facts folded into
 * the page's scope, the route's readings decoded into the page's view shapes,
 * the failure and acknowledgement classification, and the rules that turn one
 * transport reply into drawable state. Nothing here holds a claim, reads a
 * clock or talks to a bridge, so the mapping can be tested without React and
 * the container that drives it stays about reads and confirmations.
 *
 * ## Why the mapping is not in the container
 *
 * The container also owns an effect, three request tokens and the confirmation
 * gate; mixing them with six decoders would make one file both the wiring and
 * the vocabulary. Keeping the vocabulary separate means a change to what an
 * answer means is a change to this file, and a change to when an answer is
 * applied is a change to the other one.
 *
 * ## Why the readings keep a scope of their own
 *
 * A scope switch and a reconnect both arrive as a render where the pane names a
 * new scope while the readings still describe the previous one. The container
 * therefore never re-stamps an existing reading; this module supplies the
 * state shape in which the old stamp survives after the data is cleared, so
 * the page can name the reason instead of showing an empty folder.
 */

import { memoryFileStateOf, memoryListStateOf } from "@haruyuki/ui";
import type {
  MemoryAck,
  MemoryCommit,
  MemoryFailure,
  MemoryFailureKind,
  MemoryFileContent,
  MemoryFileEntry,
  MemoryFileResult,
  MemoryFileState,
  MemoryGraph,
  MemoryGraphLink,
  MemoryGraphMissing,
  MemoryGraphNode,
  MemoryGraphReading,
  MemoryGraphRefusal,
  MemoryHistoryState,
  MemoryLink,
  MemoryListReading,
  MemoryListResult,
  MemoryListState,
  MemoryScope,
} from "@haruyuki/ui";
import type { MemoryTransportReply } from "./memory-transport.js";

/* ------------------------------------------------------------------------- */
/* The pane's facts                                                          */
/* ------------------------------------------------------------------------- */

/**
 * The pane facts one memory container is drawn from.
 *
 * Every identifier is `null` while the host cannot name it: a home, an agent or
 * a generation that has not been bound yet is not the empty string and not
 * generation zero. The page's `MemoryScope` has no absent value, so
 * {@link memoryScopeOf} maps the unknown halves to its sentinels; a read is
 * started only from facts that are all known.
 */
export interface MemoryPaneFacts {
  /** The home the memory folder lives under, or `null` before one is known. */
  readonly homeId: string | null;
  /** The agent whose memory folder is read, or `null` when none is selected. */
  readonly agentId: string | null;
  /** The host's connection generation, or `null` before a link exists. */
  readonly generation: number | null;
  /** Whether the link that would carry a read is up. */
  readonly link: MemoryLink;
}

/**
 * Fold the pane facts into the page's scope.
 *
 * The unknown halves become the page's own "nothing read yet" values rather
 * than an invented home or agent. A scope that was never read is still a scope,
 * and it is what the page compares a reading against.
 *
 * @param pane the pane facts
 * @returns the scope the page is told it is drawing for
 */
export function memoryScopeOf(pane: MemoryPaneFacts): MemoryScope {
  return {
    homeId: pane.homeId ?? "",
    agentId: pane.agentId ?? "",
    generation: pane.generation ?? 0,
  };
}

/**
 * Whether the pane names everything a read needs, on a live link.
 *
 * A read whose claim is not bound yet would be attributed by the route to
 * whatever the pane resolves to at that moment, which is not a scope this
 * container can stamp. It therefore waits for all three facts rather than
 * reading under a placeholder.
 *
 * @param pane the pane facts
 * @returns whether the container may start a read
 */
export function memoryPaneIsReadable(pane: MemoryPaneFacts): boolean {
  return (
    pane.link.status === "connected" &&
    pane.homeId !== null &&
    pane.agentId !== null &&
    pane.agentId !== "" &&
    pane.generation !== null
  );
}

/* ------------------------------------------------------------------------- */
/* Failures and acknowledgements                                             */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The failure for an answer that was not the reading this container asked for.
 *
 * @returns the page's failure
 */
export function memoryUnreadableFailure(): MemoryFailure {
  return { kind: memoryFailureKindOf("unreadable-answer"), message: "" };
}

/**
 * The failure for a transport that broke its own "never rejects" contract.
 *
 * @returns the page's failure
 */
export function memoryTransportFailure(): MemoryFailure {
  return { kind: memoryFailureKindOf("transport-failed"), message: "" };
}

/**
 * The page's failure kind for one route code.
 *
 * The route's vocabulary is wider than the page's, so the classes are stated
 * once, here, and every failure the container relays passes through them. An
 * unclassified code is `unsupported` rather than `engine`: it means this
 * surface could not use the answer, not that the engine refused.
 *
 * @param code one route failure code, or a code this module invented above
 * @returns the page's kind
 */
export function memoryFailureKindOf(code: string): MemoryFailureKind {
  switch (code) {
    case "permission-denied":
      return "permission-denied";
    case "not-found":
      return "not-found";
    case "timeout":
    case "disconnected":
    case "transport-failed":
      return "transport";
    case "stale":
    case "claim-mismatch":
    case "not-claimed":
      return "scope-mismatch";
    case "refused":
      return "engine";
    default:
      return "unsupported";
  }
}

/**
 * Turn one classified refusal into the page's failure.
 *
 * The engine's own sentence is relayed untouched when the route carried one.
 * When it carried none the message stays empty and the page draws its own
 * fallback sentence, which is the page's contract: an empty message means "the
 * engine named no reason", not "there was no failure".
 *
 * @param failure the route's refusal, or a source this module built
 * @returns the page's failure
 */
export function memoryFailureOf(failure: {
  readonly code: string;
  readonly engineText: string | null;
}): MemoryFailure {
  return {
    kind: memoryFailureKindOf(failure.code),
    message: failure.engineText ?? "",
  };
}

/**
 * Read one write receipt into the page's acknowledgement.
 *
 * @param reading the route's write receipt
 * @returns the acknowledgement, or `null` when the receipt is not one
 */
export function memoryWriteAckOf(reading: unknown): MemoryAck | null {
  if (!isRecord(reading)) return null;

  const committed = reading["committed"];
  const commitSha = reading["commitSha"];

  if (typeof committed !== "boolean") return null;
  if (commitSha !== null && typeof commitSha !== "string") return null;

  return { ok: true, committed, commitSha };
}

/**
 * Read one delete receipt into the page's acknowledgement.
 *
 * `found` is the route's word for "the path was there"; the page's
 * acknowledgement has no member for it, and a delete of an absent path is still
 * a success the engine reports without a commit. The flag is therefore not
 * turned into a failure here.
 *
 * @param reading the route's delete receipt
 * @returns the acknowledgement, or `null` when the receipt is not one
 */
export function memoryDeleteAckOf(reading: unknown): MemoryAck | null {
  if (!isRecord(reading)) return null;

  const committed = reading["committed"];
  const commitSha = reading["commitSha"];

  if (typeof committed !== "boolean") return null;
  if (commitSha !== null && typeof commitSha !== "string") return null;

  return { ok: true, committed, commitSha };
}

/* ------------------------------------------------------------------------- */
/* Decoding the route's readings                                             */
/* ------------------------------------------------------------------------- */

/**
 * Read one list entry the action decoded.
 *
 * The action's view is engine-shaped: `size` is a byte count and `kind` is the
 * word the engine used. `mimeType` and the entry's body are not carried: the
 * page draws the authoritative file read, and a list snapshot is not that read.
 * The entry's resolved `references` are not carried either, and that one has a
 * live consumer: {@link memoryListReadingOf} reads the graph the main process
 * shaped from those same references, so a link reaches this page as a graph
 * edge (with its target checked against the answer) rather than as a raw field
 * each shell would have to interpret.
 *
 * @param value the action's entry
 * @returns the page's entry, or `null` when the shape is not one
 */
function memoryFileEntryOf(value: unknown): MemoryFileEntry | null {
  if (!isRecord(value)) return null;

  const path = value["path"];
  const isSystem = value["isSystem"];
  const description = value["description"];
  const size = value["size"];
  const kind = value["kind"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof isSystem !== "boolean") return null;
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return null;
  if (description !== null && typeof description !== "string") return null;
  if (kind !== "markdown" && kind !== "image" && kind !== null) return null;

  return { path, isSystem, description, sizeBytes: size, kind };
}

/** @param value any value @returns the node, or `null` when it is not one */
function memoryGraphNodeOf(value: unknown): MemoryGraphNode | null {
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
function memoryGraphLinkOf(value: unknown): MemoryGraphLink | null {
  if (!isRecord(value)) return null;

  const from = value["from"];
  const to = value["to"];

  if (typeof from !== "string" || from === "") return null;
  if (typeof to !== "string" || to === "") return null;

  return { from, to };
}

/** @param value any value @returns the refusal, or `null` when it is not one */
function memoryGraphRefusalOf(value: unknown): MemoryGraphRefusal | null {
  if (!isRecord(value)) return null;

  const path = value["path"];
  const message = value["message"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof message !== "string") return null;

  return { path, message };
}

/** @param value any value @returns the missing reference, or `null` when it is not one */
function memoryGraphMissingOf(value: unknown): MemoryGraphMissing | null {
  if (!isRecord(value)) return null;

  const path = value["path"];
  const from = value["from"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof from !== "string" || from === "") return null;

  return { path, from };
}

/**
 * Read one of a graph's row lists, refusing the whole list on a bad row.
 *
 * A row this surface cannot read is not skipped: a graph that quietly dropped a
 * node would draw a smaller store than the answer stated, which is exactly the
 * claim this section must not make. One unreadable row therefore makes the graph
 * unreadable, and the page says so.
 *
 * @param value the row list
 * @param read the row reader
 * @returns the rows, or `null` when any row is unreadable
 */
function memoryGraphRowsOf<Row>(
  value: unknown,
  read: (row: unknown) => Row | null,
): readonly Row[] | null {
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
 * Read one graph out of the route's list reading.
 *
 * The graph is the route's decode of the answer's resolved references, so this
 * function validates a shape rather than deriving one: a `references` field is
 * never seen here, and no link is resolved a second time. A reading that does
 * not carry the graph at all is `unreadable` -- the answer did not state any
 * file's links, which is not the same claim as "this store has no links".
 *
 * @param value the route's `graph` member
 * @returns the graph reading
 */
function memoryGraphReadingOf(value: unknown): MemoryGraphReading {
  if (!isRecord(value)) return { kind: "unreadable" };

  const kind = value["kind"];
  if (kind === "unreadable") return { kind: "unreadable" };
  if (kind !== "graph") return { kind: "unreadable" };

  const raw = value["graph"];
  if (!isRecord(raw)) return { kind: "unreadable" };

  const nodes = memoryGraphRowsOf(raw["nodes"], memoryGraphNodeOf);
  const links = memoryGraphRowsOf(raw["links"], memoryGraphLinkOf);
  const refused = memoryGraphRowsOf(raw["refused"], memoryGraphRefusalOf);
  const missing = memoryGraphRowsOf(raw["missing"], memoryGraphMissingOf);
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

/**
 * Read one list answer into the page's reading.
 *
 * `done` is the host's statement that this is the whole folder. It is cleared
 * when the route flagged a truncation, when an entry could not be decoded, or
 * when the engine's total is larger than what was assembled -- so a short list
 * is always marked partial instead of being drawn as complete. `total` is the
 * engine's count and may be larger than `entries.length`.
 *
 * @param reading the route's list reading
 * @returns the page's reading, or `null` when the answer is not one
 */
export function memoryListReadingOf(reading: unknown): MemoryListReading | null {
  if (!isRecord(reading)) return null;

  const rawEntries = reading["entries"];
  const total = reading["total"];
  const truncated = reading["truncated"];
  const memfsEnabled = reading["memfsEnabled"];
  const memfsInitialized = reading["memfsInitialized"];

  if (!Array.isArray(rawEntries)) return null;
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return null;
  if (typeof truncated !== "boolean") return null;
  if (memfsEnabled !== null && typeof memfsEnabled !== "boolean") return null;
  if (
    memfsInitialized !== undefined &&
    memfsInitialized !== null &&
    typeof memfsInitialized !== "boolean"
  ) {
    return null;
  }

  const entries: MemoryFileEntry[] = [];
  let dropped = false;

  for (const raw of rawEntries) {
    const entry = memoryFileEntryOf(raw);

    if (entry === null) {
      dropped = true;
      continue;
    }

    entries.push(entry);
  }

  const done = !truncated && !dropped && entries.length >= total;

  return {
    entries,
    done,
    total,
    memfsEnabled,
    // The route forwards both flags a list output reported. A flag the engine
    // left unstated stays `null`; an empty folder is never taken as proof that
    // the memory store is uninitialized.
    memfsInitialized: typeof memfsInitialized === "boolean" ? memfsInitialized : null,
    // The graph is decoded, not derived: the main process shaped it from the
    // same answer, whose entries carried the resolved references. Deriving it
    // again here would need the field the projection beside this one drops, and
    // would be a second resolver for the engine's own link rules.
    graph: memoryGraphReadingOf(reading["graph"]),
  };
}

/**
 * Read one file answer into the page's content.
 *
 * The route has no truncation flag and the action does not cap a file read, so
 * `truncated` is `false` rather than a comparison between a byte count and a
 * character count. `encoding` travels unchanged: a base64 answer is bytes and
 * the page renders it as such. The byte size is not in a read answer, so it is
 * `null` instead of being guessed from `content.length`.
 *
 * @param reading the route's file reading
 * @returns the page's content, or `null` when the answer is not one
 */
export function memoryFileContentOf(reading: unknown): MemoryFileContent | null {
  if (!isRecord(reading)) return null;

  const path = reading["path"];
  const encoding = reading["encoding"];
  const content = reading["content"];

  if (typeof path !== "string" || path === "") return null;
  if (encoding !== "utf8" && encoding !== "base64") return null;
  if (typeof content !== "string") return null;

  return {
    path,
    content,
    encoding,
    truncated: false,
    sizeBytes: null,
    returnedChars: content.length,
  };
}

/**
 * Read one history answer's commits and its truncation flag.
 *
 * Every commit is decoded strictly: a malformed one fails the whole history
 * read instead of being dropped, because a silently shortened history reads as
 * a complete one. The route's `truncated` flag is kept as well: it is the
 * engine's own statement that older commits exist, and a missing flag makes the
 * answer unreadable rather than "complete", so this surface never guesses.
 *
 * @param reading the route's history reading
 * @returns the file path, its commits and the route's truncation flag, or
 *   `null` when the answer is not one
 */
export function memoryHistoryReadingOf(reading: unknown): {
  readonly filePath: string;
  readonly commits: readonly MemoryCommit[];
  readonly truncated: boolean;
} | null {
  if (!isRecord(reading)) return null;

  const filePath = reading["filePath"];
  const rawCommits = reading["commits"];
  const truncated = reading["truncated"];

  if (typeof filePath !== "string" || filePath === "") return null;
  if (!Array.isArray(rawCommits)) return null;
  if (typeof truncated !== "boolean") return null;

  const commits: MemoryCommit[] = [];

  for (const raw of rawCommits) {
    if (!isRecord(raw)) return null;

    const sha = raw["sha"];
    const message = raw["message"];
    const timestamp = raw["timestamp"];
    const authorName = raw["authorName"];

    if (typeof sha !== "string" || sha === "") return null;
    if (typeof message !== "string") return null;
    if (typeof timestamp !== "string") return null;
    if (authorName !== null && typeof authorName !== "string") return null;

    commits.push({ sha, message, timestamp, authorName });
  }

  return { filePath, commits, truncated };
}

/** One file read at a revision, as this container exposes it to a host. */
export interface MemoryFileAtRefContent {
  /** The folder-relative path the answer is about. */
  readonly path: string;
  /** The revision the content was read at. */
  readonly ref: string;
  /** The content at that revision; the action refuses binary text before it. */
  readonly content: string;
}

/**
 * Read one ref answer into the host's shape.
 *
 * @param reading the route's ref reading
 * @returns the content, or `null` when the answer is not one
 */
export function memoryFileAtRefOf(reading: unknown): MemoryFileAtRefContent | null {
  if (!isRecord(reading)) return null;

  const path = reading["filePath"];
  const ref = reading["ref"];
  const content = reading["content"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof ref !== "string" || ref === "") return null;
  if (typeof content !== "string") return null;

  return { path, ref, content };
}

/**
 * The result of one ref read, as the container's controller answers it.
 *
 * The failure arm is the page's own failure vocabulary so the host can draw it
 * with the same sentences the page uses.
 */
export type MemoryFileAtRefResult =
  | { readonly ok: true; readonly file: MemoryFileAtRefContent }
  | { readonly ok: false; readonly failure: MemoryFailure };

/* ------------------------------------------------------------------------- */
/* Drawable state                                                            */
/* ------------------------------------------------------------------------- */

/**
 * The three readings and the selection they belong to, stamped with their scope.
 *
 * `scope` is the scope the readings were produced for, not necessarily the
 * scope the pane is drawing now. That difference is what lets the page say
 * "the home changed" instead of painting the previous home's files.
 */
export interface MemoryPageState {
  readonly scope: MemoryScope;
  readonly list: MemoryListState;
  readonly file: MemoryFileState;
  readonly history: MemoryHistoryState;
  readonly selectedPath: string | null;
}

/**
 * The state of a scope nothing has been read for.
 *
 * @param scope the scope the idle readings belong to
 * @returns the idle state
 */
export function idleState(scope: MemoryScope): MemoryPageState {
  return {
    scope,
    list: { kind: "idle" },
    file: { kind: "idle" },
    history: { kind: "idle" },
    selectedPath: null,
  };
}

/**
 * Whether a state carries anything that must be cleared before another scope is
 * drawn.
 *
 * A loading state counts: the request is out and its answer must not land on
 * the new scope. A selection counts even when its read is idle.
 *
 * @param state the state to inspect
 * @returns whether clearing it is a visible change
 */
export function hasReadings(state: MemoryPageState): boolean {
  return (
    state.list.kind !== "idle" ||
    state.file.kind !== "idle" ||
    state.history.kind !== "idle" ||
    state.selectedPath !== null
  );
}

/**
 * Turn one list reply into the page's state.
 *
 * @param reply the transport's answer
 * @returns the list state
 */
export function listStateOf(reply: MemoryTransportReply<"list">): MemoryListState {
  const result: MemoryListResult = reply.ok
    ? ((): MemoryListResult => {
        const reading = memoryListReadingOf(reply.reading);

        return reading === null
          ? { ok: false, failure: memoryUnreadableFailure() }
          : { ok: true, reading };
      })()
    : { ok: false, failure: memoryFailureOf(reply) };

  return memoryListStateOf(result);
}

/**
 * Turn one file reply into the page's state.
 *
 * @param path the path that was read
 * @param reply the transport's answer
 * @returns the file state
 */
export function fileStateOf(path: string, reply: MemoryTransportReply<"read">): MemoryFileState {
  const result: MemoryFileResult = reply.ok
    ? ((): MemoryFileResult => {
        const file = memoryFileContentOf(reply.reading);

        return file === null
          ? { ok: false, failure: memoryUnreadableFailure() }
          : { ok: true, file };
      })()
    : { ok: false, failure: memoryFailureOf(reply) };

  return memoryFileStateOf(path, result);
}

/**
 * Turn one history reply into the page's state, keeping the route's truncation
 * flag.
 *
 * The shared page decides the idle/loading/error/empty/ready arms and now
 * declares `truncated` on both answered arms, so this mapping simply forwards
 * the flag the route stated. A reply that is not readable still fails as a
 * whole, exactly as it did before, because a history that was shortened
 * without saying so reads as complete.
 *
 * @param path the path the history belongs to
 * @param reply the transport's answer
 * @returns the history state
 */
export function historyStateOf(
  path: string,
  reply: MemoryTransportReply<"history">,
): MemoryHistoryState {
  if (!reply.ok) return { kind: "error", failure: memoryFailureOf(reply) };

  const reading = memoryHistoryReadingOf(reply.reading);

  if (reading === null) return { kind: "error", failure: memoryUnreadableFailure() };

  return reading.commits.length === 0
    ? { kind: "empty", path, truncated: reading.truncated }
    : { kind: "ready", path, commits: reading.commits, truncated: reading.truncated };
}
