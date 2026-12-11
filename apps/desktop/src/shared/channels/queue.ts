/**
 * The queue-removal channel: one parked turn dropped from the engine's queue.
 *
 * ## Why one channel, and why it carries a claim
 *
 * A queue belongs to a conversation, and the engine's removal command addresses a
 * row of that queue. The renderer may not name the command, so the main process
 * sends it; what the renderer does state is which pane it is asking for, because a
 * removal performed for a pane the reader has left would drop a turn out from under
 * whoever is looking at it now. The claim is the same pane binding every other
 * scoped route presents, verified in the main process before anything is sent.
 *
 * ## Why the answer has three arms
 *
 * The engine's receipt is `{success, item_id}`. A successful removal echoes the row
 * it dropped; a refusal with no receipt means the row had already left (another tab
 * removed it, or its turn started). The third arm is a route this build does not
 * have: no command client, so nothing was asked and nothing was removed.
 */

/** The queue-removal channel. */
export const QUEUE_REMOVE_CHANNEL = "bridge:control.queue.remove";

/** Longest item id or claim token this channel accepts. */
const MAX_ID_CHARS = 512;

/**
 * What the page asks for.
 *
 * The claim is presented as one object rather than three loose fields so a
 * half-claim cannot be read as a claim: the token and the pair it was issued for
 * travel together or not at all.
 */
export interface QueueRemoveRequest {
  readonly itemId: string;
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * What the main process answers.
 *
 * `removed: false` is the engine's own "nothing to drop" -- the row had already
 * left. It is a settled answer rather than a failure, because the reader's intent
 * (the turn is not waiting any more) is satisfied; the page draws its neutral
 * "already gone" sentence.
 */
export type QueueRemoveReply =
  | { readonly ok: true; readonly removed: true; readonly itemId: string }
  | { readonly ok: true; readonly removed: false }
  | {
      readonly ok: false;
      readonly kind: "failure";
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly engineText: string | null;
      };
    }
  | { readonly ok: false; readonly kind: "no-route" };

/**
 * The selector label the main process pushes departures under.
 *
 * Declared in the shared layer because both processes must agree on it: the main
 * process stamps it on a `session.view` frame and the renderer's queue store
 * matches it. Nothing on the engine wire carries this name.
 */
export const QUEUE_DEPARTURES_SELECTOR = "view.queueDepartures";

/** The engine's two words for why a queued row left. */
export type QueueDepartureDisposition = "dequeued" | "cancelled";

/** One row's departure, as the push carries it. */
export interface QueueDeparturePush {
  readonly itemId: string;
  readonly disposition: QueueDepartureDisposition | null;
}

/** One departure push: the conversation and the rows that left it. */
export interface QueueDeparturesPush {
  readonly conversationId: string;
  readonly departures: readonly QueueDeparturePush[];
}

/**
 * Read one departure push out of an untrusted value.
 *
 * @param value the frame's `value` member
 * @returns the reading, or `null` when it names no conversation or no rows
 */
export function readQueueDeparturesPush(value: unknown): QueueDeparturesPush | null {
  if (!isRecord(value)) return null;

  const conversationId = idOf(value["conversationId"]);
  const rawDepartures = value["departures"];

  if (conversationId === null || !Array.isArray(rawDepartures)) return null;

  const departures: QueueDeparturePush[] = [];

  for (const raw of rawDepartures) {
    if (!isRecord(raw)) continue;

    const itemId = idOf(raw["itemId"]);
    if (itemId === null) continue;

    const disposition = raw["disposition"];

    departures.push({
      itemId,
      disposition: disposition === "dequeued" || disposition === "cancelled" ? disposition : null,
    });
  }

  return { conversationId, departures };
}

/**
 * Narrow one removal answer off the wire.
 *
 * The renderer re-reads what the main process sent because a payload that crossed
 * a process boundary is untrusted even when this build produced it. An answer in a
 * shape this function does not know is `null`: the caller reports it as a malformed
 * reply rather than turning it into "already gone".
 *
 * @param raw the untrusted answer
 * @returns the reply, or `null` when it is not one this channel sends
 */
export function readQueueRemoveReply(raw: unknown): QueueRemoveReply | null {
  if (!isRecord(raw)) return null;

  if (raw["ok"] === true) {
    if (raw["removed"] === false) return { ok: true, removed: false };

    const itemId = idOf(raw["itemId"]);

    return raw["removed"] === true && itemId !== null ? { ok: true, removed: true, itemId } : null;
  }

  if (raw["kind"] === "no-route") return { ok: false, kind: "no-route" };

  const failure = raw["failure"];

  if (!isRecord(failure)) return null;

  const code = failure["code"];
  const message = failure["message"];
  const engineText = failure["engineText"];

  if (typeof code !== "string" || code === "" || typeof message !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return {
    ok: false,
    kind: "failure",
    failure: { code, message, engineText: typeof engineText === "string" ? engineText : null },
  };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string when it is a usable id, else `null` */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" && value.length <= MAX_ID_CHARS ? value : null;
}

/**
 * Narrow one removal request off the wire.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the request, or `null` when it is not one this channel accepts
 */
export function readQueueRemoveRequest(raw: unknown): QueueRemoveRequest | null {
  if (!isRecord(raw)) return null;

  const itemId = idOf(raw["itemId"]);
  const token = idOf(raw["token"]);
  const agentId = idOf(raw["agentId"]);
  const conversationId = idOf(raw["conversationId"]);

  if (itemId === null || token === null || agentId === null || conversationId === null) return null;

  return { itemId, token, agentId, conversationId };
}
