/**
 * The usage section's renderer half, and the one place its meaning lives.
 *
 * The bridge is a fake: what is under test is that the three states cross
 * unchanged and that nothing draws a number the engine did not report. The
 * total's formula is pinned here too, because a sum that quietly grew a fifth
 * counter would still look like a number on the page.
 */

import { describe, expect, it, vi } from "vitest";

import { USAGE_CHANNELS } from "../../shared/bridge.js";
import {
  USAGE_COPY,
  USAGE_GRAIN,
  USAGE_TOTAL_COUNTERS,
  usagePresentationOf,
  usageTotalOf,
  type UsageCounterReading,
} from "../usage-presentation.js";
import { createUsageViewStore, readUsageSnapshot, type UsageBridgeSurface } from "../usage-view.js";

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
 * One reading's counters in the shape the main process sends them.
 *
 * The cost split crosses the bridge as five numbers and comes back as one figure,
 * so the fixture writes the split the engine writes instead of reusing the
 * narrowed shape: a `cost` that was already a number would make the narrowing
 * look like a pass-through.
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

/** The read state as the main process sends it. */
function readState(agentId = "agent-a", counters: UsageCounterReading = COUNTERS): unknown {
  return {
    status: "read",
    agentId,
    reading: { totals: wireTotals(counters), runs: [], buckets: [] },
    readAt: 1,
  };
}

/**
 * The arm one read state draws once it has crossed the bridge.
 *
 * The buckets travel with the total so the page can draw the composition of the
 * same reading, and the price travels beside them as the engine's own figure.
 */
const READY = {
  status: "ready",
  total: 19,
  includesPerRun: null,
  buckets: { prompt: 10, cachedInput: 2, cacheWrite: 3, completion: 4 },
  cost: 0.00115212,
} as const;

/** The bridge a fake preload would expose. */
class FakeBridge implements UsageBridgeSurface {
  readonly calls: { channel: string; payload: unknown }[] = [];
  readonly replies = new Map<string, unknown>();
  readonly listeners = new Map<string, Set<(payload: unknown) => void>>();

  /** Set to make `on` throw, the way a preload without the channel would. */
  refusePush = false;

  async invoke(channel: string, payload?: unknown): Promise<unknown> {
    this.calls.push({ channel, payload });

    const reply = this.replies.get(channel);

    if (reply instanceof Error) throw reply;

    return reply;
  }

  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (this.refusePush) throw new Error("channel not allowed");

    let listeners = this.listeners.get(channel);

    if (listeners === undefined) {
      listeners = new Set();
      this.listeners.set(channel, listeners);
    }

    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  }

  push(channel: string, payload: unknown): void {
    for (const listener of this.listeners.get(channel) ?? []) listener(payload);
  }
}

/** Build a store over one fake bridge. */
function storeOf(bridge: FakeBridge | null): ReturnType<typeof createUsageViewStore> {
  return createUsageViewStore({ bridge });
}

describe("the usage total", () => {
  it("is the four billed buckets and excludes reasoning", () => {
    expect(USAGE_TOTAL_COUNTERS).toEqual(["prompt", "cachedInput", "cacheWrite", "completion"]);
    expect(usageTotalOf(COUNTERS)).toBe(19);
  });

  it("states the agent grain and names the copy it draws with", () => {
    expect(USAGE_GRAIN).toBe("agent");
    expect(USAGE_COPY.empty).toBe("page.context.usage.empty");
    expect(USAGE_COPY.total).toBe("page.context.usage.total");
  });
});

describe("the usage presentation", () => {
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

describe("the usage view store", () => {
  it("starts hidden and sends nothing before an agent is watched", () => {
    const bridge = new FakeBridge();
    const store = storeOf(bridge);

    expect(store.get()).toEqual({ status: "hidden" });
    expect(bridge.calls).toHaveLength(0);
  });

  it("asks for the held state and draws never-read as no reading", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, {
      ok: true,
      state: { status: "never-read", agentId: "agent-a" },
    });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() => expect(store.get()).toEqual({ status: "empty" }));
    expect(bridge.calls[0]).toEqual({
      channel: USAGE_CHANNELS.state,
      payload: { agentId: "agent-a" },
    });
  });

  it("draws the agent's total from a read state", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, { ok: true, state: readState() });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() => expect(store.get()).toEqual(READY));
  });

  it("draws a failed state's sentence and offers the retry path", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, {
      ok: true,
      state: {
        status: "failed",
        agentId: "agent-a",
        failure: { code: "REJECTED", message: "the engine refused the read" },
        attemptedAt: 2,
      },
    });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() =>
      expect(store.get()).toEqual({ status: "error", detail: "the engine refused the read" }),
    );
  });

  it("hides the section when the read is refused or the channel rejects", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, { ok: false, code: "usage-not-bound" });

    const store = storeOf(bridge);

    store.watch("agent-a");

    // A refusal leaves the arm hidden rather than inventing an error sentence.
    await vi.waitFor(() => expect(bridge.calls).toHaveLength(1));
    expect(store.get()).toEqual({ status: "hidden" });

    const broken = new FakeBridge();

    broken.replies.set(USAGE_CHANNELS.state, new Error("ipc failed"));

    const other = storeOf(broken);

    other.watch("agent-a");

    await vi.waitFor(() => expect(broken.calls).toHaveLength(1));
    expect(other.get()).toEqual({ status: "hidden" });
  });

  it("hides the section when the preload cannot subscribe", () => {
    const bridge = new FakeBridge();

    bridge.refusePush = true;

    const store = storeOf(bridge);

    store.watch("agent-a");

    expect(store.get()).toEqual({ status: "hidden" });
    expect(bridge.calls).toHaveLength(0);
  });

  it("applies a push for the watched agent and drops another agent's", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, {
      ok: true,
      state: { status: "never-read", agentId: "agent-a" },
    });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() => expect(store.get()).toEqual({ status: "empty" }));

    bridge.push(USAGE_CHANNELS.state, readState("agent-b", { ...COUNTERS, prompt: 999 }));
    expect(store.get()).toEqual({ status: "empty" });

    bridge.push(USAGE_CHANNELS.state, readState());
    expect(store.get()).toEqual(READY);
  });

  it("clears the previous agent's reading before asking about the next", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, { ok: true, state: readState("agent-a") });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() => expect(store.get().status).toBe("ready"));

    store.watch("agent-b");

    expect(store.get()).toEqual({ status: "hidden" });
  });

  it("refreshes on retry and hides when the refresh is refused", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, {
      ok: true,
      state: {
        status: "failed",
        agentId: "agent-a",
        failure: { code: "REJECTED", message: "refused" },
        attemptedAt: 1,
      },
    });
    bridge.replies.set(USAGE_CHANNELS.refresh, { ok: true, state: readState() });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() => expect(store.get().status).toBe("error"));

    store.retry();

    await vi.waitFor(() => expect(store.get()).toEqual(READY));

    bridge.replies.set(USAGE_CHANNELS.refresh, { ok: false, code: "usage-unavailable" });

    store.retry();

    await vi.waitFor(() => expect(store.get()).toEqual({ status: "hidden" }));
  });

  it("releases the push subscription on dispose", () => {
    const bridge = new FakeBridge();
    const store = storeOf(bridge);

    store.watch("agent-a");
    expect(bridge.listeners.get(USAGE_CHANNELS.state)?.size).toBe(1);

    store.dispose();
    expect(bridge.listeners.get(USAGE_CHANNELS.state)?.size).toBe(0);
  });
});
