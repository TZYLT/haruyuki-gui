/**
 * The row table itself: two bounded halves keyed by request id, each holding the
 * entity a reader gets, and the one merge rule a refresh obeys.
 *
 * Waiting rows are kept in the order the requests first appeared, which is the
 * only order the table can state without trusting a timestamp: an arrival that
 * states no time is a fact, not 1970, and the order must not move when one
 * arrives. Finished rows are kept in the order they were resolved, which is also
 * their eviction order. A refresh keeps what identifies the request and takes the
 * newest reading of what describes it; a decision is final, because an id is
 * decided once.
 *
 * Boundary: this module owns the maps and the two bounds, so the arrival paths
 * can ask for `note` and `settle` but cannot write a row of their own. What each
 * arrival may conclude is `approvals-paths.ts`; how a payload is read is
 * `approvals-facts.ts`.
 */

import type { ApprovalEntity } from "@haruyuki/protocol";

import type { ApprovalFacts } from "./approvals-facts.js";
import type { ApprovalCounters, ApprovalStats, ApprovalVerdict } from "./approvals-types.js";
import { APPROVAL_RESOLVED_LIMIT, APPROVAL_TABLE_LIMIT } from "./approvals-types.js";

/** The two halves and the operations the arrival paths are allowed to ask for. */
export type ApprovalRows = {
  /** Waiting rows by request id, in first-appearance order. Read-only to a caller. */
  readonly waiting: ReadonlyMap<string, ApprovalEntity>;
  /** Finished rows by request id, in resolution order. Read-only to a caller. */
  readonly finished: ReadonlyMap<string, ApprovalEntity>;
  /**
   * File one arrival under its id, or update the row already there.
   *
   * An id that has already finished is left alone: a decision is final, and a
   * re-push of a resolved id is the engine being late rather than the request
   * coming back.
   *
   * @param requestId the key the arrival named
   * @param facts what this arrival knows about the request
   * @returns whether a new waiting row was created
   */
  note(requestId: string, facts: ApprovalFacts): boolean;
  /**
   * Move one waiting row to the finished half, keeping everything it says.
   *
   * @param requestId the row to resolve
   * @param verdict how it ended
   * @returns whether a waiting row was resolved by this call
   */
  settle(requestId: string, verdict: ApprovalVerdict): boolean;
  /** One row by its request id, whatever its state, or `null` when a stranger. */
  get(requestId: string): ApprovalEntity | null;
  /** Every waiting row, or one agent's, in first-appearance order. */
  pending(agentId?: string): readonly ApprovalEntity[];
  /** Every finished row, newest resolution last, or one agent's. */
  resolved(agentId?: string): readonly ApprovalEntity[];
  /** How many requests are waiting; one agent's, or all of them. */
  pendingCount(agentId?: string): number;
  /** Rows held, waiting and finished together. */
  readonly size: number;
  /** A copy of the counters; later changes do not alter it. */
  stats(): ApprovalStats;
  /** The counters the arrival paths add their own readings to. */
  readonly counters: ApprovalCounters;
};

/**
 * The entity one row publishes; frozen so a reader cannot edit published state.
 *
 * @param requestId the row's key
 * @param facts what the row says about the request
 * @param state how the request ended, or that it has not
 */
function entityOf(
  requestId: string,
  facts: ApprovalFacts,
  state: ApprovalEntity["state"],
): ApprovalEntity {
  return Object.freeze({
    requestId,
    agentId: facts.agentId,
    conversationId: facts.conversationId,
    toolName: facts.toolName,
    input: facts.input,
    toolCallId: facts.toolCallId,
    // `null` never reaches the entity: an arrival that did not mention the
    // options leaves the field as the empty list a reader already handles.
    suggestions: facts.suggestions ?? Object.freeze([]),
    blockedPath: facts.blockedPath,
    state,
    requestedAt: facts.requestedAt,
  });
}

/** A bound that a caller may pass: a positive integer, or the default. */
function readBound(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * Build the bounded row table.
 *
 * @param options bounds for the waiting rows and for the finished ones; a value
 *   that is not a positive integer is corrected to its own default rather than
 *   carried into every write
 */
export function createApprovalRows(
  options: { readonly limit?: number; readonly resolvedLimit?: number } = {},
): ApprovalRows {
  const pendingBound = readBound(options.limit, APPROVAL_TABLE_LIMIT);
  const resolvedBound = readBound(options.resolvedLimit, APPROVAL_RESOLVED_LIMIT);

  /**
   * Waiting rows by request id, in the order the requests first appeared.
   *
   * Two maps rather than one with a state field, because the two halves need
   * different eviction orders and a lookup almost always wants a waiter: `get`
   * checks this one first, and `pending()` is a plain iteration.
   */
  const waiting = new Map<string, ApprovalEntity>();

  /** Finished rows by request id, in the order they were resolved. */
  const finished = new Map<string, ApprovalEntity>();

  const counters: ApprovalCounters = {
    added: 0,
    refreshed: 0,
    decided: 0,
    expired: 0,
    deviceSnapshots: 0,
    replayPasses: 0,
    replayResolved: 0,
    missingId: 0,
    missingList: 0,
    unreadable: 0,
    evictedPending: 0,
    evictedResolved: 0,
  };

  /** Drop the oldest waiting row when a new one would exceed the bound. */
  function enforcePendingBound(): void {
    while (waiting.size > pendingBound) {
      const oldest = waiting.keys().next();

      if (oldest.done === true) {
        break;
      }

      waiting.delete(oldest.value);
      counters.evictedPending += 1;
    }
  }

  /**
   * Drop the oldest finished row when the history would exceed its bound.
   *
   * Separate from the waiting bound on purpose: a busy session would otherwise
   * push a request somebody still has to answer out of the table to remember one
   * that is already over.
   */
  function enforceResolvedBound(): void {
    while (finished.size > resolvedBound) {
      const oldest = finished.keys().next();

      if (oldest.done === true) {
        break;
      }

      finished.delete(oldest.value);
      counters.evictedResolved += 1;
    }
  }

  function note(requestId: string, facts: ApprovalFacts): boolean {
    if (finished.has(requestId)) {
      counters.refreshed += 1;

      return false;
    }

    const existing = waiting.get(requestId);

    if (existing === undefined) {
      waiting.set(requestId, entityOf(requestId, facts, "pending"));
      counters.added += 1;
      enforcePendingBound();

      return true;
    }

    // The first sighting keeps what identifies the request - who it belongs to
    // and when it appeared - because a later path describing the same request
    // does not move either fact, and a badge grouped per agent must not have the
    // request jump between agents. The descriptive fields take the newest
    // reading, because a snapshot or a replay can carry a fuller body than the
    // first frame.
    //
    // The three fields the approval bar reads follow that same rule, with one
    // addition: a fact this arrival did not mention keeps the reading already
    // held. `toolCallId` and `blockedPath` use "absent means unchanged", and so
    // do `suggestions` - but an empty list is not absent. A frame that carries
    // `permission_suggestions: []` says the engine offered nothing and replaces
    // the list, while a frame that never carries the key (a replayed bare id,
    // a device entry with no nested request) leaves the options alone. The wire
    // carries both facts, so this layer is not inventing the difference; it
    // would be losing it if it collapsed them.
    waiting.set(
      requestId,
      entityOf(
        requestId,
        {
          toolName: facts.toolName === "" ? existing.toolName : facts.toolName,
          input: Object.keys(facts.input).length === 0 ? existing.input : facts.input,
          agentId: existing.agentId === "" ? facts.agentId : existing.agentId,
          conversationId:
            existing.conversationId === "" ? facts.conversationId : existing.conversationId,
          requestedAt: existing.requestedAt,
          toolCallId: facts.toolCallId ?? existing.toolCallId,
          suggestions: facts.suggestions ?? existing.suggestions,
          blockedPath: facts.blockedPath ?? existing.blockedPath,
        },
        "pending",
      ),
    );
    counters.refreshed += 1;

    return false;
  }

  function settle(requestId: string, verdict: ApprovalVerdict): boolean {
    const row = waiting.get(requestId);

    if (row === undefined) {
      return false;
    }

    waiting.delete(requestId);

    // Delete before set is not needed on an absent key, but the finished map has
    // to hold the newest resolution last: it is the eviction order, and a row
    // resolved twice must not keep an old position.
    finished.delete(requestId);
    finished.set(requestId, entityOf(requestId, row, verdict));
    enforceResolvedBound();

    if (verdict === "decided") {
      counters.decided += 1;
    } else {
      counters.expired += 1;
    }

    return true;
  }

  return {
    waiting,
    finished,
    note,
    settle,

    get(requestId: string): ApprovalEntity | null {
      return waiting.get(requestId) ?? finished.get(requestId) ?? null;
    },

    pending(agentId?: string): readonly ApprovalEntity[] {
      const out: ApprovalEntity[] = [];

      for (const row of waiting.values()) {
        if (agentId !== undefined && row.agentId !== agentId) {
          continue;
        }

        out.push(row);
      }

      return Object.freeze(out);
    },

    resolved(agentId?: string): readonly ApprovalEntity[] {
      const out: ApprovalEntity[] = [];

      for (const row of finished.values()) {
        if (agentId !== undefined && row.agentId !== agentId) {
          continue;
        }

        out.push(row);
      }

      return Object.freeze(out);
    },

    pendingCount(agentId?: string): number {
      if (agentId === undefined) {
        return waiting.size;
      }

      let total = 0;

      for (const row of waiting.values()) {
        if (row.agentId === agentId) {
          total += 1;
        }
      }

      return total;
    },

    get size(): number {
      return waiting.size + finished.size;
    },

    stats(): ApprovalStats {
      return {
        pending: waiting.size,
        decided: counters.decided,
        expired: counters.expired,
        added: counters.added,
        refreshed: counters.refreshed,
        deviceSnapshots: counters.deviceSnapshots,
        replayPasses: counters.replayPasses,
        replayResolved: counters.replayResolved,
        missingId: counters.missingId,
        missingList: counters.missingList,
        unreadable: counters.unreadable,
        evictedPending: counters.evictedPending,
        evictedResolved: counters.evictedResolved,
      };
    },

    counters,
  };
}
