// @vitest-environment jsdom
/**
 * The composer's state machine, driven without a page.
 *
 * The three states that matter are the ones a reader notices: an answer in
 * progress, a turn they stopped, and a message that did not leave. Each case
 * here fails if its transition is removed.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../i18n/index.js";

import { Composer } from "./composer/index.js";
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

  it("clears the stop request's notice when the turn it asked about ends", () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
    });

    act(() => {
      probe.current().turnStarted();
      probe.current().stop();
    });

    // The abort has been asked for and the turn is still unwinding, so this is
    // the one moment the request's own notice is the true sentence.
    expect(probe.current().notice).toBe("stopping");

    act(() => {
      probe.current().turnEnded();
    });

    // The composer's hint prefers a notice over the state, so a notice left
    // here hides the stopped state's sentence and the box keeps saying the turn
    // is still answering. `null` hands the hint back to the state; "stopped"
    // maps to the same sentence. What must not survive is the request's code.
    expect(probe.current().state).toBe("stopped");
    expect(probe.current().notice).not.toBe("stopping");
    expect(probe.current().notice === null || probe.current().notice === "stopped").toBe(true);
  });

  it("ends an ordinary turn at idle with no notice to explain it", () => {
    const stop = vi.fn();
    const probe = mount({ send: () => Promise.resolve({ kind: "accepted" }), stop });

    act(() => {
      probe.current().turnStarted();
    });
    act(() => {
      probe.current().turnEnded();
    });

    // Nothing was interrupted, so nothing may say it was, and no notice may
    // stand in the hint's way either.
    expect(stop).not.toHaveBeenCalled();
    expect(probe.current().state).toBe("idle");
    expect(probe.current().notice).toBeNull();
  });

  it("keeps an abort that failed visible when the turn ends anyway", () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => {
        throw new Error("the channel closed");
      },
    });

    act(() => {
      probe.current().turnStarted();
    });
    act(() => {
      probe.current().stop();
    });

    // The abort did not leave, so the request's notice was never set: the
    // failure is the fact, in the engine's own words.
    expect(probe.current().error).toBe("the channel closed");
    expect(probe.current().notice).toBeNull();

    act(() => {
      probe.current().turnEnded();
    });

    // The turn ended after the reader asked, so the state says stopped. The
    // failure is still the sentence with priority, and it stays: dropping it in
    // favour of "stopped" would hide that the abort never reached the engine.
    expect(probe.current().state).toBe("stopped");
    expect(probe.current().error).toBe("the channel closed");
    expect(probe.current().notice).toBeNull();
  });

  it("keeps a second press on stop from changing what the reader is told", () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
    });

    act(() => {
      probe.current().turnStarted();
    });
    act(() => {
      probe.current().stop();
      probe.current().stop();
    });

    // A second click is the same intent, not a second state: still streaming,
    // still the same notice, and no failure invented by the repeat.
    expect(probe.current().state).toBe("streaming");
    expect(probe.current().notice).toBe("stopping");
    expect(probe.current().error).toBeNull();

    act(() => {
      probe.current().turnEnded();
    });

    expect(probe.current().state).toBe("stopped");
    expect(probe.current().notice).toBeNull();

    // A closing frame that repeats is not a second ending.
    act(() => {
      probe.current().turnEnded();
    });

    expect(probe.current().state).toBe("stopped");
    expect(probe.current().notice).toBeNull();
  });

  it("clears the last turn's stop when the next one starts", () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
    });

    act(() => {
      probe.current().turnStarted();
    });
    act(() => {
      probe.current().stop();
    });
    act(() => {
      probe.current().turnEnded();
    });

    expect(probe.current().state).toBe("stopped");

    act(() => {
      probe.current().turnStarted();
    });

    // One turn's answer to "was this stopped" does not describe the next turn.
    expect(probe.current().state).toBe("streaming");
    expect(probe.current().notice).toBeNull();
  });

  it("leaves an approval wait alone when an ordinary turn ends", () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
    });

    act(() => {
      probe.current().turnStarted();
      probe.current().awaitingApproval();
    });

    act(() => {
      probe.current().turnEnded();
    });

    // Clearing the stop request must not touch a notice it never set: the
    // approval wait has its own transition and its own lifetime.
    expect(probe.current().notice).toBe("awaiting-approval");
  });

  it("does not clear a notice the stop request did not set", () => {
    const probe = mount({
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
    });

    act(() => {
      probe.current().turnStarted();
      probe.current().stop();
      // A run that stopped to wait on an approval outlives the abort request.
      probe.current().awaitingApproval();
    });

    expect(probe.current().notice).toBe("awaiting-approval");

    act(() => {
      probe.current().turnEnded();
    });

    expect(probe.current().state).toBe("stopped");
    expect(probe.current().notice).toBe("awaiting-approval");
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

  it("does not let a late acknowledgement undo a turn the engine already started", async () => {
    // The turn's first frame and the reply to the send travel on different paths,
    // and the frame can arrive while the reply is still in flight. The reply is
    // then older news than the state it lands on: writing "idle" over a running
    // turn takes the stop button away and unlocks the box while the answer is
    // still arriving, and the next Enter starts a second turn.
    let acknowledge: (outcome: SendOutcome) => void = () => undefined;
    let answered: Promise<boolean> = Promise.resolve(false);
    const send = vi.fn(
      () =>
        new Promise<SendOutcome>((resolve) => {
          acknowledge = resolve;
        }),
    );
    const seen: Array<ReturnType<typeof useComposerState>> = [];

    function Probe() {
      const composer = useComposerState({ send, stop: () => undefined });

      seen.push(composer);

      return (
        <LocaleProvider locale="en">
          <Composer
            value="hello"
            onChange={() => undefined}
            onSend={() => {
              answered = composer.send("hello");
            }}
            onStop={composer.stop}
            state={composer.state}
          />
        </LocaleProvider>
      );
    }

    const current = (): ReturnType<typeof useComposerState> => {
      const last = seen.at(-1);

      if (last === undefined) throw new Error("the probe never mounted");

      return last;
    };

    render(<Probe />);
    fireEvent.click(screen.getByTestId("composer-send"));

    expect(current().state).toBe("sending");

    act(() => {
      current().turnStarted();
    });

    expect(current().state).toBe("streaming");
    // The turn is running, so the control that can stop it is the one on screen.
    expect(screen.getByTestId("composer-stop")).toBeTruthy();
    expect(screen.queryByTestId("composer-send")).toBeNull();

    // A second Enter while the turn runs is the same intent twice: the guard is
    // the state, not the button a keystroke can outrun.
    await expect(current().send("again")).resolves.toBe(false);

    await act(async () => {
      acknowledge({ kind: "accepted" });
      await answered;
    });

    expect(current().state).toBe("streaming");
    expect(screen.getByTestId("composer-stop")).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("settles when the turn ends before the send is acknowledged", async () => {
    // A closing frame can arrive while the reply to the send is still in flight:
    // the turn it closes may have started and ended inside that window. Waiting
    // for the reply would leave the box in "sending" -- no stop button, no send
    // button, and a keyboard that goes nowhere if the reply never comes.
    let acknowledge: (outcome: SendOutcome) => void = () => undefined;
    let answered: Promise<boolean> = Promise.resolve(false);
    const probe = mount({
      send: () =>
        new Promise<SendOutcome>((resolve) => {
          acknowledge = resolve;
        }),
      stop: () => undefined,
    });

    act(() => {
      answered = probe.current().send("hello");
    });

    act(() => {
      probe.current().turnEnded();
    });

    // No turn is left in flight, and the composer says so before the reply does.
    expect(probe.current().state).toBe("idle");

    await act(async () => {
      acknowledge({ kind: "accepted" });
      await answered;
    });

    // The reply is older news and must not resurrect the state it started.
    expect(probe.current().state).toBe("idle");
  });

  it("keeps a turn that ended while sending stopped when the reply arrives late", async () => {
    // The reader asked to stop before the acknowledgement came back; the turn's
    // ending is what decides the word, and the late reply may not overwrite it
    // with the idle it started from.
    let acknowledge: (outcome: SendOutcome) => void = () => undefined;
    let answered: Promise<boolean> = Promise.resolve(false);
    const probe = mount({
      send: () =>
        new Promise<SendOutcome>((resolve) => {
          acknowledge = resolve;
        }),
      stop: () => undefined,
    });

    act(() => {
      answered = probe.current().send("hello");
    });
    act(() => {
      probe.current().stop();
    });
    act(() => {
      probe.current().turnEnded();
    });

    expect(probe.current().state).toBe("stopped");

    await act(async () => {
      acknowledge({ kind: "accepted" });
      await answered;
    });

    expect(probe.current().state).toBe("stopped");
  });
});
