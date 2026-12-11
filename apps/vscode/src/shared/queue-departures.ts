/**
 * The queue-departure reading one control frame carries, and the reader both
 * sides of the child boundary use.
 *
 * ## Why this is shared rather than declared twice
 *
 * A departure is a transition, not a state: the engine says a queued row was
 * dequeued or cancelled, and the session snapshot's queue entity only ever holds
 * what is still waiting. The core store therefore reports the reading through a
 * sink, the child forwards it as one `session.view` control frame, and the panel
 * side forwards it to the page that is about to draw a removal outcome. The
 * selector name and the row shape are the agreement between those two processes,
 * so they live here instead of in either one: a name spelled in both places is a
 * name that can be spelled differently in one of them.
 *
 * ## Why the reading is not a queue entity
 *
 * The rows are gone by the time the frame is sent. What travels is one record
 * per departure, in the order the engine stated them, with the engine's own word
 * for why -- or `null` when the frame did not say. A `null` disposition is the
 * honest answer for a payload that named no reason, and the page draws its
 * neutral sentence for it rather than guessing.
 *
 * The reader never throws: the value crossed a process boundary as JSON, so a
 * hostile or truncated one costs the reading, not the socket callback.
 */

/** The selector the child stamps a departure reading under. */
export const QUEUE_DEPARTURES_SELECTOR = "view.queueDepartures" as const;

/** The engine's two words for why a queued row left. */
export type QueueDepartureDisposition = "dequeued" | "cancelled";

/** One row's departure. */
export interface QueueDepartureRow {
  /** The engine's id for the row that left. */
  readonly itemId: string;
  /** The engine's word, or `null` when the frame did not state one. */
  readonly disposition: QueueDepartureDisposition | null;
}

/** One departure reading: the conversation it belongs to, and its rows. */
export interface QueueDepartureReading {
  readonly conversationId: string;
  readonly departures: readonly QueueDepartureRow[];
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string when it is a usable id, else `null` */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" && value.length <= 512 ? value : null;
}

/**
 * Read one departure reading out of an untrusted value.
 *
 * @param value the frame's `value` member
 * @returns the reading, or `null` when it names no conversation or no rows
 */
export function readQueueDepartureReading(value: unknown): QueueDepartureReading | null {
  if (!isRecord(value)) return null;

  const conversationId = idOf(value["conversationId"]);
  const raw = value["departures"];

  if (conversationId === null || !Array.isArray(raw)) return null;

  const departures: QueueDepartureRow[] = [];

  for (const row of raw) {
    if (!isRecord(row)) continue;

    const itemId = idOf(row["itemId"]);

    // A row with no id cannot be matched against a queue entry, so it is dropped
    // rather than forwarded as an empty id the page would never resolve.
    if (itemId === null) continue;

    const disposition = row["disposition"];

    departures.push({
      itemId,
      disposition: disposition === "dequeued" || disposition === "cancelled" ? disposition : null,
    });
  }

  return { conversationId, departures };
}
