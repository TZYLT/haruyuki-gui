/**
 * The three ways one approval arrives, and what each may conclude.
 *
 * A single approval reaches this layer more than once, and every arrival is a
 * real frame from the engine rather than a duplicate the transport let through:
 *
 * 1. **The decision request itself** - an `approval.requested` change, carrying
 *    its own `requestId` and the request body. Live, ordered, and gone from the
 *    stream once a person answers.
 * 2. **The device snapshot** - `state.device` carries `pending_control_requests`,
 *    the engine's own list of what is waiting. It is a whole snapshot, not a
 *    delta, so it can only ever say what is waiting now.
 * 3. **A replay after a resync** - reconnecting asks the engine to replay the
 *    approvals that are still waiting, and those arrive as `approval.requested`
 *    changes again, with the same request ids and fresh sequence numbers. The
 *    reconnect layer's own answer - the ids it found still waiting - arrives
 *    through `applyReplay`, which is the authoritative form of that pass; a
 *    resync reply that names the list is applied too when the engine sends one.
 *
 * Keying on the request id is what makes the badge honest: appended per arrival,
 * one waiting request counts two or three times, which is the exact defect this
 * module exists to prevent. The id is therefore the only key, and every path
 * writes into the same row.
 *
 * Boundary: this module decides what an arrival means and asks the row table
 * (`approvals-rows.ts`) to file or settle it. It reads payloads through
 * `approvals-facts.ts` and never writes a row directly.
 */

import { asRecord, readString } from "../merge/envelope.js";
import type { MergerChange } from "../merge/types.js";
import { factsOf, identityOf, readTime, requestIdOf } from "./approvals-facts.js";
import type { ApprovalRows } from "./approvals-rows.js";
import type { ApprovalEffect } from "./approvals-types.js";

/** The two arrival entry points a session store calls. */
export type ApprovalArrivals = {
  /**
   * Take one merged change. Synchronous, never throws, and routes it to the path
   * its kind belongs to.
   */
  ingest(change: MergerChange): ApprovalEffect;
  /**
   * Apply a replay pass: the ids a resync reported as still waiting.
   *
   * The list is complete for the scope it names, so a waiting row it omits
   * stopped waiting; an empty list is a real answer ("nothing is waiting").
   *
   * @param requestIds the ids the pass reported, as ids or as whole bodies
   * @param agentId the agent the pass speaks for; `null` or omitted means every row
   */
  applyReplay(requestIds: readonly unknown[], agentId?: string | null): ApprovalEffect;
};

/**
 * Build the arrival reader over one row table.
 *
 * @param rows the table arrivals are filed into; its counters are shared, so a
 *   skipped arrival is counted in the same reading as the rows it did not become
 */
export function createApprovalArrivals(rows: ApprovalRows): ApprovalArrivals {
  const counts = rows.counters;

  /**
   * Per agent, the ids the latest device snapshot listed.
   *
   * Kept apart from the rows because absence is only evidence for the path that
   * publishes a whole set: a live decision request that stops arriving has said
   * nothing about itself, while an id the device listed a moment ago and lists no
   * longer has plainly stopped waiting. A snapshot speaks for one connection, so
   * it may only expire the ids that same connection listed.
   */
  const listedByDevice = new Map<string, ReadonlySet<string>>();

  /**
   * The pending list out of a device payload.
   *
   * The engine nests the state under its own key in the recorded frames; a
   * caller that already unwrapped it passes the state itself and reads the same.
   *
   * @param value the change's value
   * @returns the entries, or `null` when the payload does not name a list
   */
  function pendingOf(value: unknown): readonly Record<string, unknown>[] | null {
    const record = asRecord(value);

    if (record === null) {
      return null;
    }

    const state = asRecord(record["device_status"]) ?? record;
    const list = state["pending_control_requests"];

    if (!Array.isArray(list)) {
      return null;
    }

    const entries: Record<string, unknown>[] = [];

    for (const entry of list) {
      const record = asRecord(entry);

      if (record === null) {
        counts.unreadable += 1;
        continue;
      }

      entries.push(record);
    }

    return entries;
  }

  /**
   * The decision request path: one `approval.requested` change.
   *
   * @param change the change to file
   * @returns what it did
   */
  function onControlRequest(change: MergerChange): ApprovalEffect {
    const requestId = readString((change as { readonly requestId?: unknown }).requestId);

    if (requestId === null) {
      // No key means no deduplication: filing it would make every arrival a new
      // approval, which is worse than not showing it.
      counts.missingId += 1;

      return { path: "control-request", effect: "ignored", requestIds: [] };
    }

    const body = asRecord((change as { readonly body?: unknown }).body) ?? {};
    const added = rows.note(requestId, {
      ...factsOf(body),
      ...identityOf(body, change),
      requestedAt: readTime((change as { readonly at?: unknown }).at),
    });

    return {
      path: "control-request",
      effect: added ? "added" : "refreshed",
      requestIds: [requestId],
    };
  }

  /**
   * The device snapshot path: the ids it lists are waiting.
   *
   * An entry it lists is filed. An entry it no longer lists is *not* resolved on
   * that alone, and the reason is a real defect this shell shipped: the engine
   * sends the same empty list for two different statements.
   *
   *   - "nothing is waiting", which is a fact about the requests;
   *   - "do not believe this list yet", which is what it sends while a resumed
   *     conversation is still restoring its interrupted state
   *     (`interruptedCacheActive ? [] : getPendingControlRequests(…)`), and what
   *     it sends with no scope at all.
   *
   * The old rule read every absence as the first, so a request that arrived on the
   * live frame while the engine was restoring got filed and then immediately
   * expired by the next device frame. The page kept drawing the bar from the
   * subscription it already had, the reader pressed it, and the main process had
   * nothing left to resolve: an answer that reached the engine and left the card
   * untouched, which is exactly what a real run reported.
   *
   * A request that genuinely stopped waiting still leaves: the authoritative
   * statement is the replay pass the reconnect layer performs, and resolution by
   * this side's own answer is recorded by the caller that sent it.
   *
   * @param change the `state.device` change
   * @returns what it did
   */
  function onDeviceSnapshot(change: MergerChange): ApprovalEffect {
    const list = pendingOf((change as { readonly value?: unknown }).value);

    if (list === null) {
      // The payload names no pending list at all: that is not a statement that
      // nothing is waiting, so no row is resolved on the strength of it.
      counts.missingList += 1;

      return { path: "device-snapshot", effect: "ignored", requestIds: [] };
    }

    counts.deviceSnapshots += 1;

    const touched: string[] = [];
    const listed = new Set<string>();
    const { agentId } = identityOf({}, change);
    // `null` when the change carries no readable time; an entry that names its
    // own `requested_at` does not need the arrival stamp at all.
    const stamp = readTime((change as { readonly at?: unknown }).at);

    for (const entry of list) {
      const requestId = requestIdOf(entry);

      if (requestId === null) {
        counts.missingId += 1;
        continue;
      }

      listed.add(requestId);
      rows.note(requestId, {
        ...factsOf(entry),
        ...identityOf(entry, change),
        requestedAt: readTime(entry["requested_at"]) ?? stamp,
      });
      touched.push(requestId);
    }

    // Nothing is resolved on the strength of a list an entry left. An absence here
    // is ambiguous -- see the note above -- so the row stays until this side
    // answers it or an authoritative replay says it stopped waiting.
    listedByDevice.set(agentId, listed);

    return {
      path: "device-snapshot",
      effect: touched.length === 0 ? "noted" : "refreshed",
      requestIds: touched,
    };
  }

  /**
   * A replay pass with the ids it reported.
   *
   * The list is the engine's answer to "which approvals are still waiting", so an
   * id on it is a waiting approval even when the live frame for it was missed -
   * a replay can be older than this subscription. Those are filed with what the
   * entry names and nothing else invented; a bare id is filed as an unnamed
   * request, which is the honest reading of an id and nothing else.
   *
   * @param requestIds the ids the engine replayed, as ids or as whole bodies
   * @param scope the agent the pass speaks for; `null` means every row
   * @param change the change the pass arrived on, for an arrival stamp
   * @returns what it did
   */
  function replayInto(
    requestIds: readonly unknown[],
    scope?: string | null,
    change?: MergerChange,
  ): ApprovalEffect {
    counts.replayPasses += 1;

    // `null` when the pass carries no readable time; a replayed body that names
    // its own `requested_at` is read below and this is only the fallback.
    const stamp = readTime((change as { readonly at?: unknown } | undefined)?.at);
    const replayed = new Set<string>();
    const touched: string[] = [];
    let resolved = 0;
    let added = 0;

    for (const value of requestIds) {
      // A replayed entry may be the id itself or the whole body, as the wire
      // frame spells it; reading both keeps one caller's shape from deciding
      // whether the pass can be applied.
      const record = asRecord(value);
      const requestId = typeof value === "string" ? readString(value) : requestIdOf(record ?? {});

      if (requestId === null) {
        counts.missingId += 1;
        continue;
      }

      replayed.add(requestId);

      if (rows.waiting.has(requestId) || rows.finished.has(requestId)) {
        // A finished id is left finished: the pass is a snapshot of what waits,
        // and an id that has already been decided does not start waiting again.
        if (rows.waiting.has(requestId)) {
          touched.push(requestId);
        }

        continue;
      }

      rows.note(requestId, {
        ...(record === null
          ? {
              toolName: "",
              input: Object.freeze({}),
              toolCallId: null,
              suggestions: null,
              blockedPath: null,
            }
          : factsOf(record)),
        ...(record === null || change === undefined
          ? { agentId: scope ?? "", conversationId: "" }
          : identityOf(record, change)),
        requestedAt: record === null ? stamp : (readTime(record["requested_at"]) ?? stamp),
      });
      added += 1;
      touched.push(requestId);
    }

    for (const [requestId, row] of [...rows.waiting]) {
      if (replayed.has(requestId)) {
        continue;
      }

      if (scope !== undefined && scope !== null && row.agentId !== scope) {
        continue;
      }

      if (rows.settle(requestId, "expired")) {
        counts.replayResolved += 1;
        resolved += 1;
        touched.push(requestId);
      }
    }

    if (resolved > 0) {
      return { path: "replay", effect: "resolved", requestIds: touched };
    }

    if (added > 0) {
      return { path: "replay", effect: "added", requestIds: touched };
    }

    return {
      path: "replay",
      effect: touched.length === 0 ? "noted" : "refreshed",
      requestIds: touched,
    };
  }

  return {
    ingest(change): ApprovalEffect {
      try {
        switch (change.kind) {
          case "approval.requested":
            return onControlRequest(change);

          case "state.device":
            return onDeviceSnapshot(change);

          case "passthrough": {
            // The replay's approvals arrive as `approval.requested` changes; the
            // resync reply itself only marks that a pass just ran. Its body
            // normally names no list, and when it does, that list is applied
            // here - a bonus input, never the authoritative one, which is the
            // reconnect layer's own answer handed to `applyReplay`.
            if ((change as { readonly type?: unknown }).type !== "sync_response") {
              return { path: null, effect: "ignored", requestIds: [] };
            }

            const raw = asRecord((change as { readonly raw?: unknown }).raw);
            const list = raw === null ? undefined : raw["pending_control_requests"];

            if (!Array.isArray(list)) {
              counts.missingList += 1;

              return { path: "replay", effect: "noted", requestIds: [] };
            }

            return replayInto(list, null, change);
          }

          default:
            return { path: null, effect: "ignored", requestIds: [] };
        }
      } catch {
        // A change can be a proxy, a throwing getter or a revoked object. The
        // caller is a socket callback: one unreadable arrival is a counter, and
        // the next frame still flows.
        counts.unreadable += 1;

        return { path: null, effect: "ignored", requestIds: [] };
      }
    },

    applyReplay(requestIds, agentId): ApprovalEffect {
      try {
        return replayInto(requestIds, agentId);
      } catch {
        counts.unreadable += 1;

        return { path: "replay", effect: "ignored", requestIds: [] };
      }
    },
  };
}
