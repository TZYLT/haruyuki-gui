/**
 * What one pending-prefix report supports, and what the three failure arms mean.
 *
 * These cases are about the claims, not the drawing:
 *
 * - **the transport's three arms stay three**: a refusal, an unsupported backend
 *   and a read nobody answered are different statements, and one arm never stands
 *   in for another;
 * - **"nothing waiting" needs a comparison**: a conversation with no frozen prefix
 *   is not clean, it is uncompared;
 * - **the memory half is not guessed**: a reachable `false` is unknown, an absent
 *   `memoryReachable` is off, and a waiting change the report does not attribute to
 *   one half is `unattributed` rather than counted on either side;
 * - **an uncommitted working tree is stated apart** and never turns "nothing
 *   pending" into "changes are waiting";
 * - **a payload off the boundary is read exactly** - a missing flag or a name list
 *   that is not a list is `null`, not a report with defaults.
 */

import { describe, expect, it } from "vitest";

import type { ContextPendingReport } from "../conversation-transport.js";

import { pendingStateOf, pendingSummaryOf, readPendingState } from "./pending.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * One report.
 *
 * @param overrides members to replace
 * @returns the report
 */
function report(overrides: Partial<ContextPendingReport> = {}): ContextPendingReport {
  return {
    hasSnapshot: true,
    hasPending: false,
    memoryReachable: true,
    dirty: false,
    tools: { changed: false, added: [], removed: [] },
    ...overrides,
  };
}

/* ------------------------------------------------------------------------- */
/* The three arms                                                            */
/* ------------------------------------------------------------------------- */

describe("pendingStateOf", () => {
  it("keeps a refusal and an unsupported backend apart", () => {
    expect(pendingStateOf({ kind: "refused", reason: "No.", unsupported: false })).toEqual({
      status: "refused",
      detail: "No.",
    });
    expect(pendingStateOf({ kind: "refused", reason: "Not here.", unsupported: true })).toEqual({
      status: "unsupported",
      detail: "Not here.",
    });
  });

  it("keeps a read nobody answered apart from an answer", () => {
    expect(pendingStateOf({ kind: "no-answer", reason: "The frame was dropped." })).toEqual({
      status: "unanswered",
      detail: "The frame was dropped.",
    });
  });

  it("carries a report through unchanged", () => {
    const subject = report();

    expect(pendingStateOf({ kind: "report", report: subject })).toEqual({
      status: "report",
      report: subject,
    });
  });
});

/* ------------------------------------------------------------------------- */
/* What a report supports                                                    */
/* ------------------------------------------------------------------------- */

describe("pendingSummaryOf", () => {
  it("reports no comparison rather than a clean conversation when nothing is frozen", () => {
    const summary = pendingSummaryOf(report({ hasSnapshot: false }));

    expect(summary.headline).toBe("no-snapshot");
  });

  it("reports a waiting change when the report says one is registered", () => {
    expect(pendingSummaryOf(report({ hasPending: true })).headline).toBe("waiting");
  });

  it("reports nothing waiting when the report compared and found no change", () => {
    expect(pendingSummaryOf(report()).headline).toBe("clear");
  });

  it("keeps the tool change and both name lists", () => {
    const summary = pendingSummaryOf(
      report({ tools: { changed: true, added: ["shell"], removed: ["fetch"] } }),
    );

    expect(summary.toolsChanged).toBe(true);
    expect(summary.added).toEqual(["shell"]);
    expect(summary.removed).toEqual(["fetch"]);
  });

  it("does not turn an uncommitted working tree into a registered change", () => {
    const summary = pendingSummaryOf(report({ dirty: true }));

    expect(summary.headline).toBe("clear");
    expect(summary.dirty).toBe(true);
  });

  it("reports an unreadable memory half as unknown", () => {
    expect(pendingSummaryOf(report({ memoryReachable: false })).memory).toBe("unknown");
  });

  it("reports an absent memory half as off, not as a match", () => {
    const absent = { ...report() };
    delete (absent as { memoryReachable?: boolean }).memoryReachable;

    expect(pendingSummaryOf(absent).memory).toBe("off");
  });

  it("attributes a waiting change to the memory half only when nothing else changed", () => {
    expect(pendingSummaryOf(report({ hasPending: true })).memory).toBe("pending");
    expect(
      pendingSummaryOf(
        report({ hasPending: true, tools: { changed: true, added: [], removed: [] } }),
      ).memory,
    ).toBe("unattributed");
  });

  it("reports the memory half clean when nothing is pending at all", () => {
    expect(pendingSummaryOf(report()).memory).toBe("clean");
  });
});

/* ------------------------------------------------------------------------- */
/* The boundary                                                              */
/* ------------------------------------------------------------------------- */

describe("readPendingState", () => {
  it("reads every arm", () => {
    expect(readPendingState({ status: "hidden" })?.status).toBe("hidden");
    expect(readPendingState({ status: "loading" })?.status).toBe("loading");
    expect(readPendingState({ status: "unanswered", detail: "none" })?.status).toBe("unanswered");
    expect(readPendingState({ status: "unsupported", detail: "none" })?.status).toBe("unsupported");
    expect(readPendingState({ status: "refused", detail: "none" })?.status).toBe("refused");
    expect(readPendingState({ status: "report", report: report() })?.status).toBe("report");
  });

  it("keeps a missing memory flag missing rather than defaulting it", () => {
    const state = readPendingState({
      status: "report",
      report: {
        hasSnapshot: true,
        hasPending: false,
        dirty: false,
        tools: { changed: false, added: [], removed: [] },
      },
    });

    expect(state?.status).toBe("report");
    if (state?.status !== "report") return;

    expect("memoryReachable" in state.report).toBe(false);
  });

  it("refuses a payload it cannot read instead of filling in defaults", () => {
    const cases: unknown[] = [
      null,
      "report",
      [],
      { status: "missing" },
      { status: "unanswered" },
      { status: "report" },
      { status: "report", report: { hasSnapshot: true } },
      {
        status: "report",
        report: { ...report(), tools: { changed: false, added: [1], removed: [] } },
      },
      {
        status: "report",
        report: { ...report(), memoryReachable: "yes" },
      },
    ];

    for (const value of cases) {
      expect(readPendingState(value)).toBeNull();
    }
  });
});
