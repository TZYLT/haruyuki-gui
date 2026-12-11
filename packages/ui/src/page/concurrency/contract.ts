/**
 * What the concurrent-work page is handed, and what it may ask a host to do.
 *
 * ## Why the page takes an injection instead of reaching for a transport
 *
 * The queue's entries and the subagent runs both come from the engine, and the
 * transport, the scope and the connection belong to the shell that mounted the
 * page. A page that minted request ids or read a store would be a second owner of
 * that scope. So every fact arrives as data and every verb arrives as a function,
 * the same arrangement the dream and context pages use.
 *
 * ## The queue reading is not a QueueEntity
 *
 * `entity.queue.items` holds the engine's raw records, and one of those records
 * carries two identities: `client_message_id`, which the departure list names, and
 * `id`, which is the value `queue.remove` accepts as `item_id`. The engine matches
 * that command on `id` alone, so an entry without one cannot be removed at all.
 * Flattening the record into {@link QueuedTurnView} keeps that rule at one seam:
 * the host names the removable id, and the page never guesses which field to send.
 *
 * ## A removal has three outcomes, not two
 *
 * The engine's reply says only whether an entry left; it does not say why, and it
 * carries no disposition. The disposition -- `dequeued` or `cancelled` -- appears
 * in the `removed` list of the queue frame that follows the removal, and the core
 * queue fold drops that list once it has matched the ids. So a host may know the
 * disposition, may know only that the entry left, or may learn that the entry was
 * already gone (another tab removed it, or it started). {@link QueueRemovalOutcome}
 * keeps those three apart, and the page never invents the middle one as success on
 * the first: an outcome with no disposition is drawn as "left the queue" rather
 * than as a claim about who removed it.
 *
 * ## Why a reading is a union
 *
 * `null` would collapse "not told", "asking" and "empty" into one value, and the
 * three need three different sentences. Each reading therefore says which of
 * loading / ready / error it is, and an empty list is a measured answer inside
 * `ready`, never a stand-in for a missing one.
 *
 * ## Nothing here polls
 *
 * The subagent reading is refreshed by the host's existing subscription; the page
 * adds no timer. The optional refresh verbs exist so a reader who pressed retry,
 * or whose removal succeeded, can ask the host to re-read -- and the queue is
 * always re-read after a removal, because the reading, not the receipt, is what
 * says what is still waiting.
 */

import type { ConcurrencyTranslator } from "./copy.js";
import type { TranscriptRun } from "../subagent/index.js";

/** The page id this definition answers to; the frozen catalogue already lists it. */
export const CONCURRENCY_PAGE_ID = "concurrency" as const;

/** Why a host could not read or change something, collapsed to what changes the sentence. */
export type ConcurrencyFailureKind = "transport" | "refused" | "engine" | "malformed";

/** One failure, as a host relays it. */
export interface ConcurrencyFailure {
  /** What kind of failure this is; decides whether a retry is offered. */
  readonly kind: ConcurrencyFailureKind;
  /** The host's sentence, already localised when the host has a locale. */
  readonly message: string;
  /** The engine's own untrusted text, shown for recognition and never parsed. */
  readonly engineText: string | null;
}

/** One queued turn, as the host prepared it for display. */
export interface QueuedTurnView {
  /**
   * The engine's queue item id, or `null` when the record named none.
   *
   * `queue.remove` sends this value back as `item_id`; a row without one cannot be
   * removed, so the section draws no remove control for it rather than sending a
   * value the engine would reject.
   */
  readonly itemId: string | null;
  /** The reader-facing text. Drawn verbatim; the host decides how to quote it. */
  readonly text: string;
  /** True when an interrupt parked the entry rather than merely queued it. */
  readonly paused: boolean;
}

/** The queue, as a reader may meet it. */
export type QueueReading =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly turns: readonly QueuedTurnView[] }
  | { readonly kind: "error"; readonly failure: ConcurrencyFailure };

/** The engine's two words for why an entry left the queue. */
export type QueueDisposition = "dequeued" | "cancelled";

/** What one removal did. */
export type QueueRemovalOutcome =
  /** The entry left; `disposition` is null when the engine's frame did not say why. */
  | { readonly kind: "removed"; readonly disposition: QueueDisposition | null }
  /** Nothing was removed: the entry had already left. */
  | { readonly kind: "already-gone" }
  | { readonly kind: "failed"; readonly failure: ConcurrencyFailure };

/** The four statuses the subagent contract has; anything else is not a status. */
export type SubagentStatus = "pending" | "running" | "completed" | "error";

/** One subagent run, as the host prepared it for display. */
export interface SubagentRunView {
  /** The engine's id for the run; what a transcript read is asked for. */
  readonly subagentId: string;
  /** The reader-facing label, never the raw id alone when the engine named one. */
  readonly label: string;
  readonly status: SubagentStatus;
  /**
   * How deep in the delegation forest the run sits; `0` for a root.
   *
   * The rows stay one flat list in the order the host read them (engine order, or
   * `view.subagentTree` order when the host nests them); depth only indents a row,
   * it never rebuilds a tree in the page.
   */
  readonly depth: number;
  /** Tokens the run used; `null` when the row carried no readable figure. */
  readonly totalTokens: number | null;
  /** Wall time the run took; `null` on the same rule as `totalTokens`. */
  readonly durationMs: number | null;
  /** The engine's error sentence for a failed run, passed through untouched. */
  readonly error: string | null;
}

/** The subagent runs of one conversation, as a reader may meet them. */
export type SubagentReading =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly runs: readonly SubagentRunView[] }
  | { readonly kind: "error"; readonly failure: ConcurrencyFailure };

/** One transcript read's answer. */
export type TranscriptReading =
  | {
      readonly ok: true;
      /** Every run the host can show, prepared by the host for the panel. */
      readonly runs: readonly TranscriptRun[];
      /** Which run the panel should open on; must name one of `runs` when any exist. */
      readonly selectedId: string;
    }
  | { readonly ok: false; readonly failure: ConcurrencyFailure };

/** Everything a host supplies to one mounted page instance. */
export interface ConcurrencyPageInjection {
  /** The queue of the conversation this instance draws. */
  readonly queue: QueueReading;
  /** The subagent runs of that same conversation. */
  readonly subagents: SubagentReading;
  /** The sentences this page draws, resolved by the host's locale. */
  readonly copy: ConcurrencyTranslator;
  /**
   * Remove one queued turn by its engine id.
   *
   * Absent when the host cannot send `queue.remove`; the page then draws no remove
   * control at all rather than a button nobody listens to.
   */
  readonly removeQueuedTurn?: (itemId: string) => Promise<QueueRemovalOutcome>;
  /** Ask the host to re-read the queue; the page calls it after every removal. */
  readonly refreshQueue?: () => void;
  /** Ask the host to re-read the subagent runs. */
  readonly refreshSubagents?: () => void;
  /**
   * Read one run's transcript.
   *
   * Absent when the host has no way to read it; the page then draws no transcript
   * entry and says so rather than offering a dead one.
   */
  readonly readTranscript?: (subagentId: string) => Promise<TranscriptReading>;
}
