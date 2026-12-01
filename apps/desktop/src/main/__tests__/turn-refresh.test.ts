/**
 * The usage read after a turn, and the follow-up that makes it current.
 *
 * The defect this guards against was reproduced in a live window: the page kept
 * drawing the previous aggregate after `turn.finished`, while a manual refresh a
 * moment later returned the new totals. The engine files the ledger row at about
 * the same instant it publishes the frame, so the read issued on that edge can
 * win the race against the write. What is checked here is the shape of the fix:
 * a read now, exactly one follow-up after the grace, never two timers for one
 * agent, and no follow-up after teardown.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TURN_END_REFRESH_GRACE_MS,
  createTurnEndRefresh,
} from "../usage/turn-refresh.js";

afterEach(() => {
  vi.useRealTimers();
});

/** A read that records the agents it was asked about. */
function recorder(): {
  readonly read: (agentId: string) => Promise<unknown>;
  readonly agents: string[];
} {
  const agents: string[] = [];

  return {
    agents,
    read: (agentId: string): Promise<unknown> => {
      agents.push(agentId);

      return Promise.resolve(null);
    },
  };
}

describe("the usage read at the end of a turn", () => {
  it("reads now and once more after the grace, not before", async () => {
    vi.useFakeTimers();

    const { read, agents } = recorder();
    const scheduler = createTurnEndRefresh({ refresh: read });

    scheduler.afterTurn("agent-a");

    // The edge itself is read immediately: waiting out the grace would leave the
    // page stale for a second on the common path where the row is already there.
    expect(agents).toEqual(["agent-a"]);

    await vi.advanceTimersByTimeAsync(TURN_END_REFRESH_GRACE_MS - 1);
    expect(agents).toEqual(["agent-a"]);

    await vi.advanceTimersByTimeAsync(1);
    expect(agents).toEqual(["agent-a", "agent-a"]);

    // Exactly one follow-up: this is a grace, not a poll.
    await vi.advanceTimersByTimeAsync(TURN_END_REFRESH_GRACE_MS * 5);
    expect(agents).toEqual(["agent-a", "agent-a"]);

    scheduler.dispose();
  });

  it("replaces a pending follow-up instead of stacking one", async () => {
    vi.useFakeTimers();

    const { read, agents } = recorder();
    const scheduler = createTurnEndRefresh({ refresh: read });

    scheduler.afterTurn("agent-a");
    await vi.advanceTimersByTimeAsync(TURN_END_REFRESH_GRACE_MS / 2);
    scheduler.afterTurn("agent-a");

    // Both edges read immediately; only the second one owns the pending follow-up.
    expect(agents).toEqual(["agent-a", "agent-a"]);

    await vi.advanceTimersByTimeAsync(TURN_END_REFRESH_GRACE_MS);

    expect(agents).toEqual(["agent-a", "agent-a", "agent-a"]);

    scheduler.dispose();
  });

  it("keeps one pending follow-up per agent", async () => {
    vi.useFakeTimers();

    const { read, agents } = recorder();
    const scheduler = createTurnEndRefresh({ refresh: read });

    scheduler.afterTurn("agent-a");
    scheduler.afterTurn("agent-b");

    await vi.advanceTimersByTimeAsync(TURN_END_REFRESH_GRACE_MS);

    expect(agents).toEqual(["agent-a", "agent-b", "agent-a", "agent-b"]);

    scheduler.dispose();
  });

  it("drops every pending follow-up when the shell is disposed", async () => {
    vi.useFakeTimers();

    const { read, agents } = recorder();
    const scheduler = createTurnEndRefresh({ refresh: read });

    scheduler.afterTurn("agent-a");
    scheduler.dispose();

    await vi.advanceTimersByTimeAsync(TURN_END_REFRESH_GRACE_MS * 2);

    // The edge read already happened; the follow-up an app being torn down no
    // longer owns must not reach the contact.
    expect(agents).toEqual(["agent-a"]);
  });

  it("reports a failed read instead of letting it reach the frame's consumer", async () => {
    vi.useFakeTimers();

    const log = vi.fn();
    const scheduler = createTurnEndRefresh({
      refresh: () => Promise.reject(new Error("the engine is gone")),
      log,
    });

    scheduler.afterTurn("agent-a");
    await vi.advanceTimersByTimeAsync(TURN_END_REFRESH_GRACE_MS);

    expect(log).toHaveBeenCalledWith("usage.turn-refresh.failed", {
      agentId: "agent-a",
      detail: "the engine is gone",
    });

    scheduler.dispose();
  });
});
