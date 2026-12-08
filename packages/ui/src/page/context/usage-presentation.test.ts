/**
 * The usage reading's shared meaning and its one narrowing.
 *
 * Both shells consume these functions: the desktop window over its bridge, the
 * editor panel over the extension host's answer. What is graded here is that the
 * three arms cross unchanged, that nothing draws a number the engine did not
 * report, and that the total's formula stays the four billed buckets.
 *
 * The payloads are written the way the engine writes them rather than through
 * the narrowed shape: a fixture that already had `cost: 0.00115212` would make
 * the narrowing look like a pass-through.
 */

import { describe, expect, it } from "vitest";

import { USAGE_BUCKET_NAMES } from "./contract.js";
import {
  usagePresentationOf,
  usageTotalOf,
  type UsageCounterReading,
} from "./usage-presentation.js";
import { readUsageReply, readUsageSnapshot } from "./usage-reading.js";

/** One reading with the four billed buckets, the reasoning counter and a price. */
const COUNTERS: UsageCounterReading = {
  prompt: 10,
  cachedInput: 2,
  cacheWrite: 3,
  completion: 4,
  // Deliberately large: a total that added it would be impossible to miss.
  reasoning: 90,
  // Deliberately not a token count: money never shares the token total.
  cost: 0.00115212,
};

/**
 * One reading's counters in the shape the engine sends them.
 *
 * @param counters the narrowed counters
 * @returns the wire totals
 */
function wireTotals(counters: UsageCounterReading): Record<string, unknown> {
  return {
    prompt: counters.prompt,
    cachedInput: counters.cachedInput,
    cacheWrite: counters.cacheWrite,
    completion: counters.completion,
    reasoning: counters.reasoning,
    cost:
      counters.cost === null
        ? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 }
        : {
            input: counters.cost,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0,
            total: counters.cost,
          },
  };
}

/** The read state as a shell receives it. */
function readState(agentId = "agent-a", counters: UsageCounterReading = COUNTERS): unknown {
  return {
    status: "read",
    agentId,
    reading: { totals: wireTotals(counters), runs: [], buckets: [] },
    readAt: 1,
  };
}

describe("the usage total", () => {
  it("is the four billed buckets and excludes reasoning", () => {
    // The contract's list, not a second copy here: one array names the buckets the
    // total is the sum of and the composition bar is drawn from.
    expect(USAGE_BUCKET_NAMES).toEqual(["prompt", "cachedInput", "cacheWrite", "completion"]);
    expect(usageTotalOf(COUNTERS)).toBe(19);
  });
});

describe("the usage presentation", () => {
  it("hands the page the arm and nothing it cannot draw", () => {
    // The presentation used to carry a grain and the copy keys beside the arm.
    // No shell read either -- both read `.usage` -- so they were removed rather
    // than left to drift away from the catalogue.
    expect(Object.keys(usagePresentationOf(null))).toEqual(["usage"]);
  });

  it("hides the section when the transport holds nothing", () => {
    expect(usagePresentationOf(null).usage).toEqual({ status: "hidden" });
  });

  it("draws no reading, and no zero, before the engine has answered", () => {
    expect(usagePresentationOf({ status: "never-read", agentId: "agent-a" }).usage).toEqual({
      status: "empty",
    });
  });

  it("draws a failed read as its own sentence, never as zero usage", () => {
    const usage = usagePresentationOf({
      status: "failed",
      agentId: "agent-a",
      message: "the engine refused the read",
    }).usage;

    expect(usage).toEqual({ status: "error", detail: "the engine refused the read" });
    expect(usage.status).not.toBe("ready");
  });

  it("draws the total for a reading, with no per-run claim", () => {
    const usage = usagePresentationOf({
      status: "read",
      agentId: "agent-a",
      totals: COUNTERS,
    }).usage;

    expect(usage).toEqual({
      status: "ready",
      total: 19,
      includesPerRun: null,
      // The same four counters the total is the sum of cross with it, so the
      // page draws the composition of one reading rather than a second one.
      buckets: { prompt: 10, cachedInput: 2, cacheWrite: 3, completion: 4 },
      cost: 0.00115212,
    });
  });

  it("carries a reading the engine did not price without a cost figure", () => {
    const usage = usagePresentationOf({
      status: "read",
      agentId: "agent-a",
      totals: { ...COUNTERS, cost: null },
    }).usage;

    // The token figures are unaffected: a model with no price is not a failed
    // reading, and the page drops the cost row instead of drawing a zero.
    expect(usage.status).toBe("ready");
    expect(usage).toMatchObject({ total: 19, cost: null });
  });

  it("draws an all-zero reading as a real zero, not as no reading", () => {
    const zero = {
      prompt: 0,
      cachedInput: 0,
      cacheWrite: 0,
      completion: 0,
      reasoning: 0,
      cost: null,
    };

    // An agent that really used nothing is a measurement, so it keeps `ready`
    // and a total of zero; only the never-read arm may say "no reading".
    expect(usagePresentationOf({ status: "read", agentId: "agent-a", totals: zero }).usage).toEqual(
      {
        status: "ready",
        total: 0,
        includesPerRun: null,
        buckets: { prompt: 0, cachedInput: 0, cacheWrite: 0, completion: 0 },
        cost: null,
      },
    );
  });
});

describe("reading the state that crossed the bridge", () => {
  it("keeps all-zero counters as a reading", () => {
    const zero = {
      prompt: 0,
      cachedInput: 0,
      cacheWrite: 0,
      completion: 0,
      reasoning: 0,
      cost: null,
    };

    // The zero-cost reading keeps its zero counters and gains no price: a turn
    // the engine priced at nothing is drawn without a cost row, not as `$ 0.00`.
    expect(readUsageSnapshot(readState("agent-a", zero))).toEqual({
      status: "read",
      agentId: "agent-a",
      totals: zero,
    });
  });

  it("reads the engine's cost split as one figure", () => {
    const snapshot = readUsageSnapshot(readState());

    expect(snapshot?.status).toBe("read");
    expect(snapshot?.status === "read" ? snapshot.totals.cost : null).toBe(0.00115212);
  });

  it("keeps a reading whose cost split is malformed", () => {
    // A mangled cost object must not cost the reader their token figures.
    const state = readState();

    if (typeof state === "object" && state !== null) {
      const reading = (state as Record<string, unknown>)["reading"] as Record<string, unknown>;
      const totals = reading["totals"] as Record<string, unknown>;

      totals["cost"] = "not a split";
    }

    expect(readUsageSnapshot(state)).toMatchObject({
      status: "read",
      totals: { prompt: 10, cost: null },
    });
  });

  it("refuses a reading missing a counter instead of zeroing it", () => {
    expect(
      readUsageSnapshot({
        status: "read",
        agentId: "agent-a",
        reading: {
          totals: { prompt: 1, cachedInput: 2, cacheWrite: 3, completion: 4 },
          runs: [],
          buckets: [],
        },
      }),
    ).toBeNull();
  });

  it("refuses an unknown status", () => {
    expect(readUsageSnapshot({ status: "loading", agentId: "agent-a" })).toBeNull();
  });
});

describe("reading a reply that wrapped a state", () => {
  it("reads an answered reply about the agent that was asked for", () => {
    expect(readUsageReply({ ok: true, state: readState() }, "agent-a")).toMatchObject({
      status: "read",
      agentId: "agent-a",
    });
  });

  it("refuses a refusal instead of inventing an empty reading", () => {
    expect(readUsageReply({ ok: false, code: "refused" }, "agent-a")).toBeNull();
  });

  it("drops an answer about another agent", () => {
    expect(readUsageReply({ ok: true, state: readState("agent-b") }, "agent-a")).toBeNull();
  });

  it("extracts extended turns, steps, cost breakdown, and hourly buckets when present", () => {
    const state = {
      status: "read",
      agentId: "agent-a",
      reading: {
        totals: {
          turns: 3,
          steps: 5,
          prompt: 100,
          cachedInput: 400,
          cacheWrite: 50,
          completion: 60,
          reasoning: 20,
          wallMs: 5200,
          apiMs: 3100,
          cost: {
            input: 0.0001,
            cacheRead: 0.00004,
            cacheWrite: 0.00005,
            output: 0.00024,
            total: 0.00043,
          },
        },
        runs: [],
        buckets: [
          {
            tsHour: "2026-12-08T14",
            turns: 3,
            steps: 5,
            prompt: 100,
            cachedInput: 400,
            cacheWrite: 50,
            completion: 60,
            reasoning: 20,
            wallMs: 5200,
            apiMs: 3100,
            cost: {
              input: 0.0001,
              cacheRead: 0.00004,
              cacheWrite: 0.00005,
              output: 0.00024,
              total: 0.00043,
            },
          },
        ],
      },
      readAt: 1,
    };

    const snapshot = readUsageSnapshot(state);
    expect(snapshot?.status).toBe("read");
    if (snapshot?.status === "read") {
      expect(snapshot.totals.turns).toBe(3);
      expect(snapshot.totals.steps).toBe(5);
      expect(snapshot.totals.costBreakdown?.cacheRead).toBe(0.00004);
      expect(snapshot.hourlyBuckets).toHaveLength(1);
    }

    const presented = usagePresentationOf(snapshot).usage;
    expect(presented.status).toBe("ready");
    if (presented.status === "ready") {
      expect(presented.turns).toBe(3);
      expect(presented.steps).toBe(5);
      expect(presented.reasoning).toBe(20);
      expect(presented.hourlyBuckets).toHaveLength(1);
    }
  });
});
