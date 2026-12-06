/**
 * The shapes the memory page draws, and the injection that feeds it.
 *
 * ## Why these are view shapes and not engine types
 *
 * The renderer may not value-import the engine client and may not know a wire
 * id. A host that can reach the engine decodes the answer and hands the page a
 * value from this file; the page then owns only what it can prove from that
 * answer. Keeping the decode on the host side also means this module compiles
 * and is tested without a socket, which is what lets it be written before the
 * shell wiring lands.
 *
 * The field names follow the capability's own vocabulary -- a list entry's
 * `is_system`, a file's `encoding`, a window's `committed`/`commit_sha` -- minus
 * the wire's snake case. A host therefore renames nothing, and a shape that
 * moved on the wire fails to compile here instead of drifting into a second
 * vocabulary.
 *
 * ## Why the readings carry the scope they were read for
 *
 * A host re-renders this page when the home, the agent or the connection
 * changes. In the frame between that change and the new read finishing, the
 * values a host still holds describe the previous scope. Drawing them under the
 * new one would present one home's files as another's. The readings therefore
 * carry a {@link MemoryScope} of their own, and the page compares it with the
 * scope it was told to draw: a mismatch is cleared state, with the reason named,
 * not a list.
 *
 * ## Why "not reported" is `null`, not zero
 *
 * The engine omits `memfs_enabled`, `memfs_initialized` and `total` when it has
 * nothing to say, and a list chunk's count is not the folder's size. Every
 * optional number is `number | null` and every optional flag is
 * `boolean | null`, so the page can say "not reported" instead of inventing a
 * figure.
 *
 * ## Why a request's answer is not the outcome
 *
 * Deleting or writing is a request. The engine's answer says what the request
 * itself reported (`committed`, `commit_sha`) and nothing about the file's new
 * state, so the page draws the acknowledgement as a sentence and asks the host
 * to re-read; it never derives "the file changed" from the ack.
 */

import type { MemoryTranslator } from "./copy.js";
import type { MemoryLifecycleActions, MemoryLifecycleFacts } from "./lifecycle.js";

/**
 * The home, agent and connection one reading belongs to.
 *
 * `generation` is the host's connection generation, bumped on every reconnect.
 * A reconnect keeps the same home and agent, so neither identifier can tell an
 * old answer from a new one; the generation is what does.
 */
export interface MemoryScope {
  /** The home directory the memory folder lives under. */
  readonly homeId: string;
  /** The agent whose memory folder is read; `""` when no agent is selected. */
  readonly agentId: string;
  /** The host's connection generation. */
  readonly generation: number;
}

/**
 * Whether the page may read at all.
 *
 * `disconnected` is its own arm rather than an error: an error is a read that
 * failed and can be retried, while a dropped link means nothing read over it can
 * be shown. The page clears what it drew and names the reason; `reason` keeps
 * the host's or engine's own sentence when there is one.
 */
export type MemoryLink =
  | { readonly status: "connected" }
  | { readonly status: "disconnected"; readonly reason: string | null };

/**
 * Why a read or a request failed.
 *
 * A closed set, not a free string: the page branches its heading on the kind,
 * and a host that had to invent a kind would be writing copy. `message` carries
 * the engine's own text unchanged -- the page relays it rather than replacing
 * it -- and is `""` when the engine named no reason.
 */
export type MemoryFailureKind =
  "permission-denied" | "not-found" | "unsupported" | "transport" | "scope-mismatch" | "engine";

/** One failed read or refused request, with the engine's sentence kept intact. */
export interface MemoryFailure {
  /** A stable classification the host assigned; the page branches on it. */
  readonly kind: MemoryFailureKind;
  /** The engine's text, or `""` when it named none. */
  readonly message: string;
}

/**
 * One row of `memory.list`.
 *
 * The wire row also carries the file's content. It is deliberately dropped here:
 * the reader shows the authoritative `memory.readFile` answer, and drawing a
 * list snapshot as if it were that read would be a second source for one file.
 * `kind` and `mimeType` are optional on the wire, so an omitted value is `null`.
 */
export interface MemoryFileEntry {
  /** The folder-relative path; the engine's own spelling is kept. */
  readonly path: string;
  /** Whether the engine marks this file as part of the system set. */
  readonly isSystem: boolean;
  /** The entry's description, or `null` when the engine reported none. */
  readonly description: string | null;
  /** The file's size in bytes, as the list reported it. */
  readonly sizeBytes: number;
  /** What the engine says the file is, or `null` when it did not say. */
  readonly kind: "markdown" | "image" | null;
}

/**
 * One node of this agent's memory graph.
 *
 * A node exists because the answer carried an entry for it, and for no other
 * reason: no synthetic root, no directory, no node for a link target that is
 * not itself an entry. `path` is the engine's own spelling, because it is also
 * the argument the page hands its existing `openFile`.
 */
export interface MemoryGraphNode {
  /** The entry's path as the listing spelled it. */
  readonly path: string;
  /** Whether the engine marks this file as part of the system set. */
  readonly isSystem: boolean;
  /** The entry's description, or `null` when the engine reported none. */
  readonly description: string | null;
  /** What the engine says the entry is, or `null` when it did not say. */
  readonly kind: "markdown" | "image" | null;
}

/**
 * One link: a reference one entry stated, already resolved by the engine.
 *
 * The page draws this pair and never re-resolves it. The engine's target rules
 * (`system/` prefixing, a `.md` suffix, a dropped `|label`) are its own, and a
 * second resolver here would disagree with it.
 */
export interface MemoryGraphLink {
  /** The path of the entry that stated the reference. */
  readonly from: string;
  /** The referenced path, as the listing stated it. */
  readonly to: string;
}

/** A path the existing scope check refused, with the host's own sentence. */
export interface MemoryGraphRefusal {
  /** The path the listing or a reference named. */
  readonly path: string;
  /** The host's refusal sentence, drawn unchanged. */
  readonly message: string;
}

/** A referenced path that is not an entry of the listing: never drawn as a node. */
export interface MemoryGraphMissing {
  /** The referenced path the listing stated. */
  readonly path: string;
  /** The entry that referenced it. */
  readonly from: string;
}

/**
 * One graph, as the listing states it.
 *
 * `partial` is the listing's own incompleteness: a cut-short read, a link the
 * graph could not draw, or an answer that stated links for only some entries.
 * The page draws a partial graph and says so; it never presents one as the whole
 * store.
 */
export interface MemoryGraph {
  /** One node per entry the listing carried, in the engine's order. */
  readonly nodes: readonly MemoryGraphNode[];
  /** One link per stated reference whose target is a node, deduplicated. */
  readonly links: readonly MemoryGraphLink[];
  /** The listing was cut short, or a stated link could not be drawn. */
  readonly partial: boolean;
  /** The listing's own entry count, or `null` when it reported none. */
  readonly total: number | null;
  /** References the scope check refused; their paths are not drawn. */
  readonly refused: readonly MemoryGraphRefusal[];
  /** References whose target is not a node; their paths are not drawn. */
  readonly missing: readonly MemoryGraphMissing[];
}

/**
 * What this listing states about the graph.
 *
 * `unreadable` is not an empty graph: the engine omits `references` unless the
 * read asked for them, so an answer with entries and no stated links says
 * nothing about this agent's links. `graph` with zero nodes is the opposite
 * case — a real, empty memory store.
 */
export type MemoryGraphReading =
  { readonly kind: "unreadable" } | { readonly kind: "graph"; readonly graph: MemoryGraph };

/**
 * One completed or in-progress `memory.list` reading.
 *
 * `done` is the stream's own completion flag: the engine sends the entries in
 * chunks, so a list that has arrived in part is a real state and must be marked
 * as partial rather than presented as the whole folder. A host that stopped
 * assembling before the engine's last chunk -- because a cap was reached, say --
 * sets it to `false` as well, so the page never claims a whole folder it did not
 * read. `total` is the engine's reported count, which can be larger than
 * `entries.length` while the read is incomplete.
 */
export interface MemoryListReading {
  /** The entries received so far, in the engine's order. */
  readonly entries: readonly MemoryFileEntry[];
  /** Whether the engine flagged the last chunk as the last one. */
  readonly done: boolean;
  /** The engine's reported entry count, or `null` when it reported none. */
  readonly total: number | null;
  /** `memfs_enabled` from the list output, or `null` when not reported. */
  readonly memfsEnabled: boolean | null;
  /** `memfs_initialized` from the list output, or `null` when not reported. */
  readonly memfsInitialized: boolean | null;
  /**
   * The graph this listing states, or that it states none.
   *
   * It travels with the reading rather than as a second request: it is derived
   * from this exact answer, so it belongs to the same scope and is cleared by
   * the same rule. A host that never asks for references leaves it `unreadable`
   * instead of claiming an empty graph.
   */
  readonly graph: MemoryGraphReading;
}

/** The list as the page draws it. */
export type MemoryListState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly failure: MemoryFailure }
  | { readonly kind: "ready"; readonly reading: MemoryListReading };

/**
 * One file's authoritative read.
 *
 * `truncated` is the host's statement, not a derivation. The engine's read
 * output has no truncation flag: a host that caps a large read says so, and the
 * page marks the text as incomplete. Comparing `sizeBytes` with the content
 * length would be a guess -- bytes are not characters, and a cap is the host's
 * decision -- so the page never infers it.
 */
export interface MemoryFileContent {
  /** The path this read answered for. */
  readonly path: string;
  /** The content the engine returned. */
  readonly content: string;
  /** How the content is encoded; base64 is not drawn as text. */
  readonly encoding: "utf8" | "base64";
  /** Whether the host stopped the read before the end of the file. */
  readonly truncated: boolean;
  /** The file's size in bytes when known, or `null`. */
  readonly sizeBytes: number | null;
  /** Characters the host returned, or `null` when it did not count. */
  readonly returnedChars: number | null;
}

/**
 * The reader as the page draws it.
 *
 * `missing` is `memory.readFile` answering `content: null`: the path has no
 * content at that ref, which is not the same as an empty file and not the same
 * as a failed read.
 */
export type MemoryFileState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly path: string }
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "error"; readonly failure: MemoryFailure }
  | { readonly kind: "ready"; readonly file: MemoryFileContent };

/** One `memory.history` commit. */
export interface MemoryCommit {
  /** The commit sha. */
  readonly sha: string;
  /** The commit message. */
  readonly message: string;
  /** The commit timestamp, as the engine wrote it. */
  readonly timestamp: string;
  /** The author's name, or `null` when the commit carries none. */
  readonly authorName: string | null;
}

/**
 * One file's history as the page draws it.
 *
 * `idle` means the host did not ask for a history: the section is then not
 * drawn at all, so a page with no history action promises nothing. `empty` is a
 * history that was read and has no commits, which is a different sentence.
 *
 * `ready` and `empty` carry `truncated` because the engine's history answer
 * states whether it stopped before the oldest commit: an incomplete history
 * must not read as a complete one, and only an answer that reported the flag
 * can back the notice the page draws. A failed read has no answer to state it,
 * and a read still in flight has not reported one yet.
 */
export type MemoryHistoryState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly path: string }
  | { readonly kind: "empty"; readonly path: string; readonly truncated: boolean }
  | { readonly kind: "error"; readonly failure: MemoryFailure }
  | {
      readonly kind: "ready";
      readonly path: string;
      readonly commits: readonly MemoryCommit[];
      readonly truncated: boolean;
    };

/** The three readings a host delivers, stamped with the scope they belong to. */
export interface MemoryReadings {
  /** The scope these readings were produced for. */
  readonly scope: MemoryScope;
  /** The folder listing. */
  readonly list: MemoryListState;
  /** The selected file's read, or why there is none. */
  readonly file: MemoryFileState;
  /** The selected file's history. */
  readonly history: MemoryHistoryState;
}

/**
 * The answer to one write or delete request.
 *
 * `committed` is the engine's field: a write can succeed without a commit, and
 * the page says so instead of implying git history that does not exist.
 */
export type MemoryAck =
  | {
      readonly ok: true;
      /** Whether the engine reported that it committed. */
      readonly committed: boolean;
      /** The commit sha the engine returned, or `null`. */
      readonly commitSha: string | null;
    }
  | { readonly ok: false; readonly failure: MemoryFailure };

/**
 * The read actions a host may inject.
 *
 * Every one is optional: a control is drawn only when the verb behind it exists,
 * so a page mounted without a reload does not offer a button that would do
 * nothing. Selecting a file is an action rather than page state because the
 * read that follows it belongs to the host's adapter.
 */
export interface MemoryReadActions {
  /** Select one memory file; the host reads it and its history. */
  readonly openFile?: (path: string) => void;
  /** Re-read the folder listing. */
  readonly reloadList?: () => void;
  /** Re-read the selected file. */
  readonly reloadFile?: () => void;
  /** Re-read the selected file's history. */
  readonly reloadHistory?: () => void;
}

/**
 * The write actions a host may inject.
 *
 * Absent entirely means the page is read-only: no editor, no save, no delete and
 * a copy-package sentence saying so. Supplying the object enables all three,
 * because a host that can write one file can write any.
 */
export interface MemoryWriteActions {
  /** Write one file and commit it. Never rejects in a correct host. */
  readonly saveFile: (input: {
    readonly path: string;
    readonly content: string;
  }) => Promise<MemoryAck>;
  /** Delete one file and commit the deletion. Never rejects in a correct host. */
  readonly deleteFile: (input: { readonly path: string }) => Promise<MemoryAck>;
}

/**
 * The sentence shown after a write or delete request settles.
 *
 * A closed union, because the sentence differs per kind. The engine's own
 * failure text stays in `failure.message`; every other sentence comes from the
 * copy map.
 */
export type MemoryNotice =
  | {
      readonly kind: "save-accepted";
      readonly path: string;
      readonly committed: boolean;
      readonly commitSha: string | null;
    }
  | {
      readonly kind: "delete-accepted";
      readonly path: string;
      readonly committed: boolean;
      readonly commitSha: string | null;
    }
  | { readonly kind: "action-failed"; readonly path: string; readonly failure: MemoryFailure };

/** Everything a host must supply for the memory page body. */
export interface MemoryPageInjection {
  /** The home, agent and connection the page is drawing for. */
  readonly scope: MemoryScope;
  /** Whether the link that produced the readings is still up. */
  readonly link: MemoryLink;
  /** The three readings, stamped with the scope they belong to. */
  readonly readings: MemoryReadings;
  /** The copy the page draws, injected so no sentence is hard-coded here. */
  readonly t: MemoryTranslator;
  /** Read verbs. A control exists only when its verb does. */
  readonly actions?: MemoryReadActions;
  /** Write verbs. Absent means the page is read-only. */
  readonly writes?: MemoryWriteActions;
  /**
   * Store-lifecycle verbs. Absent means this shell performs none of them, and
   * the lifecycle section is not drawn at all.
   */
  readonly lifecycle?: MemoryLifecycleActions;
  /** What the host last learned about the store, or `null` before any read. */
  readonly lifecycleFacts?: MemoryLifecycleFacts | null;
}
