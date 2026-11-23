/**
 * How an accepted send is read, in the one place both shells read it.
 *
 * Why this is a shared reading rather than a shell concern
 *   `input_accepted` is one frame with one vocabulary, and the distinction it
 *   carries is user-visible: `started` means the answer is coming, `queued`
 *   means the message is waiting behind a running turn. Both shells must read
 *   it the same way, or the same message would be described differently
 *   depending on which shell the reader is in. The frame is the wire's, so the
 *   reading of it belongs to the package that speaks the wire.
 *
 * Why an unknown disposition is its own value
 *   An engine that accepts a message without saying what it did with it has not
 *   said it started a turn. Folding that into `started` would make a page claim
 *   a state the engine never stated; `unknown` is the only claim the evidence
 *   supports, and it is reported as itself so no caller has to guess.
 *
 * Why the refusal arm keeps both strings
 *   `code` is what a caller branches on, `engineText` is the engine's own
 *   sentence -- the only text that can say why a send was refused -- and
 *   `detail` is this side's one-line account for a log. Dropping either one
 *   leaves a caller with less than the refusal arrived with.
 */

import type { CommandErrorCode, CommandReply } from "../command/types.js";

/**
 * How an accepted message was taken by the engine.
 *
 * - `started`  a turn began; the answer will arrive as frames.
 * - `queued`   the engine put the message behind a running turn.
 * - `unknown`  the engine accepted it without saying which, or said something
 *              this build does not know. Reported as its own value so no page
 *              claims a state the engine did not state.
 */
export type SendDisposition = "started" | "queued" | "unknown";

/**
 * How one send ended.
 *
 * The failure arm carries both the code (for branching) and the engine's own
 * sentence (for showing) because a page needs the second to explain itself and a
 * caller needs the first to decide whether retrying is a thing to offer.
 */
export type SendResult =
  | {
      readonly ok: true;
      /** What the engine said it did with the message. */
      readonly disposition: SendDisposition;
    }
  | {
      readonly ok: false;
      readonly code: CommandErrorCode;
      /** The engine's own words, or `null` when it said nothing. */
      readonly engineText: string | null;
      /** This side's one-line account, for a log rather than a page. */
      readonly detail: string | null;
    };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one `input` answer into the send result.
 *
 * The capability table classes `input` as a request/response wire even though its
 * acknowledgement is a one-way notice, so the command layer hands the body back
 * as an `answered` payload. The frame reader has already dropped the verdict
 * fields by then, which is why `accepted` is not re-checked here: a reply that
 * reached this side with `ok` is one the engine accepted, and the only field left
 * worth reading is what it says it did with the message.
 *
 * @param reply the command's answer, untrusted
 * @returns the acknowledgement, or the refusal
 */
export function mapInputAccepted(reply: CommandReply): SendResult {
  if (!reply.ok) {
    return {
      ok: false,
      code: reply.code,
      engineText: reply.engineText ?? null,
      detail: reply.detail ?? null,
    };
  }

  if (reply.completion !== "answered") {
    // A written-but-unacknowledged send is not a failed send: the frame may still
    // have reached the engine. Reporting it as accepted-with-unknown-disposition
    // is the one claim the evidence supports.
    return { ok: true, disposition: "unknown" };
  }

  return { ok: true, disposition: dispositionOf(reply.data) };
}

/**
 * Read the disposition out of an acknowledgement payload.
 *
 * Exported so a caller holding the payload -- the frame path, which sees the
 * acknowledgement as it arrives -- uses the same reading rather than a second one
 * that would drift.
 *
 * @param data the acknowledgement payload, untrusted
 * @returns the disposition it states, or `unknown`
 */
export function dispositionOf(data: unknown): SendDisposition {
  if (!isRecord(data)) return "unknown";

  const disposition = data["disposition"];

  return disposition === "started" || disposition === "queued" ? disposition : "unknown";
}
