/**
 * The queue-removal receipt: what the engine answers when one parked item is
 * dropped.
 *
 * ## What the reply carries
 *
 * A removal answers `{ success, item_id }`: the verdict, and the id the engine
 * actually removed. The id is the receipt - a removal is not addressed by a
 * message, it addresses a queue row, and the engine echoes the row it dropped.
 * A reply without a usable id is therefore not a receipt even when the verdict
 * says the command was accepted: there is nothing to file the removal under.
 *
 * ## Two shapes, one decoder
 *
 * The channel's frame reader hands a successful reply back with the transport
 * fields removed, so a transport caller sees `{ item_id }`; a refusal never
 * reaches it as data at all (it settles as a `REJECTED` client error carrying the
 * engine's words and code). A caller that holds the whole frame - a host reading
 * the reply itself, or a port that forwards it unclassified - passes
 * `{ success, item_id }`. Both decode here: the verdict is read when present, and
 * `success: false` is a refusal rather than an id-less receipt.
 *
 * ## What it does not claim
 *
 * The module never fills the id in from the request, and it never turns a
 * refusal into a success: "removed" is only what the engine echoed. A caller that
 * loses the receipt has lost the fact, not a default. The engine's sentence for a
 * refusal travels on the command result (`EngineClientError.engineText`), not
 * here - this module classifies shapes, not prose.
 *
 * No wire id appears below. `queue.remove` is a capability name, which is
 * command-layer vocabulary; the frame it resolves to is the mapping package's
 * business.
 */

import type { CapabilityName, CapabilityOutput } from "@haruyuki/protocol";

/** The capability a shell's queue-removal action issues. */
export const QUEUE_REMOVE_CAPABILITY = "queue.remove" satisfies CapabilityName;

/**
 * Longest item id a receipt may echo.
 *
 * The id is opaque here; the bound exists so a hostile reply cannot put an
 * unbounded string on a receipt a page may render, not because the engine
 * publishes a length.
 */
export const QUEUE_REMOVE_MAX_ID_CHARS = 256;

/** The receipt of one removal: the queue row the engine says it dropped. */
export interface QueueRemoveReceipt {
  /** The queue item the engine echoed as removed. */
  readonly itemId: string;
}

/** Why a reply was not a removal receipt. */
export type QueueRemoveDecodeProblem =
  /** The reply was not an object, or could not be read at all. */
  | "payload"
  /** The engine answered `success: false`; there is no removal to report. */
  | "refused"
  /** The reply carried no usable `item_id`, so there is nothing to file. */
  | "item_id";

/** The outcome of reading one removal reply. */
export type QueueRemoveDecoded =
  | { readonly ok: true; readonly value: QueueRemoveReceipt }
  | { readonly ok: false; readonly problem: QueueRemoveDecodeProblem };

/** The contract's own output row, named here so a rename there breaks this file. */
type QueueRemoveReply = CapabilityOutput<"queue.remove">;

/**
 * The field the receipt's id lives in, pinned to the contract's key.
 *
 * Spelled through `keyof` rather than copied: if the generated row renames the
 * member, this line stops compiling instead of silently reading `undefined`.
 */
const ITEM_ID_FIELD: keyof QueueRemoveReply & string = "item_id";

/** The verdict field every recorded reply frame carries. */
const VERDICT_FIELD = "success";

/**
 * Read one queue-removal reply.
 *
 * A refusal is answered as `refused` rather than as a missing id, because the two
 * are different facts: the engine said no, versus the engine said yes in a shape
 * this build cannot read.
 *
 * @param data the reply payload as sent, or the whole reply frame
 * @returns the receipt, or the member that could not be read
 */
export function decodeQueueRemoveReply(data: unknown): QueueRemoveDecoded {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, problem: "payload" };
  }

  let record: Record<string, unknown>;

  try {
    record = data as Record<string, unknown>;

    if (record[VERDICT_FIELD] === false) {
      return { ok: false, problem: "refused" };
    }

    const itemId = record[ITEM_ID_FIELD];

    if (typeof itemId !== "string" || itemId === "" || itemId.length > QUEUE_REMOVE_MAX_ID_CHARS) {
      return { ok: false, problem: "item_id" };
    }

    return { ok: true, value: { itemId } };
  } catch {
    // A member behind a throwing accessor is unreadable data, not a crash here.
    return { ok: false, problem: "payload" };
  }
}
