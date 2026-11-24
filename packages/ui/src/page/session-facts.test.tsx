// @vitest-environment jsdom
/**
 * The shared session-facts seam.
 *
 * Two things are asserted here, and they fail for different reasons.
 *
 * The hook has to be a read, not a copy: it returns the store's own snapshot,
 * it wakes the page when the store says the snapshot moved, it stays asleep when
 * the store notifies without moving it, and it lets go on unmount. A hook that
 * memoised, compared or rebuilt the value would pass the first case and fail the
 * last two in ways the page would show as a stale queued line.
 *
 * Two cases cover the identity rule from the outside. Replacing the source must
 * take effect immediately, because the new store is already current and will
 * never notify about an answer it held when it was built; and a `subscribe` that
 * changes identity is pinned to re-subscribe, which is the cost of this hook
 * holding no memo layer of its own.
 *
 * The bag has to keep "absent" distinct from "zero" and from "empty". That is a
 * property of the object the shell builds, not of any function, so the cases
 * below build it the way a shell does -- spreading one key only when the answer
 * is known -- and then look at what the page would actually receive: `in`,
 * `Object.keys` and the value itself.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { useSessionView, type SessionFacts, type SessionViewSource } from "./session-facts.js";

/** What one fake store adds to the interface, so a test can push and inspect. */
interface FakeSource<S> extends SessionViewSource<S> {
  /** Replace the snapshot without notifying, as a store does before a batched wake. */
  set(next: S): void;
  /** Wake every listener, whether or not the snapshot moved. */
  notify(): void;
  /** How many listeners are attached right now. */
  listenerCount(): number;
  /** How many times a listener has let go. */
  unsubscribeCount(): number;
}

/**
 * A store a test drives by hand.
 *
 * The two read methods keep one identity for the lifetime of the object, which
 * is the part of the contract React depends on: a `subscribe` that changed per
 * call would re-subscribe on every render and the unsubscribe count would say
 * nothing about unmounting.
 *
 * @param initial the snapshot the store starts with
 * @returns the store, plus the bookkeeping the assertions read
 */
function fakeSource<S>(initial: S): FakeSource<S> {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  let unsubscribes = 0;

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        unsubscribes += 1;
        listeners.delete(listener);
      };
    },
    getSnapshot: (): S => snapshot,
    set(next: S): void {
      snapshot = next;
    },
    notify(): void {
      for (const listener of [...listeners]) listener();
    },
    listenerCount: (): number => listeners.size,
    unsubscribeCount: (): number => unsubscribes,
  };
}

/** What one mounted probe reports. */
interface Probe {
  /** How many times the probe has rendered so far. */
  renders(): number;
  /** The text the probe drew from the snapshot. */
  text(): string;
  /** The snapshot the probe last read, by reference. */
  value(): unknown;
  /** Unmount the probe. */
  unmount(): void;
}

/**
 * Mount the hook through a component that counts its own renders.
 *
 * The counter is the point: "did the page re-render" is the question the
 * identity rule answers, and it cannot be read off the DOM when the snapshot
 * projects to the same text.
 *
 * @param source the store the probe reads
 * @param project how to turn a snapshot into the drawn text
 * @returns the probe's readings
 */
function mountProbe<S>(source: SessionViewSource<S>, project: (value: S) => string): Probe {
  let renders = 0;
  let last: S | undefined;

  function Probe(): ReactElement {
    renders += 1;

    const value = useSessionView(source);

    last = value;

    return <span data-testid="probe">{project(value)}</span>;
  }

  const { unmount } = render(<Probe />);

  return {
    renders: () => renders,
    text: () => screen.getByTestId("probe").textContent ?? "",
    value: () => last,
    unmount,
  };
}

describe("useSessionView", () => {
  it("returns the source's current snapshot without rebuilding it", () => {
    const first = { queuedCount: 2 };
    const source = fakeSource(first);
    const probe = mountProbe(source, (value) => String(value.queuedCount));

    // Identity, not equality: a hook that returned a copy would still draw the
    // right text, and the store's own "is this a change" rule would then be
    // answering a question about an object the page never held.
    expect(probe.value()).toBe(first);
    expect(probe.text()).toBe("2");
    expect(probe.renders()).toBe(1);
  });

  it("re-renders when the source notifies and the snapshot moved", () => {
    const source = fakeSource({ queuedCount: 2 });
    const probe = mountProbe(source, (value) => String(value.queuedCount));

    source.set({ queuedCount: 5 });

    act(() => {
      source.notify();
    });

    expect(probe.text()).toBe("5");
    expect(probe.renders()).toBe(2);
  });

  it("does not re-render when the source notifies but the snapshot is the same object", () => {
    const source = fakeSource({ queuedCount: 2 });
    const probe = mountProbe(source, (value) => String(value.queuedCount));

    act(() => {
      source.notify();
    });

    // The store said "something happened", and nothing had: a hook with its own
    // comparison would have to decide whether the wake was news, which is the
    // second answer this module deliberately does not hold.
    expect(probe.renders()).toBe(1);
    expect(probe.text()).toBe("2");
  });

  it("subscribes once and lets go on unmount", () => {
    const source = fakeSource({ queuedCount: 0 });
    const probe = mountProbe(source, (value) => String(value.queuedCount));

    expect(source.listenerCount()).toBe(1);

    probe.unmount();

    expect(source.unsubscribeCount()).toBe(1);
    expect(source.listenerCount()).toBe(0);

    // A notification after unmount must not reach a component that is gone.
    source.set({ queuedCount: 9 });

    act(() => {
      source.notify();
    });

    expect(probe.renders()).toBe(1);
  });

  it("shows the new source's snapshot when the source is replaced", () => {
    const before = fakeSource({ queuedCount: 1 });
    const after = fakeSource({ queuedCount: 7 });

    /**
     * One probe that reads whichever source it is handed.
     *
     * Written here rather than through `mountProbe` because the case is about
     * *replacing* the source, which that helper cannot express.
     */
    function Probe({
      source,
    }: {
      readonly source: SessionViewSource<{ readonly queuedCount: number }>;
    }): ReactElement {
      return <span data-testid="switched">{String(useSessionView(source).queuedCount)}</span>;
    }

    const { rerender } = render(<Probe source={before} />);

    expect(screen.getByTestId("switched").textContent).toBe("1");

    // The panel switches conversation. The new store was built holding the new
    // answer and has not notified anybody since, so no wake is coming: a hook
    // that kept the first snapshot in state would paint the previous
    // conversation's count until some unrelated frame arrived. Reading during
    // the render is what makes the switch take effect immediately.
    rerender(<Probe source={after} />);

    expect(screen.getByTestId("switched").textContent).toBe("7");
    expect(before.listenerCount()).toBe(0);
    expect(after.listenerCount()).toBe(1);
  });

  it("re-subscribes when the subscribe function itself changes identity", () => {
    const listeners = new Set<() => void>();
    const snapshot = Object.freeze({ queuedCount: 3 });
    let subscribes = 0;

    /**
     * The one subscribe both renders reach, counting how often it is handed to
     * React.
     *
     * Waking a listener is not the point here, so this stays a plain `Set`.
     */
    function subscribeOnce(listener: () => void): () => void {
      subscribes += 1;
      listeners.add(listener);

      return () => listeners.delete(listener);
    }

    function getSnapshot(): { readonly queuedCount: number } {
      return snapshot;
    }

    /** A caller whose `subscribe` is a fresh arrow on every render. */
    function Churning({ tick }: { readonly tick: number }): ReactElement {
      const source = {
        subscribe: (listener: () => void) => subscribeOnce(listener),
        getSnapshot,
      };

      return (
        <span data-testid="churn" data-tick={String(tick)}>
          {String(useSessionView(source).queuedCount)}
        </span>
      );
    }

    const { rerender } = render(<Churning tick={0} />);

    expect(subscribes).toBe(1);

    rerender(<Churning tick={1} />);
    rerender(<Churning tick={2} />);

    // Pinned because it is the documented contract rather than a happy accident:
    // this hook passes `source.subscribe` straight through, with no memo layer of
    // its own, so a caller that rebuilds the function pays a re-subscription per
    // render. The methods must be stable; the object carrying them need not be.
    expect(subscribes).toBe(3);
    expect(screen.getByTestId("churn").textContent).toBe("3");
  });
});

/** A bag with nothing known yet, as a shell that has not heard back builds it. */
const NOTHING_KNOWN: SessionFacts = {};

describe("SessionFacts", () => {
  it("accepts a bag with every key omitted", () => {
    expect(Object.keys(NOTHING_KNOWN)).toEqual([]);
    expect("pendingApprovals" in NOTHING_KNOWN).toBe(false);
    expect("queuedCount" in NOTHING_KNOWN).toBe(false);
    expect("subagents" in NOTHING_KNOWN).toBe(false);
  });

  it("keeps an answered zero distinct from an absent count", () => {
    const answered: SessionFacts = { queuedCount: 0 };

    // Zero is the engine saying nothing is waiting. It survives the spread
    // unchanged, because the shell only omits the key when it has no answer --
    // and "nothing waiting" is an answer.
    expect("queuedCount" in answered).toBe(true);
    expect(answered.queuedCount).toBe(0);
    expect(Object.keys(answered)).toEqual(["queuedCount"]);
    expect(Object.keys(NOTHING_KNOWN)).toEqual([]);
  });

  it("keeps an empty set distinct from an absent one, per key", () => {
    const approvalsKnown: SessionFacts = { pendingApprovals: [] };
    const subagentsKnown: SessionFacts = { subagents: [] };

    // Empty is the engine reporting no rows. Absent is the shell not having
    // asked yet, and the two bags below are two different statements -- the point
    // of keeping them apart is that the distinction survives even if today's
    // components happen to draw the same nothing for both.
    expect(approvalsKnown.pendingApprovals).toEqual([]);
    expect(Object.keys(approvalsKnown)).toEqual(["pendingApprovals"]);
    expect(Object.keys(subagentsKnown)).toEqual(["subagents"]);
    expect(Object.keys(NOTHING_KNOWN)).toEqual([]);
  });

  it("lets each key be supplied on its own", () => {
    const known = {
      approvals: true,
      queue: false,
      subagents: false,
    };

    // The spread a shell performs: one key per known answer, nothing for the
    // rest. This is the shape assertion -- what the page receives holds exactly
    // the answers the shell had.
    const facts: SessionFacts = {
      ...(known.approvals ? { pendingApprovals: [] } : {}),
      ...(known.queue ? { queuedCount: 3 } : {}),
      ...(known.subagents ? { subagents: [] } : {}),
    };

    expect(Object.keys(facts)).toEqual(["pendingApprovals"]);
    expect("queuedCount" in facts).toBe(false);
    expect("subagents" in facts).toBe(false);
  });

  it("carries all three when all three are known", () => {
    const facts: SessionFacts = { pendingApprovals: [], queuedCount: 1, subagents: [] };

    expect(Object.keys(facts).sort()).toEqual(["pendingApprovals", "queuedCount", "subagents"]);
    expect(facts.queuedCount).toBe(1);
  });
});
