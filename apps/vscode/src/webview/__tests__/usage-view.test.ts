/**
 * The panel's usage store: the request, the answer and the four arms.
 *
 * The transport seams are fakes, and what is under test is the pair of facts
 * this module owns: which agent is asked about (and asked again after a turn),
 * and which answer belongs to which request. The meaning of the number and the
 * shape check are the shared page package's, graded beside them.
 *
 * The cases guard three mistakes that would look like a working section: a
 * never-read answer drawn as zero usage, an unreadable answer drawn as an empty
 * one, and another agent's pushed reading drawn under this agent's name.
 */

import { describe, expect, it, vi } from "vitest";

import type { UsageState } from "@haruyuki/ui";

import { USAGE_CAPABILITY_UNAVAILABLE, USAGE_REQUEST_KIND } from "../../shared/usage-panel.js";
import { createPanelUsage, type UsageFrame } from "../usage-view.js";

/** One reading, as the child answers with it. */
function readState(agentId = "agent-a"): unknown {
  return {
    status: "read",
    agentId,
    reading: {
      totals: {
        prompt: 10,
        cachedInput: 2,
        cacheWrite: 3,
        completion: 4,
        reasoning: 90,
        cost: { input: 0.00115212, cacheRead: 0, cacheWrite: 0, output: 0, total: 0.00115212 },
      },
      runs: [],
      buckets: [],
    },
  };
}

/** The arm a read state draws once it has crossed the store. */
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

/** One `session.result` control frame carrying the child's answer. */
function answer(requestId: string, value: unknown): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.result",
    body: { kind: "settings.action.result", requestId, value },
  });
}

/** A store wired to recorders the case can drive. */
function harness(): {
  readonly store: ReturnType<typeof createPanelUsage>;
  readonly posted: Record<string, unknown>[];
  readonly push: (payload: string) => void;
  readonly failPost: () => void;
} {
  const posted: Record<string, unknown>[] = [];
  const listeners = new Set<(frame: UsageFrame) => void>();

  let broken = false;

  const store = createPanelUsage({
    post: (message) => {
      if (broken) throw new Error("the panel is gone");
      posted.push(message as Record<string, unknown>);
    },
    frames: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  });

  return {
    store,
    posted,
    push: (payload) => {
      for (const listener of listeners) listener({ type: "session.result", payload });
    },
    failPost: () => {
      broken = true;
    },
  };
}

/** The correlation id of one posted request. */
function requestIdOf(message: Record<string, unknown>): string {
  return String(message["requestId"]);
}

/** The usage requests one document posted. */
function asks(posted: Record<string, unknown>[]): Record<string, unknown>[] {
  return posted.filter((message) => message["kind"] === USAGE_REQUEST_KIND);
}

/** Ask, then answer the request the store posted. */
function settle(rig: ReturnType<typeof harness>, value: unknown): UsageState {
  const request = asks(rig.posted)[0];

  if (request === undefined) throw new Error("the store posted no request");

  rig.push(answer(requestIdOf(request), value));

  return rig.store.get();
}

describe("the panel usage store", () => {
  it("starts loading: the page draws a skeleton, not a hidden section", () => {
    const { store } = harness();

    expect(store.get()).toEqual({ status: "loading" });
  });

  it("asks for the held state when an agent is named", () => {
    const rig = harness();

    rig.store.watch("agent-a");

    const request = asks(rig.posted)[0];

    expect(request).toMatchObject({ agentId: "agent-a", refresh: false });
  });

  it("sends nothing until an agent is named", () => {
    const rig = harness();

    rig.store.watch(null);

    expect(asks(rig.posted)).toHaveLength(0);
  });

  it("hides the section when no agent is named, rather than promising a reading", () => {
    const rig = harness();

    rig.store.watch(null);

    // A skeleton would claim a reading no subscription is asking for; a section
    // with no agent behind it is the capability not being ready, which the page
    // draws as nothing at all.
    expect(rig.store.get()).toEqual({ status: "hidden" });
  });

  it("draws the total from a read state, with its buckets and its price", () => {
    const rig = harness();

    rig.store.watch("agent-a");

    expect(settle(rig, { ok: true, state: readState() })).toEqual(READY);
  });

  it("draws the page's no-reading arm for a never-read answer, never a zero", () => {
    const rig = harness();

    rig.store.watch("agent-a");

    expect(settle(rig, { ok: true, state: { status: "never-read", agentId: "agent-a" } })).toEqual({
      status: "empty",
    });
  });

  it("keeps an all-zero reading as a measured zero", () => {
    const rig = harness();

    rig.store.watch("agent-a");

    const zero = readState() as Record<string, unknown>;
    const reading = zero["reading"] as Record<string, unknown>;
    const totals = reading["totals"] as Record<string, unknown>;

    totals["prompt"] = 0;
    totals["cachedInput"] = 0;
    totals["cacheWrite"] = 0;
    totals["completion"] = 0;
    totals["reasoning"] = 0;
    totals["cost"] = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };

    expect(settle(rig, { ok: true, state: zero })).toEqual({
      status: "ready",
      total: 0,
      includesPerRun: null,
      buckets: { prompt: 0, cachedInput: 0, cacheWrite: 0, completion: 0 },
      cost: null,
    });
  });

  it("draws a failed read as the engine's sentence", () => {
    const rig = harness();

    rig.store.watch("agent-a");

    const state = {
      status: "failed",
      agentId: "agent-a",
      failure: { code: "REJECTED", message: "the engine refused the read" },
    };

    expect(settle(rig, { ok: true, state })).toEqual({
      status: "error",
      detail: "the engine refused the read",
    });
  });

  it("states the missing capability when the child refuses for it", () => {
    const rig = harness();

    rig.store.watch("agent-a");

    // The child answered that this build carries no usage contact. That is not a
    // zero reading and not a reason to drop the section: the page states the
    // engine did not answer this read, in the child's own sentence.
    expect(
      settle(rig, {
        ok: false,
        failure: { phase: "read", detail: USAGE_CAPABILITY_UNAVAILABLE },
      }),
    ).toEqual({ status: "error", detail: USAGE_CAPABILITY_UNAVAILABLE });
  });

  it("keeps an authorization refusal hidden, apart from the missing capability", () => {
    const rig = harness();

    rig.store.watch("agent-a");

    // A page that asked about an agent it is not bound to gets a refusal about
    // this page, not about the build. Its existing treatment stays: no section.
    expect(
      settle(rig, {
        ok: false,
        failure: { phase: "read", detail: "This page is not bound to that agent." },
      }),
    ).toEqual({ status: "hidden" });
  });

  it("hides the section when the post cannot leave", () => {
    const rig = harness();

    rig.failPost();
    rig.store.watch("agent-a");

    expect(rig.store.get()).toEqual({ status: "hidden" });
  });

  it("asks again on retry, and on a turn's end", () => {
    const rig = harness();

    rig.store.watch("agent-a");
    rig.store.refresh();

    expect(asks(rig.posted)).toHaveLength(2);
    expect(asks(rig.posted)[1]).toMatchObject({ agentId: "agent-a", refresh: true });
  });

  it("applies this agent's pushed reading and drops another agent's", () => {
    const rig = harness();

    rig.store.watch("agent-a");
    settle(rig, { ok: true, state: { status: "never-read", agentId: "agent-a" } });

    // A push answers no request of this document's; it carries the state itself.
    rig.push(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.result",
        body: {
          kind: "settings.action.result",
          requestId: "usage.state",
          value: { ok: true, state: readState("agent-b") },
        },
      }),
    );

    expect(rig.store.get()).toEqual({ status: "empty" });

    rig.push(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.result",
        body: {
          kind: "settings.action.result",
          requestId: "usage.state",
          value: { ok: true, state: readState() },
        },
      }),
    );

    expect(rig.store.get()).toEqual(READY);
  });

  it("clears the previous agent's reading before asking about the next", () => {
    const rig = harness();

    rig.store.watch("agent-a");
    settle(rig, { ok: true, state: readState() });

    rig.store.watch("agent-b");

    expect(rig.store.get()).toEqual({ status: "loading" });
  });

  it("hides the section when no answer arrives, instead of waiting forever", () => {
    vi.useFakeTimers();

    try {
      const rig = harness();

      rig.store.watch("agent-a");
      vi.advanceTimersByTime(30_000);

      expect(rig.store.get()).toEqual({ status: "hidden" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the frame listener on dispose", () => {
    const posted: Record<string, unknown>[] = [];
    const listeners = new Set<(frame: UsageFrame) => void>();
    const store = createPanelUsage({
      post: (message) => posted.push(message as Record<string, unknown>),
      frames: (listener) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    });

    store.watch("agent-a");
    expect(listeners.size).toBe(1);

    store.dispose();
    expect(listeners.size).toBe(0);
  });
});
