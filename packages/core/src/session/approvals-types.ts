/**
 * The approval table's vocabulary: the two bounds, the shape one arrival
 * reports, the counters a diagnostic reads, and the interface a session store
 * holds.
 *
 * Nothing here has behavior and nothing here reads a payload. The readers live
 * in `approvals-facts.ts`, the rows in `approvals-rows.ts`, the arrival paths in
 * `approvals-paths.ts`, and `approvals.ts` composes them into the one table.
 * Splitting the vocabulary out keeps those modules from importing each other's
 * behavior just to name a type, and `approvals.ts` re-exports every public name
 * below, so the module's import surface is unchanged.
 */

import type { ApprovalEntity } from "@haruyuki/protocol";

import type { MergerChange } from "../merge/types.js";

/** How many waiting rows are kept when the caller names no bound. */
export const APPROVAL_TABLE_LIMIT = 512;

/** How many finished rows are kept when the caller names no bound. */
export const APPROVAL_RESOLVED_LIMIT = 512;

/** Which path an arrival came in on. */
export type ApprovalPath = "control-request" | "device-snapshot" | "replay";

/** How an approval stopped waiting. */
export type ApprovalVerdict = "decided" | "expired";

/** What one arrival did to the table. */
export type ApprovalEffect = {
  /** The path the arrival came in on; `null` when the change was not about approvals. */
  readonly path: ApprovalPath | null;
  /**
   * `added` first sighting, `refreshed` an existing waiting row updated,
   * `resolved` at least one row stopped waiting, `noted` an arrival that named
   * nothing to reconcile, `ignored` a change this module does not read.
   */
  readonly effect: "added" | "refreshed" | "resolved" | "noted" | "ignored";
  /** The request ids this arrival touched, in the order it named them. */
  readonly requestIds: readonly string[];
};

/**
 * Read-only counters for diagnostics. Nothing here is rendered.
 *
 * `missingId`, `missingList` and `unreadable` are kept apart on purpose: an
 * approval the engine forgot to key, a payload that names no pending list at
 * all, and a payload this module could not read are three different repairs, and
 * rolling them together would make the diagnostic say less than the reading
 * already knows.
 */
export type ApprovalStats = {
  /** Rows that are waiting right now; the badge reads this one. */
  readonly pending: number;
  /** Rows a person answered. */
  readonly decided: number;
  /** Rows that stopped waiting without this side answering them. */
  readonly expired: number;
  /** Rows created at their first sighting. */
  readonly added: number;
  /** Arrivals that updated a waiting row that already existed, on any path. */
  readonly refreshed: number;
  /** Device snapshots applied. */
  readonly deviceSnapshots: number;
  /** Replay passes with a list to reconcile. */
  readonly replayPasses: number;
  /** Rows a replay pass found no longer waiting. */
  readonly replayResolved: number;
  /** Arrivals with no usable `request_id`; counted, then skipped. */
  readonly missingId: number;
  /** Arrivals that named no pending list at all; counted, then skipped. */
  readonly missingList: number;
  /** Arrivals whose payload could not be read at all; counted, then skipped. */
  readonly unreadable: number;
  /** Waiting rows dropped to stay inside the bound. */
  readonly evictedPending: number;
  /** Finished rows dropped to stay inside their own bound. */
  readonly evictedResolved: number;
};

/**
 * The mutable counters one table shares between its two halves.
 *
 * Not part of the public contract: it is the seam the row table and the arrival
 * paths write through so that `stats()` is one reading of one table rather than
 * a sum assembled by the caller. `createApprovalRows` owns the instance; the
 * paths add their own readings to it, and only `stats()` copies it out.
 */
export type ApprovalCounters = {
  added: number;
  refreshed: number;
  decided: number;
  expired: number;
  deviceSnapshots: number;
  replayPasses: number;
  replayResolved: number;
  missingId: number;
  missingList: number;
  unreadable: number;
  evictedPending: number;
  evictedResolved: number;
};

/** The table a session store keeps for its approvals. */
export interface ApprovalTable {
  /**
   * Take one merged change. Synchronous, never throws, and routes it to the path
   * its kind belongs to.
   */
  ingest(change: MergerChange): ApprovalEffect;
  /**
   * Apply a replay pass: the ids a resync reported as still waiting.
   *
   * This is the authoritative form of a pass: the reconnect layer is where the
   * engine's answer is read, so it hands the list over here rather than making
   * this table wait for a frame that may never carry one. The list is complete
   * for the scope it names, so a waiting row it omits stopped waiting; an empty
   * list is therefore a real answer ("nothing is waiting"), which is why a replay
   * marker with no list is not treated as one.
   *
   * @param requestIds the ids the pass reported, as ids or as whole bodies
   * @param agentId the agent the pass speaks for; `null` or omitted means every row
   */
  applyReplay(requestIds: readonly unknown[], agentId?: string | null): ApprovalEffect;
  /**
   * Record that a person answered one request.
   *
   * The answer is sent by this side, so nothing in the incoming stream reports
   * it; the caller that sent it says so here. Idempotent per id: recording the
   * same answer twice changes nothing, and an unknown id is a no-op rather than
   * an invented row.
   *
   * @param requestId the request that was answered
   * @param verdict how it ended; `decided` by default
   * @returns whether a waiting row was resolved by this call
   */
  resolve(requestId: string, verdict?: ApprovalVerdict): boolean;
  /** One row by its request id, whatever its state, or `null` when a stranger. */
  get(requestId: string): ApprovalEntity | null;
  /** Every waiting row, or one agent's, in the order the requests first appeared. */
  pending(agentId?: string): readonly ApprovalEntity[];
  /** Every finished row, newest resolution last, or one agent's. */
  resolved(agentId?: string): readonly ApprovalEntity[];
  /** How many requests are waiting; one agent's, or all of them. */
  pendingCount(agentId?: string): number;
  /** Rows held, waiting and finished together. */
  readonly size: number;
  /** A copy of the counters; later changes do not alter it. */
  stats(): ApprovalStats;
}
