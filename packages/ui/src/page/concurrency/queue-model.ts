/**
 * How a raw queue entry becomes a row this page can draw.
 *
 * `entity.queue.items` holds the engine's records untouched, and the page may not
 * assume more than they actually say. This module is the one place that reads
 * them, so a host with a queue entity does not have to re-derive the rules:
 *
 * - **The removable id is `id`, and only `id`.** `queue.remove` sends its value as
 *   `item_id`, and the engine matches it against the queue entry's own `id`. The
 *   record's other identity, `client_message_id`, is what the departure list names;
 *   it is not accepted by the command, so a row that carries only that one is a row
 *   this page must not offer to remove. Making the field nullable is how the row
 *   says "the engine named no removable id" instead of sending a value that would
 *   come back as "already gone".
 * - **The text is the engine's own `content`, verbatim.** It may be long, may
 *   contain markup the notification source wrote, and may be absent; the page wraps
 *   it and never rewrites it, and a host that wants a summary hands over its own
 *   view instead of calling this helper.
 * - **Paused is strictly `true`.** The fold keeps the engine's `paused` flag
 *   untouched and only `true` means the interrupt parked the entry; a truthy string
 *   would be misread by a looser check.
 *
 * A read here never throws: a hostile record costs one field, not the page. That
 * mirrors the queue fold's own rule, because both sit on the same untrusted frame.
 */

import type { QueueEntity } from "@haruyuki/protocol";

import type { QueuedTurnView } from "./contract.js";

/**
 * The engine's removable id for one queue entry, or `null` when it named none.
 *
 * @param item one raw queue record
 * @returns the value `queue.remove` accepts as `item_id`, or `null`
 */
export function queueItemIdOf(item: Readonly<Record<string, unknown>>): string | null {
  const value = item["id"];

  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The text one queue entry carries, or the empty string when it carries none.
 *
 * @param item one raw queue record
 * @returns the engine's `content` verbatim
 */
function textOf(item: Readonly<Record<string, unknown>>): string {
  const value = item["content"];

  return typeof value === "string" ? value : "";
}

/**
 * Project one raw queue record into the row this page draws.
 *
 * @param item one raw queue record
 * @returns the row
 */
export function queuedTurnOf(item: Readonly<Record<string, unknown>>): QueuedTurnView {
  return Object.freeze({
    itemId: queueItemIdOf(item),
    text: textOf(item),
    paused: item["paused"] === true,
  });
}

/**
 * Project a queue entity's entries, in the engine's order.
 *
 * @param entity the conversation's queue entity
 * @returns one row per entry, with no sorting, grouping or dropping
 */
export function queuedTurnsOf(entity: Pick<QueueEntity, "items">): readonly QueuedTurnView[] {
  return Object.freeze(entity.items.map(queuedTurnOf));
}
