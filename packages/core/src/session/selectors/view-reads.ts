/**
 * The strict readers the view selectors share: one value off a request, one
 * field off an entity, turned into a shape the selectors can act on.
 *
 * Every reader answers `null` (or a documented default) instead of throwing.
 * The inputs come off a socket or out of a row an engine wrote, so "not there"
 * and "not the right type" are ordinary states here, not failures: the caller
 * turns a `null` into whichever empty answer its own return type allows.
 *
 * The boundary is one value at a time. Nothing here reads a map, walks a tree,
 * counts approvals or assembles an answer - those belong to the modules that
 * know what the values mean. `attempt` is the one exception, and it is still
 * about a single read: a getter that throws costs one field, not the answer.
 */

import type { ConversationRowView, SubagentEntity } from "@haruyuki/protocol";

import { ENTITY_ID_CHAR_LIMIT } from "../entities.js";

/** The id length the entity layer accepts; the same rule applies to a request. */
const ID_CHAR_LIMIT = ENTITY_ID_CHAR_LIMIT;

/** A bounded read, so a getter that throws costs one field and not the answer. */
export function attempt<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/** An id, or `null` when the value cannot be one. */
export function readId(value: unknown): string | null {
  if (typeof value !== "string" || value === "" || value.length > ID_CHAR_LIMIT) {
    return null;
  }

  return value;
}

/** Text, or `null`; an empty string is no text rather than an empty one. */
export function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A count, or `null` when the value is not one a figure could be. */
export function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One of the three row states, or `null`. */
export function readRowState(value: unknown): ConversationRowView["state"] | null {
  return value === "ok" || value === "gone" || value === "unreadable" ? value : null;
}

/** One of the four subagent states, or `null`. */
export function readSubagentStatus(value: unknown): SubagentEntity["status"] | null {
  return value === "pending" || value === "running" || value === "completed" || value === "error"
    ? value
    : null;
}

/** The parameters as a record, or `null` when the caller sent something else. */
export function readParams(value: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  return value as Readonly<Record<string, unknown>>;
}

/** A list of ids, or `null` when the value is not one. */
export function readIdList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const ids: string[] = [];

  for (const entry of value) {
    const id = readId(entry);

    if (id === null) {
      return null;
    }

    ids.push(id);
  }

  return Object.freeze(ids);
}
