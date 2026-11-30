/**
 * The usage aggregate read.
 *
 * The cases below pin what the module exists for:
 *
 * - **the receipt decodes whole** - totals, runs and the hourly `buckets` the
 *   contract row did not declare until now, read from the shape the engine
 *   actually sent;
 * - **zero is a value** - an all-zero receipt and an empty `buckets` are
 *   successful reads, and an unreadable counter is `null` rather than `0`;
 * - **the two breakdowns stay apart** - `buckets` is per hour (`tsHour`) and
 *   `runs` is per run, including the single all-zero run a run filter answers;
 * - **the request is named, bounded and unscoped** - the capability name, the
 *   family's timeout ceiling, the agent in the body and no `runtime`, with a
 *   request that names nothing is never sent.
 *
 * The fixtures are the recorded receipt shapes: one unfiltered read with one
 * hourly bucket, and one run-filtered read with a zero run and no buckets.
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult } from "./types.js";
import { defaultTimeoutMs } from "./timeouts.js";
import {
  USAGE_AGGREGATE_MAX_BOUND_CHARS,
  USAGE_AGGREGATE_MAX_ID_CHARS,
  createUsageAggregateReader,
  decodeUsageAggregate,
} from "./usage-aggregate.js";
import type {
  UsageAggregateFailure,
  UsageAggregatePorts,
  UsageAggregateReader,
  UsageAggregateReadRequest,
  UsageAggregateSettled,
} from "./usage-aggregate.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The agent every read is about. */
const AGENT = "agent-a";

/** One cost split, in the shape the engine sends it. */
function zeroCost(): Record<string, unknown> {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
}

/** One roll-up, in the shape the engine sends it. */
function totalsOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { turns: 1, prompt: 0, wallMs: 1723, apiMs: 1411, cost: zeroCost(), ...overrides };
}

/** The unfiltered reply: one hourly bucket and no run. */
function receiptOf(): Record<string, unknown> {
  return {
    totals: totalsOf(),
    runs: [],
    buckets: [
      {
        tsHour: "2026-11-30T18",
        turns: 1,
        prompt: 0,
        wallMs: 1723,
        apiMs: 1411,
        cost: zeroCost(),
      },
    ],
  };
}

/** The run-filtered reply: one all-zero run and no bucket. */
function runReceiptOf(): Record<string, unknown> {
  return {
    totals: totalsOf(),
    runs: [{ runId: "run-1", totals: totalsOf(), outcomes: [] }],
    buckets: [],
  };
}

/** One successful result carrying `data`. */
function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One failed result carrying an engine client error. */
function refused(
  code: "TIMEOUT" | "REJECTED" | "NOT_CONNECTED",
  engineText?: string,
): CommandResult {
  return engineText === undefined
    ? { ok: false, error: { code, detail: `detail for ${code}` } }
    : { ok: false, error: { code, detail: `detail for ${code}`, engineText } };
}

/** A port that answers with `result` and records every request it was given. */
function recorder(result: CommandResult): UsageAggregatePorts & {
  readonly sent: CommandRequest[];
} {
  const sent: CommandRequest[] = [];

  return {
    sent,
    send(request) {
      sent.push(request);

      return Promise.resolve(result);
    },
  };
}

/** Narrow a settled answer to its failure, failing the case when it succeeded. */
function failureOf(settled: UsageAggregateSettled): UsageAggregateFailure {
  if (settled.ok) {
    throw new Error(`expected a failure, got a value: ${JSON.stringify(settled.value)}`);
  }

  return settled.failure;
}

/** The request every case sends unless it is testing the filters. */
const READ: UsageAggregateReadRequest = { agentId: AGENT };

/** A reader over `result`, plus the requests it made. */
function readerOver(result: CommandResult): {
  readonly reader: UsageAggregateReader;
  readonly sent: CommandRequest[];
} {
  const port = recorder(result);

  return { reader: createUsageAggregateReader(port), sent: port.sent };
}

/* ------------------------------------------------------------------------- */
/* Decoding a receipt                                                        */
/* ------------------------------------------------------------------------- */

describe("decoding an aggregate reply", () => {
  it("reads the totals, the hourly bucket and the empty run list", () => {
    const decoded = decodeUsageAggregate(receiptOf());

    if (!decoded.ok) {
      throw new Error(`expected a reading, got ${decoded.problem}`);
    }

    expect(decoded.value.totals).toEqual({
      turns: 1,
      prompt: 0,
      wallMs: 1723,
      apiMs: 1411,
      cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
      cachedInput: null,
      cacheWrite: null,
      completion: null,
      reasoning: null,
      steps: null,
    });
    expect(decoded.value.runs).toEqual([]);
    expect(decoded.value.buckets).toEqual([
      {
        tsHour: "2026-11-30T18",
        turns: 1,
        prompt: 0,
        wallMs: 1723,
        apiMs: 1411,
        cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
      },
    ]);
  });

  it("keeps a zero run and an empty bucket list from a run-filtered reply", () => {
    const decoded = decodeUsageAggregate(runReceiptOf());

    if (!decoded.ok) {
      throw new Error(`expected a reading, got ${decoded.problem}`);
    }

    expect(decoded.value.buckets).toEqual([]);
    expect(decoded.value.runs).toEqual([
      { runId: "run-1", totals: expect.objectContaining({ turns: 1, wallMs: 1723 }), outcomes: [] },
    ]);
  });

  it("decodes the same members when handed the whole frame", () => {
    // The channel strips the envelope; a caller holding the raw frame reaches the
    // same reading, so the two entry points cannot disagree about one answer.
    const frame = {
      type: "a response",
      request_id: "request-1",
      success: true,
      ...receiptOf(),
    };

    const decoded = decodeUsageAggregate(frame);

    expect(decoded.ok).toBe(true);
  });

  it("reports an uncounted cost bucket as unreadable rather than zero", () => {
    const { input: _input, ...incomplete } = zeroCost();
    const reply = { ...receiptOf(), totals: totalsOf({ cost: incomplete }) };

    expect(decodeUsageAggregate(reply)).toEqual({ ok: false, problem: "totals" });
  });

  it("refuses a negative counter instead of showing it", () => {
    expect(decodeUsageAggregate({ ...receiptOf(), totals: totalsOf({ turns: -1 }) })).toEqual({
      ok: false,
      problem: "totals",
    });
  });

  it("names the member a reply could not supply", () => {
    const { totals: _totals, ...withoutTotals } = receiptOf();
    const { buckets: _buckets, ...withoutBuckets } = receiptOf();

    expect(decodeUsageAggregate(withoutTotals)).toEqual({ ok: false, problem: "totals" });
    expect(decodeUsageAggregate(withoutBuckets)).toEqual({ ok: false, problem: "buckets" });
    expect(decodeUsageAggregate({ ...receiptOf(), runs: {} })).toEqual({
      ok: false,
      problem: "runs",
    });
    expect(decodeUsageAggregate([receiptOf()])).toEqual({ ok: false, problem: "payload" });
  });

  it("refuses a bucket without an hour key", () => {
    const reply = {
      ...receiptOf(),
      buckets: [{ turns: 1, prompt: 0, wallMs: 1, apiMs: 1, cost: zeroCost() }],
    };

    expect(decodeUsageAggregate(reply)).toEqual({ ok: false, problem: "buckets" });
  });

  it("reads the declared counters when the engine does send them", () => {
    const reply = receiptOf();
    reply["totals"] = totalsOf({ cachedInput: 7, completion: 0 });

    const decoded = decodeUsageAggregate(reply);

    if (!decoded.ok) {
      throw new Error(`expected a reading, got ${decoded.problem}`);
    }

    expect(decoded.value.totals.cachedInput).toBe(7);
    expect(decoded.value.totals.completion).toBe(0);
    expect(decoded.value.totals.steps).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* Reading through the port                                                  */
/* ------------------------------------------------------------------------- */

describe("the usage aggregate read", () => {
  it("answers with the decoded aggregate", async () => {
    const { reader } = readerOver(answered(receiptOf()));

    const settled = await reader.read(READ);

    if (!settled.ok) {
      throw new Error(`expected a reading, got ${settled.failure.code}`);
    }

    expect(settled.value.totals.turns).toBe(1);
    expect(settled.value.buckets).toHaveLength(1);
    expect(settled.value.buckets[0]?.tsHour).toBe("2026-11-30T18");
  });

  it("names the capability, carries the agent and the family's ceiling", async () => {
    const { reader, sent } = readerOver(answered(receiptOf()));

    await reader.read(READ);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.capability).toBe("usage.aggregate");
    expect(sent[0]?.body).toEqual({ agent_id: AGENT });
    expect(sent[0]?.timeoutMs).toBe(defaultTimeoutMs("usage.aggregate"));
    // Unscoped on the wire: the agent travels in the body, so a runtime here
    // would be a scope the engine does not read and a frame it may drop.
    expect(sent[0]?.runtime).toBeUndefined();
  });

  it("forwards every filter under the wire's own spelling", async () => {
    const { reader, sent } = readerOver(answered(receiptOf()));

    await reader.read({
      agentId: AGENT,
      from: "2026-11-30T00:00:00Z",
      runId: "run-1",
      sessionId: "session-1",
      to: "2026-11-30T23:59:59Z",
    });

    expect(sent[0]?.body).toEqual({
      agent_id: AGENT,
      from: "2026-11-30T00:00:00Z",
      run_id: "run-1",
      session_id: "session-1",
      to: "2026-11-30T23:59:59Z",
    });
  });

  it("omits a filter the caller did not give instead of sending it empty", async () => {
    const { reader, sent } = readerOver(answered(receiptOf()));

    await reader.read({ agentId: AGENT });

    expect(sent[0]?.body).toEqual({ agent_id: AGENT });
  });

  it("never sends a request that names no agent or an unforwardable filter", async () => {
    const { reader, sent } = readerOver(answered(receiptOf()));
    const tooLong = "a".repeat(USAGE_AGGREGATE_MAX_ID_CHARS + 1);
    const tooLongBound = "b".repeat(USAGE_AGGREGATE_MAX_BOUND_CHARS + 1);

    for (const request of [
      { agentId: "" },
      { agentId: "   " },
      { agentId: tooLong },
      { agentId: AGENT, from: "" },
      { agentId: AGENT, runId: "" },
      { agentId: AGENT, sessionId: "   " },
      { agentId: AGENT, to: tooLongBound },
    ]) {
      const failure = failureOf(await reader.read(request));

      expect(failure.code).toBe("invalid-request");
    }

    expect(sent).toEqual([]);
  });

  it("reports an unreadable reply as a failure, not as an empty aggregate", async () => {
    const { reader } = readerOver(answered({ totals: {}, runs: [], buckets: [] }));

    const failure = failureOf(await reader.read(READ));

    expect(failure.code).toBe("unreadable-answer");
    expect(failure.message).not.toContain("totals");
  });

  it("passes an engine failure through with its own code and words", async () => {
    const { reader } = readerOver(refused("TIMEOUT"));

    const failure = failureOf(await reader.read(READ));

    expect(failure.code).toBe("TIMEOUT");
    expect(failure.message).toBe("detail for TIMEOUT");
  });

  it("shows the engine's sentence when a payload refuses the read", async () => {
    const { reader } = readerOver(answered({ success: false, error: "no ledger for this agent" }));

    const failure = failureOf(await reader.read(READ));

    expect(failure.code).toBe("refused");
    expect(failure.message).toBe("no ledger for this agent");
  });

  it("keeps an all-zero receipt as a successful read", async () => {
    const { reader } = readerOver(
      answered({
        totals: {
          turns: 0,
          prompt: 0,
          wallMs: 0,
          apiMs: 0,
          cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
        },
        runs: [],
        buckets: [],
      }),
    );

    const settled = await reader.read(READ);

    if (!settled.ok) {
      throw new Error(`expected a reading, got ${settled.failure.code}`);
    }

    expect(settled.value.totals.turns).toBe(0);
    expect(settled.value.totals.cost.total).toBe(0);
    expect(settled.value.buckets).toEqual([]);
  });
});

/* ------------------------------------------------------------------------- */
/* The package surface                                                       */
/* ------------------------------------------------------------------------- */

describe("the package surface", () => {
  it("reaches the reader from the root a shell imports", async () => {
    // The shells mount the sibling per-family actions from `@haruyuki/core`, so
    // this read has to travel the same edge: through the package root, not only
    // through a deep path. Identity, not "is a function" - a re-declared wrapper
    // would pass the weaker check while being a different reader.
    const root = await import("../../index.js");

    expect(root.createUsageAggregateReader).toBe(createUsageAggregateReader);
    expect(root.decodeUsageAggregate).toBe(decodeUsageAggregate);
  });
});
