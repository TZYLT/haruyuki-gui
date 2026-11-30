/**
 * The session's usage aggregate: three states, one held answer per agent.
 *
 * The cases below pin what this layer exists for:
 *
 * - **never read is not zero** - an agent nobody has asked about answers
 *   `never-read`, and that answer keeps its identity, so a subscription that
 *   compares values does not re-render on every read of the getter;
 * - **a read is held, whole** - totals, the hourly buckets and the run list arrive
 *   from one `usage.aggregate` request, and an all-zero answer is a `read`, not a
 *   failure;
 * - **a failure is not zeroed** - a timeout answers `failed` with the engine's own
 *   sentence, and the state has no reading to draw;
 * - **the newest refresh wins** - two overlapping reads for one agent apply the
 *   later answer, never the slower earlier one;
 * - **nothing throws** - a port that rejects and a listener that throws each cost
 *   their own call, not the session;
 * - **the store hands it out** - a session store built with a command port and a
 *   sink receives one contact; without the port it receives none.
 *
 * The fixtures are receipt shapes only: ten counters, an hour key, no session
 * content.
 */

import { describe, expect, it } from "vitest";

import { defaultTimeoutMs } from "../engine/client/timeouts.js";
import type { CommandRequest, CommandResult } from "../engine/client/types.js";
import type { UsageAggregatePorts } from "../engine/client/usage-aggregate.js";
import { createSessionStore } from "./store.js";
import { createUsageAggregateStore } from "./usage-aggregate.js";
import type { UsageAggregateContact, UsageAggregateState } from "./usage-aggregate.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The agent every read is about unless a case names another. */
const AGENT = "agent-a";

/** One cost split, in the shape the engine sends it. */
function zeroCost(): Record<string, unknown> {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
}

/** One roll-up: the ten counters a reply always carries, zero ones included. */
function totalsOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    turns: 1,
    prompt: 0,
    cachedInput: 0,
    cacheWrite: 0,
    completion: 0,
    reasoning: 0,
    steps: 1,
    wallMs: 1723,
    apiMs: 1411,
    cost: zeroCost(),
    ...overrides,
  };
}

/** One reply with a single hourly bucket. */
function receiptOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    totals: totalsOf(overrides),
    runs: [],
    buckets: [{ tsHour: "2026-11-30T18", ...totalsOf(overrides) }],
  };
}

/** One successful result carrying `data`. */
function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One failed result carrying an engine client error. */
function failedWith(
  code: "TIMEOUT" | "REJECTED" | "NOT_CONNECTED",
  engineText?: string,
): CommandResult {
  return engineText === undefined
    ? { ok: false, error: { code, detail: `detail for ${code}` } }
    : { ok: false, error: { code, detail: `detail for ${code}`, engineText } };
}

/** A port answering one result, recording every request. */
function recorder(result: CommandResult): {
  readonly ports: UsageAggregatePorts;
  readonly sent: CommandRequest[];
} {
  const sent: CommandRequest[] = [];

  return {
    sent,
    ports: {
      send(request) {
        sent.push(request);

        return Promise.resolve(result);
      },
    },
  };
}

/** A port whose answers are settled by the test, in the order the test chooses. */
function manualPort(): {
  readonly ports: UsageAggregatePorts;
  readonly sent: CommandRequest[];
  readonly settle: (index: number, result: CommandResult) => void;
} {
  const sent: CommandRequest[] = [];
  const resolvers: ((result: CommandResult) => void)[] = [];

  return {
    sent,
    settle(index, result) {
      resolvers[index]?.(result);
    },
    ports: {
      send(request) {
        sent.push(request);

        return new Promise<CommandResult>((resolve) => {
          resolvers.push(resolve);
        });
      },
    },
  };
}

/** A contact over `ports`, with a clock the case controls. */
function contactOver(ports: UsageAggregatePorts, at = 42): UsageAggregateContact {
  return createUsageAggregateStore({ ports, now: () => at });
}

/** The failing arm of a state, failing the case when it is not a failure. */
function failureOfState(state: UsageAggregateState): {
  readonly code: string;
  readonly message: string;
} {
  if (state.status !== "failed") {
    throw new Error(`expected a failed state, got ${state.status}`);
  }

  return state.failure;
}

/* ------------------------------------------------------------------------- */
/* The three states                                                          */
/* ------------------------------------------------------------------------- */

describe("the held state", () => {
  it("answers never-read for an agent nobody has asked about", () => {
    const { ports } = recorder(answered(receiptOf()));
    const contact = contactOver(ports);

    const state = contact.stateOf(AGENT);

    expect(state).toEqual({ status: "never-read", agentId: AGENT });
    // Identity is the contract a subscription compares against: a new object per
    // call would make the getter re-render at every read.
    expect(contact.stateOf(AGENT)).toBe(state);
  });

  it("holds a read answer whole, and freezes it", async () => {
    const { ports } = recorder(answered(receiptOf()));
    const contact = contactOver(ports);

    const state = await contact.refresh(AGENT);

    expect(state.status).toBe("read");

    if (state.status !== "read") {
      throw new Error("expected a read state");
    }

    expect(state.readAt).toBe(42);
    expect(state.reading.totals.turns).toBe(1);
    expect(state.reading.buckets).toEqual([{ tsHour: "2026-11-30T18", ...totalsOf() }]);
    expect(Object.isFrozen(state)).toBe(true);
    expect(contact.stateOf(AGENT)).toBe(state);
  });

  it("keeps an all-zero answer as a read", async () => {
    // Zero is a measurement: an agent that recorded nothing reports ten counters
    // at zero, and that is a successful read rather than a failed one.
    const { ports } = recorder(answered(receiptOf({ turns: 0, steps: 0, wallMs: 0, apiMs: 0 })));
    const contact = contactOver(ports);

    const state = await contact.refresh(AGENT);

    if (state.status !== "read") {
      throw new Error(`expected a read state, got ${state.status}`);
    }

    expect(state.reading.totals.turns).toBe(0);
    expect(state.reading.totals.cost.total).toBe(0);
    expect(state.reading.buckets).toHaveLength(1);
  });

  it("reports a failed read with the engine's sentence and no reading", async () => {
    const { ports } = recorder(failedWith("TIMEOUT", "the ledger store is busy"));
    const contact = contactOver(ports);

    const state = await contact.refresh(AGENT);
    const failure = failureOfState(state);

    expect(failure.code).toBe("TIMEOUT");
    expect(failure.message).toBe("the ledger store is busy");
    expect(state.status).toBe("failed");
    expect(state).not.toHaveProperty("reading");
    expect(Object.isFrozen(state)).toBe(true);
  });
});

/* ------------------------------------------------------------------------- */
/* The request                                                               */
/* ------------------------------------------------------------------------- */

describe("the read it sends", () => {
  it("names the capability, carries the agent and the family's ceiling", async () => {
    const { ports, sent } = recorder(answered(receiptOf()));
    const contact = contactOver(ports);

    await contact.refresh(AGENT);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.capability).toBe("usage.aggregate");
    expect(sent[0]?.body).toEqual({ agent_id: AGENT });
    expect(sent[0]?.timeoutMs).toBe(defaultTimeoutMs("usage.aggregate"));
    // Unscoped on the wire: the agent travels in the body.
    expect(sent[0]?.runtime).toBeUndefined();
  });

  it("refuses a read that names no agent, without sending it", async () => {
    const { ports, sent } = recorder(answered(receiptOf()));
    const contact = contactOver(ports);

    const state = await contact.refresh("");

    expect(failureOfState(state).code).toBe("invalid-request");
    expect(sent).toEqual([]);
  });

  it("keeps one answer per agent", async () => {
    const { ports } = recorder(answered(receiptOf()));
    const contact = contactOver(ports);

    await contact.refresh(AGENT);
    const other = await contact.refresh("agent-b");

    expect(contact.stateOf(AGENT).status).toBe("read");
    expect(other.agentId).toBe("agent-b");
    expect(other.status).toBe("read");
  });
});

/* ------------------------------------------------------------------------- */
/* Subscriptions                                                             */
/* ------------------------------------------------------------------------- */

describe("subscriptions", () => {
  it("delivers the current state now, then every change, and stops when unsubscribed", async () => {
    const { ports } = recorder(answered(receiptOf()));
    const contact = contactOver(ports);
    const seen: string[] = [];

    const off = contact.subscribe(AGENT, (state) => {
      seen.push(state.status);
    });

    expect(seen).toEqual(["never-read"]);

    await contact.refresh(AGENT);
    expect(seen).toEqual(["never-read", "read"]);

    off();
    await contact.refresh(AGENT);
    expect(seen).toEqual(["never-read", "read"]);

    // Unsubscribing twice is allowed and costs nothing.
    expect(() => {
      off();
    }).not.toThrow();
  });

  it("keeps a listener's failure from reaching its neighbour", async () => {
    const { ports } = recorder(answered(receiptOf()));
    const contact = contactOver(ports);
    const seen: string[] = [];

    contact.subscribe(AGENT, () => {
      throw new Error("a listener bug");
    });
    contact.subscribe(AGENT, (state) => {
      seen.push(state.status);
    });

    const state = await contact.refresh(AGENT);

    expect(state.status).toBe("read");
    expect(seen).toEqual(["never-read", "read"]);
  });
});

/* ------------------------------------------------------------------------- */
/* Overlapping refreshes                                                     */
/* ------------------------------------------------------------------------- */

describe("overlapping refreshes", () => {
  it("applies the newer answer and drops the slower earlier one", async () => {
    const port = manualPort();
    const contact = contactOver(port.ports);

    const first = contact.refresh(AGENT);
    const second = contact.refresh(AGENT);

    expect(port.sent).toHaveLength(2);

    // The later attempt answers first, then the earlier one: the numbers on the
    // page must be the later ones.
    port.settle(1, answered(receiptOf({ turns: 3, steps: 4 })));
    port.settle(0, answered(receiptOf({ turns: 1, steps: 1 })));

    const [older, newer] = await Promise.all([first, second]);

    expect(newer.status).toBe("read");
    expect(contact.stateOf(AGENT).status).toBe("read");

    const held = contact.stateOf(AGENT);

    if (held.status !== "read") {
      throw new Error("expected a read state");
    }

    expect(held.reading.totals.turns).toBe(3);
    expect(held.reading.totals.steps).toBe(4);
    // The overtaken attempt answers with the state that is held now, so a caller
    // that awaited it never sees numbers that were already replaced.
    expect(older).toBe(held);
  });

  it("still applies a failure that arrives after an older success", async () => {
    const port = manualPort();
    const contact = contactOver(port.ports);

    const older = contact.refresh(AGENT);
    const newer = contact.refresh(AGENT);

    port.settle(1, failedWith("TIMEOUT", "slow ledger"));
    port.settle(0, answered(receiptOf()));

    await older;
    await newer;

    expect(failureOfState(contact.stateOf(AGENT)).message).toBe("slow ledger");
  });
});

/* ------------------------------------------------------------------------- */
/* Nothing throws                                                            */
/* ------------------------------------------------------------------------- */

describe("a hostile port", () => {
  it("answers a failure instead of rejecting when the port throws", async () => {
    const contact = createUsageAggregateStore({
      ports: {
        send() {
          return Promise.reject(new Error("adapter bug"));
        },
      },
    });

    const state = await contact.refresh(AGENT);
    const failure = failureOfState(state);

    expect(failure.code).toBe("SEND_FAILED");
    expect(failure.message).not.toContain("adapter bug");
  });
});

/* ------------------------------------------------------------------------- */
/* The session store hands it out                                            */
/* ------------------------------------------------------------------------- */

describe("the session store", () => {
  it("hands one contact to a caller that supplies a command port", async () => {
    const { ports, sent } = recorder(answered(receiptOf()));
    let handed: UsageAggregateContact | undefined;

    createSessionStore({
      usagePort: ports,
      onUsageAggregate: (usage) => {
        handed = usage;
      },
      now: () => 42,
    });

    expect(handed).toBeDefined();

    const state = await handed?.refresh(AGENT);

    expect(state?.status).toBe("read");
    expect(sent).toHaveLength(1);
    expect(handed?.stateOf(AGENT).status).toBe("read");
  });

  it("hands out nothing when no command port was supplied", () => {
    // A contact whose every read could only fail is worse than no contact: a shell
    // would mount a control that cannot answer.
    let handed = false;

    createSessionStore({
      onUsageAggregate: () => {
        handed = true;
      },
    });

    expect(handed).toBe(false);
  });

  it("answers never-read before the store's first refresh", () => {
    const { ports } = recorder(answered(receiptOf()));
    let handed: UsageAggregateContact | undefined;

    createSessionStore({
      usagePort: ports,
      onUsageAggregate: (usage) => {
        handed = usage;
      },
    });

    expect(handed?.stateOf(AGENT)).toEqual({ status: "never-read", agentId: AGENT });
  });
});
