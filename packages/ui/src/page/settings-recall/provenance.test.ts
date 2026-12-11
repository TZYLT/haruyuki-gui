/**
 * The provenance helpers: what a row is, which filter shows it, and which row an
 * entry asked for.
 *
 * The matching cases are the ones a landing depends on: an exact conversation id,
 * a run id, the origin-and-time fallback, and the difference between "not on this
 * page yet" and "not recorded at all".
 */

import { describe, expect, it } from "vitest";

import {
  HIDDEN_ORIGIN_KEYS,
  HIDDEN_RUN_STATUS_KEYS,
  HIDDEN_TARGET_TIME_WINDOW_MS,
  filteredConversations,
  matchesOriginFilter,
  originOf,
  resolveHiddenTarget,
  runStatusKey,
} from "./provenance.js";
import { hiddenSummary } from "./test-fixtures.js";

describe("origin reading", () => {
  it("reads a host that omitted the field as the engine's own unknown", () => {
    expect(originOf(hiddenSummary())).toBe("unknown");
  });

  it("groups the two runs apart from every other honest origin", () => {
    expect(matchesOriginFilter(hiddenSummary({ origin: "reflection" }), "reflection")).toBe(true);
    expect(matchesOriginFilter(hiddenSummary({ origin: "dream" }), "other")).toBe(false);
    expect(matchesOriginFilter(hiddenSummary({ origin: "background" }), "other")).toBe(true);
    expect(matchesOriginFilter(hiddenSummary({ origin: "unknown" }), "other")).toBe(true);
    expect(matchesOriginFilter(hiddenSummary({ origin: "dream" }), "all")).toBe(true);
  });

  it("filters a list without reordering it", () => {
    const rows = [
      hiddenSummary({ id: "one", origin: "dream" }),
      hiddenSummary({ id: "two", origin: "reflection" }),
      hiddenSummary({ id: "three", origin: "reflection" }),
    ];

    expect(filteredConversations(rows, "reflection").map((row) => row.id)).toEqual([
      "two",
      "three",
    ]);
  });

  it("has a sentence for every origin word and every known status", () => {
    expect(HIDDEN_ORIGIN_KEYS.reflection).toBe("page.hidden.origin.reflection");
    expect(runStatusKey("succeeded")).toBe("page.hidden.status.succeeded");
    expect(runStatusKey("budget_exhausted")).toBe("page.hidden.status.budgetExhausted");
    // A word this build has no sentence for is drawn as the engine sent it.
    expect(runStatusKey("teleported")).toBeNull();
  });
});

describe("landing resolution", () => {
  it("opens the record the entry named", () => {
    expect(
      resolveHiddenTarget(
        { conversationId: "two" },
        [hiddenSummary({ id: "one" }), hiddenSummary({ id: "two" })],
        false,
      ),
    ).toEqual({ kind: "selected", conversationId: "two", matchedBy: "conversation-id" });
  });

  it("opens the record whose provenance states the run id", () => {
    expect(
      resolveHiddenTarget(
        { runId: "run-1", origin: "dream" },
        [
          hiddenSummary({ id: "one", runId: "other" }),
          hiddenSummary({ id: "two", runId: "run-1" }),
        ],
        false,
      ),
    ).toEqual({ kind: "selected", conversationId: "two", matchedBy: "run-id" });
  });

  it("falls back to the origin and the run's start when no row states a run id", () => {
    const target = { runId: "run-1", origin: "dream" as const, startedAt: 1_790_000_000_000 };

    expect(
      resolveHiddenTarget(
        target,
        [
          hiddenSummary({ id: "far", origin: "dream", startedAt: 1_790_000_000_000 + 3_600_000 }),
          hiddenSummary({ id: "near", origin: "dream", startedAt: 1_790_000_000_000 + 2_000 }),
          hiddenSummary({ id: "reflection", origin: "reflection", startedAt: 1_790_000_000_000 }),
        ],
        false,
      ),
    ).toEqual({ kind: "selected", conversationId: "near", matchedBy: "origin-and-time" });
  });

  it("does not fall back to time without the origin the entry expects", () => {
    expect(
      resolveHiddenTarget(
        { runId: "run-1", startedAt: 1_790_000_000_000 },
        [hiddenSummary({ id: "one", origin: "dream", startedAt: 1_790_000_000_000 })],
        false,
      ),
    ).toEqual({ kind: "missing", miss: "no-run" });
  });

  it("keeps looking while another page may hold the row", () => {
    expect(resolveHiddenTarget({ conversationId: "later" }, [hiddenSummary()], true)).toEqual({
      kind: "pending",
    });
    expect(
      resolveHiddenTarget(
        {
          runId: "run-1",
          origin: "dream",
          startedAt: 1_790_000_000_000 + HIDDEN_TARGET_TIME_WINDOW_MS * 5,
        },
        [hiddenSummary({ id: "one", origin: "dream", startedAt: 1_790_000_000_000 })],
        true,
      ),
    ).toEqual({ kind: "pending" });
  });

  it("reports which identifier found nothing once the pages end", () => {
    expect(resolveHiddenTarget({ conversationId: "gone" }, [hiddenSummary()], false)).toEqual({
      kind: "missing",
      miss: "no-record",
    });
    expect(
      resolveHiddenTarget(
        { runId: "run-1", origin: "dream", startedAt: 1_790_000_000_000 },
        [hiddenSummary({ id: "one", origin: "dream", startedAt: 1_790_000_000_000 + 3_600_000 })],
        false,
      ),
    ).toEqual({ kind: "missing", miss: "no-run" });
  });
});
