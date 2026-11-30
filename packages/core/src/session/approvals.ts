/**
 * The approval table: one row per request id, however many paths report that
 * request, and every row's state kept.
 *
 * This module is the table a session store holds and the only place the public
 * names live. It composes three pieces that used to fill this file:
 *
 * - `approvals-facts.ts` reads one arrival - the id, the three fields the bar
 *   shows, and the identity the row belongs to - and invents nothing.
 * - `approvals-rows.ts` holds the rows: two bounded halves, first-appearance
 *   order, the refresh merge rule, and resolution.
 * - `approvals-paths.ts` decides what a decision request, a device snapshot and a
 *   replay pass each mean, and files them into those rows.
 *
 * The import surface is the same one the callers already had: this module
 * re-exports every name and type the single-file version declared.
 *
 * ## The row records its state, the badge counts only what waits
 *
 * The contract's entity carries three states, so a row outlives its wait and
 * says how it ended:
 *
 * - **`pending`** - the request is waiting for a person. Only these count.
 * - **`decided`** - a person answered it. The answer is sent by this side, so
 *   the caller tells this table; no frame reports a decision.
 * - **`expired`** - the request stopped waiting without this side answering it:
 *   the device snapshot stopped listing it, or a replay pass no longer reported
 *   it. The engine never says why - it may have timed out, or been answered on
 *   another surface - so this is the only honest name for an absence.
 *
 * A decision is final. The same request id showing up again - the engine has not
 * caught up, or the pass is replayed twice - never turns a resolved row back into
 * a waiting one, because an id is decided once. Keeping the row rather than
 * deleting it is what makes the state readable at all; a table that filed only
 * waiters would implement two of the three states as constants.
 *
 * ## Two rules for the rest
 *
 * - **Nothing throws, and nothing is invented.** A change with no usable
 *   `request_id` has no key and is counted, then skipped - filing it under a
 *   made-up key would make every arrival a new approval. A payload shape this
 *   module cannot read is counted and skipped, and never resolves rows that are
 *   already there: "the engine did not say" is not "nothing is waiting".
 * - **The table is bounded on both halves, and waiting rows go last.** Resolved
 *   rows accumulate for the life of the process, so they have their own bound and
 *   their own eviction order; a waiting approval is never evicted to make room
 *   for a finished one. Every eviction is counted, so a lost resolution shows up
 *   in a diagnostic reading instead of staying invisible.
 */

import type { ApprovalEntity } from "@haruyuki/protocol";

import { readString } from "../merge/envelope.js";
import { createApprovalArrivals } from "./approvals-paths.js";
import { createApprovalRows } from "./approvals-rows.js";
import type { ApprovalEffect, ApprovalTable, ApprovalVerdict } from "./approvals-types.js";

export { APPROVAL_RESOLVED_LIMIT, APPROVAL_TABLE_LIMIT } from "./approvals-types.js";
export type {
  ApprovalEffect,
  ApprovalPath,
  ApprovalStats,
  ApprovalTable,
  ApprovalVerdict,
} from "./approvals-types.js";

/**
 * Build an approval table.
 *
 * @param options bounds for the waiting rows and for the finished ones; a value
 *   that is not a positive integer is corrected to its own default rather than
 *   carried into every write
 */
export function createApprovalTable(
  options: { readonly limit?: number; readonly resolvedLimit?: number } = {},
): ApprovalTable {
  const rows = createApprovalRows(options);
  const arrivals = createApprovalArrivals(rows);

  return {
    ingest(change): ApprovalEffect {
      return arrivals.ingest(change);
    },

    applyReplay(requestIds, agentId): ApprovalEffect {
      return arrivals.applyReplay(requestIds, agentId);
    },

    resolve(requestId, verdict = "decided"): boolean {
      try {
        return rows.settle(
          readString(requestId) ?? "",
          verdict === "expired" ? "expired" : "decided",
        );
      } catch {
        rows.counters.unreadable += 1;

        return false;
      }
    },

    get(requestId: string): ApprovalEntity | null {
      return rows.get(requestId);
    },

    pending(agentId?: string): readonly ApprovalEntity[] {
      return rows.pending(agentId);
    },

    resolved(agentId?: string): readonly ApprovalEntity[] {
      return rows.resolved(agentId);
    },

    pendingCount(agentId?: string): number {
      return rows.pendingCount(agentId);
    },

    get size(): number {
      return rows.size;
    },

    stats() {
      return rows.stats();
    },
  };
}
