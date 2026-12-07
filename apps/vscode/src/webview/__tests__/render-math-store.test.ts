/**
 * The webview's formula switch: one reading in, one ask out.
 *
 * Three claims, each a way this can look finished while being wrong:
 *
 * - a document that has heard nothing draws the shared default and says it is not
 *   a choice the reader made (`known: false`);
 * - a reading the host publishes is adopted without being echoed back;
 * - a click asks the host and does not move the switch, because the value drawn
 *   is the one the host read back -- and a refused write must not look accepted.
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_RENDER_MATH } from "@haruyuki/ui";

import { createRenderMathStore, INITIAL_RENDER_MATH } from "../render-math-store.js";

/** One store over a recorded channel. */
function createSession(): {
  readonly store: ReturnType<typeof createRenderMathStore>;
  readonly posted: Record<string, unknown>[];
} {
  const posted: Record<string, unknown>[] = [];
  const store = createRenderMathStore((message) => {
    posted.push(message as unknown as Record<string, unknown>);
  });

  return { store, posted };
}

describe("the initial reading", () => {
  it("is the shared default, stated as unknown", () => {
    expect(INITIAL_RENDER_MATH).toEqual({
      render: DEFAULT_RENDER_MATH,
      known: false,
      failure: null,
    });

    const { store } = createSession();

    expect(store.getSnapshot()).toBe(INITIAL_RENDER_MATH);
  });

  it("is one object between reads, which is what the React hook compares", () => {
    const { store } = createSession();

    expect(store.getSnapshot()).toBe(store.getSnapshot());
  });
});

describe("adopting a host reading", () => {
  it("replaces the reading and wakes each listener once", () => {
    const { store, posted } = createSession();
    const seen: unknown[] = [];

    store.subscribe((reading) => seen.push(reading));
    store.adopt({ render: false, known: true, failure: null });

    expect(store.getSnapshot()).toEqual({ render: false, known: true, failure: null });
    expect(seen).toEqual([{ render: false, known: true, failure: null }]);
    // A reading the host sent is never echoed: it did not come from a click.
    expect(posted).toEqual([]);
  });

  it("leaves the reading asleep when the host states the same one", () => {
    const { store } = createSession();
    let woken = 0;

    store.subscribe(() => {
      woken += 1;
    });
    store.adopt(store.getSnapshot());

    expect(woken).toBe(0);
  });

  it("carries the host's refusal sentence beside the value it kept", () => {
    const { store } = createSession();

    store.adopt({
      render: true,
      known: true,
      failure: "Your formula rendering setting could not be saved.",
    });

    expect(store.getSnapshot().failure).toBe("Your formula rendering setting could not be saved.");
    expect(store.getSnapshot().render).toBe(true);
  });

  it("forgets a listener that asked to be removed", () => {
    const { store } = createSession();
    let woken = 0;
    const stop = store.subscribe(() => {
      woken += 1;
    });

    stop();
    stop();
    store.adopt({ render: false, known: true, failure: null });

    expect(woken).toBe(0);
  });
});

describe("asking for a change", () => {
  it("posts the requested state and does not move the switch", () => {
    const { store, posted } = createSession();
    const before = store.getSnapshot();

    store.choose(false);

    expect(posted).toEqual([{ kind: "display.prefs.set", renderMath: false }]);
    // The host has not answered yet, so the page keeps drawing what it was told:
    // an optimistic switch would report a change the store may refuse.
    expect(store.getSnapshot()).toBe(before);
    expect(store.getSnapshot().render).toBe(DEFAULT_RENDER_MATH);
  });

  it("asks the host to state the settled preference", () => {
    const { store, posted } = createSession();

    store.request();

    expect(posted).toEqual([{ kind: "display.prefs.request" }]);
  });
});
