// @vitest-environment jsdom
/**
 * The composer's state machine, driven without a page.
 *
 * The three states that matter are the ones a reader notices: an answer in
 * progress, a turn they stopped, and a message that did not leave. Each case
 * here fails if its transition is removed.
 */

import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  useComposerState,
  type SendOutcome,
  type UseComposerStateOptions,
} from "./use-composer.js";

/** Mount the hook through a minimal component and return its latest value. */
function mount(options: UseComposerStateOptions): {
  readonly current: () => ReturnType<typeof useComposerState>;
  readonly unmount: () => void;
} {
  const seen: Array<ReturnType<typeof useComposerState>> = [];

  function Probe(): null {
    seen.push(useComposerState(options));

    return null;
  }

  const { unmount } = render(<Probe />);

  return {
    current: () => {
      const last = seen.at(-1);

      if (last === undefined) throw new Error("the probe never mounted");

      return last;
    },
    unmount,
  };
}

describe("useComposerState", () => {
  it("moves to sending, then back to idle once the engine took the message", async () => {
    const probe = mount({
      send: () => Promise.resolve<SendOutcome>({ kind: "accepted" }),
      stop: () => undefined,
    });

    await act(async () => {
      await probe.current().send("hello");
    });

    // Not streaming: the turn starting is a separate fact, reported by the
    // engine. A message it accepted and then never ran must not offer "stop".
    expect(probe.current().state).toBe("idle");
    expect(probe.current().error).toBeNull();
  });

  it("reports a failure in the engine's own words and keeps the text", async () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "failed", reason: "the channel closed" }),
      stop: () => undefined,
    });

    await act(async () => {
      await probe.current().send("please retry");
    });

    expect(probe.current().state).toBe("idle");
    expect(probe.current().error).toBe("the channel closed");
    // The retry does not depend on the box still holding the text.
    expect(probe.current().failedText).toBe("please retry");
  });

  it("treats a thrown send as a failure rather than a success", async () => {
    const probe = mount({
      send: () => Promise.reject(new Error("ipc refused")),
      stop: () => undefined,
    });

    await act(async () => {
      await probe.current().send("hello");
    });

    expect(probe.current().error).toBe("ipc refused");
    expect(probe.current().failedText).toBe("hello");
  });

  it("says a queued message is queued, and still counts it as sent", async () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "queued" }),
      stop: () => undefined,
    });

    let accepted = false;

    await act(async () => {
      accepted = await probe.current().send("later");
    });

    expect(accepted).toBe(true);
    expect(probe.current().notice).toBe("queued");
  });

  it("does not call an ordinary finished turn stopped", async () => {
    const stop = vi.fn();
    const probe = mount({ send: () => Promise.resolve({ kind: "accepted" }), stop });

    act(() => {
      probe.current().turnStarted();
    });

    // The reader let this one run to the end: nothing was interrupted, so the
    // page must not say it was. The word sends the reader looking for a click
    // they never made, and hides whether the answer finished normally.
    act(() => {
      probe.current().turnEnded();
    });

    expect(stop).not.toHaveBeenCalled();
    expect(probe.current().state).toBe("idle");
    expect(probe.current().notice).not.toBe("stopped");
  });

  it("marks the state stopped only when the turn actually ended", async () => {
    const stop = vi.fn();
    const probe = mount({ send: () => Promise.resolve({ kind: "accepted" }), stop });

    act(() => {
      probe.current().turnStarted();
    });
    expect(probe.current().state).toBe("streaming");

    act(() => {
      probe.current().stop();
    });

    // The request is sent, but the answer is still arriving: telling the reader
    // "stopped" now would be a lie they can watch happen.
    expect(stop).toHaveBeenCalledTimes(1);
    expect(probe.current().state).toBe("streaming");

    act(() => {
      probe.current().turnEnded();
    });

    expect(probe.current().state).toBe("stopped");
  });

  it("sends one abort per press", () => {
    const stop = vi.fn();
    const probe = mount({ send: () => Promise.resolve({ kind: "accepted" }), stop });

    act(() => {
      probe.current().stop();
      probe.current().stop();
    });

    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("does not send twice for a second press while in flight", async () => {
    const send = vi.fn(() => Promise.resolve<SendOutcome>({ kind: "accepted" }));
    const probe = mount({ send, stop: () => undefined });

    await act(async () => {
      probe.current().turnStarted();
      // The box is disabled in this state; this is the guard behind it.
      const accepted = await probe.current().send("second");

      expect(accepted).toBe(false);
    });

    expect(send).not.toHaveBeenCalled();
  });

  it("does not call a closing frame a stopped turn", () => {
    // A turn ending on its own is the ordinary case, not a stop. Telling the
    // reader "this turn was stopped" after every answer would train them to
    // ignore the one notice that matters.
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
    });

    act(() => {
      probe.current().turnEnded();
    });

    expect(probe.current().state).not.toBe("stopped");
  });

  it("surfaces an approval wait without pretending it failed", () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
    });

    act(() => {
      probe.current().turnStarted();
      probe.current().awaitingApproval();
    });

    expect(probe.current().notice).toBe("awaiting-approval");
    expect(probe.current().error).toBeNull();
  });

  it("lets the reader dismiss a failure", async () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "failed", reason: "nope" }),
      stop: () => undefined,
    });

    await act(async () => {
      await probe.current().send("x");
    });

    act(() => {
      probe.current().dismiss();
    });

    expect(probe.current().error).toBeNull();
    expect(probe.current().failedText).toBeNull();
  });
});
