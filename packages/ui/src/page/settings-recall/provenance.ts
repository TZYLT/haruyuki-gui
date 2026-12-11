/**
 * Reading provenance off a hidden row: where it came from, what its run did, and
 * which row an entry asked to open.
 *
 * ## Why the matching is a pure function
 *
 * An entry that asked for one run's transcript states what it knows: sometimes a
 * conversation id, sometimes only a run id and the run's instants. Which row that
 * names depends on the list the panel has read so far, and that decision has to
 * be testable without a socket, a clock or a rendered panel. So it is one
 * function of (target, rows, hasMore) and the hook only decides when to ask it
 * again after another page.
 *
 * ## Why "not yet" is not "not found"
 *
 * The newest page is not the whole list. Reporting a miss as soon as the first
 * page lacks the row would tell the reader a record was deleted while it sat on
 * page two; {@link HiddenTargetResolution}'s `pending` arm says the search is not
 * over, and the caller loads the next page before deciding.
 *
 * ## Why unknown words are drawn, not translated
 *
 * The status column shows the engine's own word for a known outcome and the raw
 * word for one this module has no sentence for. Guessing a translation for a
 * vocabulary member added after this build would relabel a run as something it
 * was not.
 */

import type { RecallCopyKey } from "./copy.js";
import type {
  HiddenConversationOrigin,
  HiddenConversationSummary,
  HiddenOriginFilter,
  HiddenRecordsTarget,
} from "./types.js";

/**
 * How far a record's start may sit from the requested run's start.
 *
 * A run's instants are written once, on the run record the hidden row carries, so
 * the two readings of one run normally agree to the millisecond. The window
 * covers a boundary read that places the record a moment away from the run, and
 * is narrow enough that a neighbouring night cannot fall inside it.
 */
export const HIDDEN_TARGET_TIME_WINDOW_MS = 60_000;

/** The origin a row carries; a host that omitted the field read as the engine's own "unknown". */
export function originOf(conversation: HiddenConversationSummary): HiddenConversationOrigin {
  return conversation.origin ?? "unknown";
}

/**
 * Whether one row belongs in a filtered list.
 *
 * `other` groups every honest origin that is not one of the two background runs,
 * so the word `unknown` is filterable rather than silently folded into the runs.
 *
 * @param conversation the row
 * @param filter the selected filter
 * @returns whether the row is drawn
 */
export function matchesOriginFilter(
  conversation: HiddenConversationSummary,
  filter: HiddenOriginFilter,
): boolean {
  const origin = originOf(conversation);

  if (filter === "all") return true;
  if (filter === "other") return origin !== "reflection" && origin !== "dream";

  return origin === filter;
}

/**
 * The rows one filter shows, in the list's own order.
 *
 * @param conversations every row read so far
 * @param filter the selected filter
 * @returns the rows to draw
 */
export function filteredConversations(
  conversations: readonly HiddenConversationSummary[],
  filter: HiddenOriginFilter,
): readonly HiddenConversationSummary[] {
  return conversations.filter((conversation) => matchesOriginFilter(conversation, filter));
}

/** The sentence for each run status this module has wording for. */
export const HIDDEN_RUN_STATUS_KEYS = {
  running: "page.hidden.status.running",
  succeeded: "page.hidden.status.succeeded",
  failed: "page.hidden.status.failed",
  timeout: "page.hidden.status.timeout",
  cancelled: "page.hidden.status.cancelled",
  budget_exhausted: "page.hidden.status.budgetExhausted",
  unfinished: "page.hidden.status.unfinished",
} as const satisfies Readonly<Record<string, RecallCopyKey>>;

/**
 * The copy key for one engine status word, or `null` when this build has none.
 *
 * @param status the engine's word
 * @returns the sentence's key, or `null`
 */
export function runStatusKey(status: string): RecallCopyKey | null {
  return Object.prototype.hasOwnProperty.call(HIDDEN_RUN_STATUS_KEYS, status)
    ? HIDDEN_RUN_STATUS_KEYS[status as keyof typeof HIDDEN_RUN_STATUS_KEYS]
    : null;
}

/** The copy key for each origin word. */
export const HIDDEN_ORIGIN_KEYS = {
  reflection: "page.hidden.origin.reflection",
  dream: "page.hidden.origin.dream",
  background: "page.hidden.origin.background",
  external: "page.hidden.origin.external",
  unknown: "page.hidden.origin.unknown",
} as const satisfies Readonly<Record<HiddenConversationOrigin, RecallCopyKey>>;

/** Which rule selected the row an entry asked for. */
export type HiddenTargetMatch = "conversation-id" | "run-id" | "origin-and-time";

/** Why the row an entry asked for was not found. */
export type HiddenTargetMiss = "no-record" | "no-run";

/** The answer to "which row did this entry ask for". */
export type HiddenTargetResolution =
  | {
      readonly kind: "selected";
      readonly conversationId: string;
      readonly matchedBy: HiddenTargetMatch;
    }
  /** Nothing on the pages read so far; another page may hold it. */
  | { readonly kind: "pending" }
  | { readonly kind: "missing"; readonly miss: HiddenTargetMiss };

/** An epoch-millisecond instant, or `null` when the value is not one. */
function instantOf(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Whether a row's origin word may answer a target that names `expected`. */
function originAgrees(
  conversation: HiddenConversationSummary,
  expected: HiddenConversationOrigin,
): boolean {
  const origin = originOf(conversation);

  // `unknown` is the engine's "this record predates the field", not a different
  // family: a row that says it cannot be excluded by an origin filter it never
  // had a chance to state.
  return origin === expected || origin === "unknown";
}

/**
 * The row whose start is nearest the requested run's start, inside the window.
 *
 * @param conversations the rows read so far
 * @param startedAt the requested run's start
 * @param expected the origin the entry expects
 * @returns the row, or `null` when none is close enough
 */
function nearestByTime(
  conversations: readonly HiddenConversationSummary[],
  startedAt: number,
  expected: HiddenConversationOrigin,
): HiddenConversationSummary | null {
  let nearest: { readonly row: HiddenConversationSummary; readonly distance: number } | null = null;

  for (const conversation of conversations) {
    if (originOf(conversation) !== expected) continue;

    const rowStart = instantOf(conversation.startedAt);

    if (rowStart === null) continue;

    const distance = Math.abs(rowStart - startedAt);

    if (distance > HIDDEN_TARGET_TIME_WINDOW_MS) continue;
    if (nearest === null || distance < nearest.distance) nearest = { row: conversation, distance };
  }

  return nearest?.row ?? null;
}

/**
 * Resolve the row an entry asked for.
 *
 * The order is the one the entry's knowledge supports: an exact conversation id
 * first, then the run id the row's own provenance states, then the run's origin
 * and start as a fallback. `hasMore` only decides whether "not on this page" is
 * the end of the search or a reason to read on.
 *
 * @param target what the entry asked for
 * @param conversations the rows read so far
 * @param hasMore whether the listing reported another page
 * @returns the match, the pending state, or the reason nothing matched
 */
export function resolveHiddenTarget(
  target: HiddenRecordsTarget,
  conversations: readonly HiddenConversationSummary[],
  hasMore: boolean,
): HiddenTargetResolution {
  const conversationId = target.conversationId ?? null;

  if (conversationId !== null && conversationId !== "") {
    const byId = conversations.find((conversation) => conversation.id === conversationId);

    return byId === undefined
      ? hasMore
        ? { kind: "pending" }
        : { kind: "missing", miss: "no-record" }
      : { kind: "selected", conversationId: byId.id, matchedBy: "conversation-id" };
  }

  const runId = target.runId ?? null;
  const expected = target.origin;

  if (runId !== null && runId !== "") {
    const byRun = conversations.find(
      (conversation) =>
        conversation.runId === runId &&
        (expected === undefined || originAgrees(conversation, expected)),
    );

    if (byRun !== undefined) {
      return { kind: "selected", conversationId: byRun.id, matchedBy: "run-id" };
    }
  }

  // The time fallback is only a fallback: without an origin word it would match
  // a conversation from another family that happened to start at the same moment,
  // which is a guess rather than a match.
  const startedAt = instantOf(target.startedAt);

  if (expected !== undefined && startedAt !== null) {
    const byTime = nearestByTime(conversations, startedAt, expected);

    if (byTime !== null) {
      return { kind: "selected", conversationId: byTime.id, matchedBy: "origin-and-time" };
    }
  }

  return hasMore ? { kind: "pending" } : { kind: "missing", miss: "no-run" };
}
