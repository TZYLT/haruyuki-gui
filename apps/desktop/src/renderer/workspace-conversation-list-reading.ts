/**
 * The conversation list's reading half: the narrowers for every answer that
 * crosses the bridge.
 *
 * Why this is a module of its own
 *   The store decides *when* an answer counts -- generations, request tokens,
 *   revisions. What an answer *is* is a different job: each value here arrived as
 *   JSON from another process, so it is narrowed rather than trusted, and a
 *   narrow answer is a value (`null`, a refusal, a documented default) instead of
 *   an exception inside a promise callback.
 *
 * What is deliberately absent
 *   Nothing here remembers anything: no counter, no map, no subscription. The
 *   store owns all of that state and imports these functions, so the guards that
 *   decide whether a well-formed answer may be applied stay in one place, and the
 *   reading can be exercised without a store at all.
 */

import type { ConversationListRow } from "@haruyuki/protocol";

/** Said when a reply crossed the bridge but its shape could not be read. */
export const UNREADABLE_LIST = "The conversation list could not be read.";

/** Said when the legacy probe crossed the bridge and could not be read. */
export const UNREADABLE_LEGACY = "The legacy conversation could not be read.";

/** What one conversation's pushed badge reads as. */
export interface BadgeReading {
  /** Unread turns plus pending approvals, as the pushed row stated them. */
  readonly badge: number;
  /** Whether the badge exceeded its cap, so the page draws the capped form. */
  readonly badgeCapped: boolean;
  /** Whether the conversation is still writing. */
  readonly streaming: boolean;
}

/** @param value any value @returns whether it is a non-array object */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param error a thrown value @returns a sentence that can be drawn */
export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;

  const text = String(error);

  return text === "" ? UNREADABLE_LIST : text;
}

/** One answer of the listing channel, as far as this module reads it. */
export type PageAnswer =
  | { readonly ok: true; readonly rows: readonly unknown[]; readonly next: string | null }
  | { readonly ok: false; readonly reason: string };

/**
 * Narrow one listing answer.
 *
 * The main process's contract is the protocol's `ConversationListPage`; a value
 * that names neither arm is unreadable and reported as such. A refusal's own
 * sentence is carried through untouched, because it is the only text that can
 * say why the engine refused.
 *
 * @param value the transport's answer
 * @returns the answer, or `null` when its shape cannot be read
 */
export function readPageAnswer(value: unknown): PageAnswer | null {
  if (!isRecord(value)) return null;

  if (value["ok"] === false) {
    const reason = value["reason"];

    return {
      ok: false,
      reason: typeof reason === "string" && reason !== "" ? reason : UNREADABLE_LIST,
    };
  }

  if (value["ok"] !== true) return null;

  const rows = value["rows"];
  const next = value["next"];

  if (!Array.isArray(rows)) return null;
  if (next !== null && typeof next !== "string") return null;

  return { ok: true, rows, next: next === "" ? null : next };
}

/**
 * Narrow one listed row.
 *
 * A row without an id has no place in a list and is skipped; every other field
 * degrades to a documented default, so one truncated row costs one row rather
 * than the page. An empty title is a missing one, not an empty label.
 *
 * @param value the page's row
 * @param agentId the agent the page was asked for, used when the row omits it
 * @returns the row, or `null` when it cannot be listed
 */
export function readRow(value: unknown, agentId: string): ConversationListRow | null {
  if (!isRecord(value)) return null;

  const conversationId = value["conversationId"];

  if (typeof conversationId !== "string" || conversationId === "") return null;

  const rowAgent = value["agentId"];
  const title = value["title"];

  return {
    agentId: typeof rowAgent === "string" && rowAgent !== "" ? rowAgent : agentId,
    conversationId,
    title: typeof title === "string" && title !== "" ? title : null,
  };
}

/**
 * Narrow one pushed view's row into a badge reading.
 *
 * Only the three fields the rail draws are read; a row with no id belongs to no
 * listed conversation and is ignored. A count that is not a non-negative safe
 * integer reads as zero, and a flag is a yes only when it is exactly `true` --
 * the same strictness the core's own navigation builder applies.
 *
 * The row also states its agent, because every agent calls its primary
 * conversation `default`: a rail that filed a pushed reading by the conversation
 * id alone would draw one agent's badge on another agent's row. The owner is
 * optional here for a row written before the field existed; the caller keeps
 * the pair when it can and never drops a legacy row for naming none.
 *
 * @param value the pushed row
 * @returns the id, its owner and its reading, or `null` when the row names no
 *   conversation
 */
export function readBadge(value: unknown): {
  readonly agentId: string | null;
  readonly conversationId: string;
  readonly reading: BadgeReading;
} | null {
  if (!isRecord(value)) return null;

  const conversationId = value["conversationId"];

  if (typeof conversationId !== "string" || conversationId === "") return null;

  const owner = value["agentId"];
  const badge = value["badge"];
  const count = typeof badge === "number" && Number.isSafeInteger(badge) && badge >= 0 ? badge : 0;

  return {
    agentId: typeof owner === "string" && owner !== "" ? owner : null,
    conversationId,
    reading: {
      badge: count,
      badgeCapped: value["badgeCapped"] === true,
      streaming: value["streaming"] === true,
    },
  };
}

/**
 * Narrow one history answer into the legacy entry's decision.
 *
 * The history reply is `{ blocks, hasMore, cursor, error }`; only "is there a
 * readable message" and "why not" are drawn. A non-null `error` always comes
 * with an empty page, so it is the only thing read when it is present.
 *
 * @param value the transport's answer
 * @returns the decision, or `null` when the shape cannot be read
 */
export function readLegacyAnswer(
  value: unknown,
): { readonly readable: number; readonly error: string | null } | null {
  if (!isRecord(value)) return null;

  const error = value["error"];

  if (error !== null && typeof error !== "string") return null;

  const blocks = value["blocks"];

  if (!Array.isArray(blocks)) return null;

  if (error === null) return { readable: blocks.length, error: null };

  return { readable: 0, error: error === "" ? UNREADABLE_LEGACY : error };
}
