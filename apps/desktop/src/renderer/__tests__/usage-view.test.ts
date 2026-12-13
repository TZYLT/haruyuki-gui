/**
 * The usage section's desktop store: the held state, its pushes and its retry.
 *
 * The bridge is a fake: what is under test is that the three states cross
 * unchanged and that this store never draws a number the engine did not report.
 * The total's formula and the narrowing are the shared page package's, and are
 * graded there; this file grades the transport that feeds them.
 */

import { describe, expect, it, vi } from "vitest";

import { BRIDGE_CHANNEL_NAMES, USAGE_CHANNELS } from "../../shared/bridge.js";
import type { UsageCounterReading } from "@haruyuki/ui";
import { createUsageViewStore, type UsageBridgeSurface } from "../usage-view.js";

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
  reasoning: 90,
  cost: 0.00115212,
  costBreakdown: {
    input: 0.00115212,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    total: 0.00115212,
  },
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

describe("the usage view store", () => {
  it("recovers a pinned agent's cost with a page claim and releases it on unwatch", async () => {
    const bridge = new FakeBridge();
    const invoke = vi.spyOn(bridge, "invoke");
    invoke
      .mockResolvedValueOnce({ ok: false, code: "usage-not-bound" })
      .mockResolvedValueOnce({ ok: true, token: "verified" })
      .mockResolvedValue({ ok: true, state: readState() });
    const store = storeOf(bridge);
    const pane = { tabId: "usage-tab", conversationId: "named-conversation" };
    store.watch("agent-a", pane);
    await vi.waitFor(() => expect(store.get()).toEqual(READY));
    expect(invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.conversationBind, {
      ...pane,
      kind: "claim",
      agentId: "agent-a",
    });
    const payload = { agentId: "agent-a", claim: "verified" };
    expect(invoke).toHaveBeenCalledWith(USAGE_CHANNELS.state, payload);
    store.retry();
    expect(invoke).toHaveBeenCalledWith(USAGE_CHANNELS.refresh, payload);
    store.unwatch();
    expect(invoke).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.conversationBind, {
      kind: "release",
      token: "verified",
    });
    expect(store.get()).toEqual({ status: "hidden" });
  });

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

  it("keeps an all-zero reading as a measured zero, never as the missing capability", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, {
      ok: true,
      state: readState("agent-a", {
        prompt: 0,
        cachedInput: 0,
        cacheWrite: 0,
        completion: 0,
        reasoning: 0,
        cost: null,
      }),
    });

    const store = storeOf(bridge);

    store.watch("agent-a");

    // The engine answered and reported zeros: that is a measurement, so the page
    // draws figures. It is not the sentence a missing capability produces.
    await vi.waitFor(() =>
      expect(store.get()).toEqual({
        status: "ready",
        total: 0,
        includesPerRun: null,
        buckets: { prompt: 0, cachedInput: 0, cacheWrite: 0, completion: 0 },
        cost: null,
      }),
    );
  });

  it("keeps an unauthorized read's own sentence distinct from the missing capability", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, { ok: false, code: "usage-untrusted-sender" });

    const store = storeOf(bridge);

    store.watch("agent-a");

    // The request was refused because this window is not one the shell tracks.
    // That is not "the build has no capability", and the page says which happened.
    await vi.waitFor(() =>
      expect(store.get()).toEqual({
        status: "error",
        detail: "The shell did not recognize the window that asked for this usage.",
      }),
    );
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

  it("states the missing capability instead of hiding it or drawing a zero", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, { ok: false, code: "usage-unavailable" });

    const store = storeOf(bridge);

    store.watch("agent-a");

    // The reader reached the page and the read was answered with "this runtime
    // has no usage capability". That is a fact to state, and never a zero.
    await vi.waitFor(() =>
      expect(store.get()).toEqual({
        status: "error",
        detail: "The engine did not answer this usage read: this build has no usage capability.",
      }),
    );
    expect(bridge.calls).toHaveLength(1);
  });

  it("draws a refused read as a retryable error instead of losing the section", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, { ok: false, code: "usage-not-bound" });
    bridge.replies.set(USAGE_CHANNELS.refresh, { ok: true, state: readState() });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() =>
      expect(store.get()).toEqual({
        status: "error",
        detail: "This window is no longer showing the agent whose usage was asked for.",
      }),
    );

    // The error arm is the one the page draws a retry beside, and retrying is the
    // only way out of a refusal: hiding here would remove the control with it.
    store.retry();

    await vi.waitFor(() => expect(store.get()).toEqual(READY));
  });

  it("draws a thrown transport as the error it was", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, new Error("ipc failed"));

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() => expect(store.get()).toEqual({ status: "error", detail: "ipc failed" }));
  });

  it("draws an unreadable answer as an error rather than as a zero", async () => {
    const bridge = new FakeBridge();

    bridge.replies.set(USAGE_CHANNELS.state, { ok: true, state: { status: "loading" } });

    const store = storeOf(bridge);

    store.watch("agent-a");

    await vi.waitFor(() =>
      expect(store.get()).toEqual({
        status: "error",
        detail: "The shell answered the usage read without a reading.",
      }),
    );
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

    // The same rule as the read: the refresh states the missing capability
    // rather than dropping the section the reader is looking at.
    await vi.waitFor(() =>
      expect(store.get()).toEqual({
        status: "error",
        detail: "The engine did not answer this usage read: this build has no usage capability.",
      }),
    );

    // Any other refusal keeps the retry, for the reason the read's own refusal
    // does: the reader has to be able to ask again.
    bridge.replies.set(USAGE_CHANNELS.refresh, { ok: false, code: "usage-bad-payload" });

    store.retry();

    await vi.waitFor(() =>
      expect(store.get()).toEqual({
        status: "error",
        detail: "The shell refused the usage request as malformed.",
      }),
    );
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
