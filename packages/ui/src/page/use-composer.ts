/**
 * The composer's state machine: what a turn is doing right now.
 *
 * Why this is a hook and not part of the page
 *   Two shells drive it with two different transports, and the states a reader
 *   sees must be identical in both: sending, answering, stopped, failed. A page
 *   that owned the transitions would need a second copy of them in the panel and
 *   the copies would drift on the first fix.
 *
 * Why the notices are codes rather than sentences
 *   This package translates its own strings, and a hook that returned English
 *   would be a second place the wording lives. The page maps a code to a key it
 *   already owns, so the sentence exists once.
 *
 * Why "stopped" is decided by the turn's end and not by the abort's reply
 *   An abort is answered before the engine has finished unwinding: the reply
 *   arrives, and the turn may still emit usage or a closing row afterwards. A
 *   reader who is told "stopped" and then sees text keep arriving has been lied
 *   to, so the state changes when the turn ends, and the button simply says the
 *   request was sent in the meantime. The request's own notice is cleared at
 *   that same moment: the composer shows a notice in preference to the state, so
 *   a notice left behind would keep saying the turn was still answering over a
 *   turn that had already stopped.
 *
 * Why a failed send keeps the text
 *   The draft is the page's, this module only reports what happened. The hook
 *   hands the failed text back so a retry does not depend on the box still
 *   holding it.
 */

import { useCallback, useRef, useState } from "react";

import type { ComposerState } from "./composer/index.js";

/** A notice the composer can show that is not a failure. */
export type ComposerNotice = "queued" | "stopped" | "stopping" | "awaiting-approval";

/** What the page renders from. */
export interface ComposerController {
  /** What the composer is doing. */
  readonly state: ComposerState;
  /** The engine's own words for the last failure, or `null`. */
  readonly error: string | null;
  /** A notice that is not a failure, or `null`. The page owns the wording. */
  readonly notice: ComposerNotice | null;
  /** The last text that failed to send, so a retry can re-send it unchanged. */
  readonly failedText: string | null;
  /** Send one message. Resolves to whether it left. */
  readonly send: (text: string) => Promise<boolean>;
  /** Ask the engine to stop the running turn. */
  readonly stop: () => void;
  /** Forget a failure or a notice. */
  readonly dismiss: () => void;
  /** The engine reported that a turn started. */
  readonly turnStarted: () => void;
  /** The engine reported that the turn ended, for any reason. */
  readonly turnEnded: () => void;
  /** The engine reported a run waiting on an approval it has no card for yet. */
  readonly awaitingApproval: () => void;
}

/** How a caller's send attempt ended, from the engine's point of view. */
export type SendOutcome =
  | { readonly kind: "accepted"; readonly retainDraft?: boolean }
  /**
   * The engine took it but will run it later.
   *
   * The draft is still cleared: the engine owns the text now, and keeping it
   * would let the same sentence be sent twice.
   */
  | { readonly kind: "queued"; readonly retainDraft?: boolean }
  | { readonly kind: "failed"; readonly reason: string };

/** Props of {@link useComposerState}. */
export interface UseComposerStateOptions {
  /** The transport's send. A throw is treated as a failure, never as success. */
  readonly send: (text: string) => Promise<SendOutcome>;
  /** The transport's abort. A throw is reported, not swallowed. */
  readonly stop: () => void;
}

/**
 * Build the composer's state machine.
 *
 * @param options the two transport verbs
 * @returns the state, the notice and the transitions the page drives
 */
export function useComposerState(options: UseComposerStateOptions): ComposerController {
  const [state, setState] = useState<ComposerState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ComposerNotice | null>(null);
  const [failedText, setFailedText] = useState<string | null>(null);

  /**
   * Whether an abort is already in flight.
   *
   * A ref rather than state: the flag is read and written in the same tick as
   * the click, and a state update would not have been flushed when the second
   * click arrives.
   */
  const stopping = useRef(false);

  /**
   * Whether the reader asked to stop the turn that is now running.
   *
   * Cleared when a new turn starts, because the answer to "was this turn
   * stopped by the reader" is about one turn. An ordinary turn that runs to its
   * own end must not be reported as stopped: that word tells the reader their
   * click was the reason the text stopped arriving, and a turn they let finish
   * was not.
   */
  const askedToStop = useRef(false);

  /**
   * The state as of the current render, read through a ref as well.
   *
   * The double-send guard compares against this rather than against the state
   * captured by `useCallback`: two transitions can happen in one React batch
   * (a turn starting and a keystroke landing in the same tick), and the closure
   * would still hold the previous value and let the second send through.
   */
  const phase = useRef<ComposerState>("idle");

  /** Move the state and the ref together, so the two cannot disagree. */
  const enter = useCallback((next: ComposerState): void => {
    phase.current = next;
    setState(next);
  }, []);

  const send = useCallback(
    async (text: string): Promise<boolean> => {
      // A second Enter while the first is in flight is the same intent twice, not
      // two messages. The box is already disabled; this covers the frame between
      // the keystroke and the state update. The value is read once into a local so
      // the compiler's narrowing describes this test rather than what the ref may
      // hold after the send: `enter` moves it behind a callback, and a turn frame
      // can move it while the reply is in flight.
      const startingPhase = phase.current;

      if (startingPhase === "sending" || startingPhase === "streaming") return false;

      enter("sending");
      setError(null);
      setNotice(null);
      setFailedText(null);

      let outcome: SendOutcome;

      try {
        outcome = await options.send(text);
      } catch (thrown: unknown) {
        outcome = { kind: "failed", reason: reasonOf(thrown) };
      }

      if (outcome.kind === "failed") {
        // The failure is always reported -- it is a fact about the send, not
        // about the turn -- but only the `sending` this call started is this
        // call's to end. A turn frame that arrived while the reply was in flight
        // has already published a newer state, and the reply may not overwrite
        // it with the idle it started from.
        if (phase.current === "sending") enter("idle");
        setError(outcome.reason);
        setFailedText(text);

        return false;
      }

      // Back to idle, not to streaming: the turn starting is the engine's fact,
      // reported through `turnStarted`. A send it accepted and then never ran is
      // not an answer in progress, and the button would offer "stop" for nothing.
      //
      // Only while this call still owns the state: `turnStarted` can arrive
      // before the acknowledgement, because a frame is not queued behind the
      // reply to the send that caused it. Clearing "streaming" then would drop
      // the stop button and unlock the box while the turn is still running, and
      // the "queued" notice would claim the message is waiting while it runs.
      if (phase.current === "sending") {
        if (outcome.kind === "queued") setNotice("queued");
        enter("idle");
      }

      return true;
    },
    [enter, options],
  );

  const stop = useCallback((): void => {
    if (stopping.current) return;

    stopping.current = true;

    // Latched for the turn, not for the call: the answer arriving afterwards is
    // the thing that has to know a stop was asked for. `stopping.current` cannot
    // carry that -- it is cleared when this call returns, which is long before
    // the turn ends.
    askedToStop.current = true;

    try {
      options.stop();
      setNotice("stopping");
    } catch (thrown: unknown) {
      setError(reasonOf(thrown));
    } finally {
      stopping.current = false;
    }
  }, [options]);

  return {
    state,
    error,
    notice,
    failedText,
    send,
    stop,
    dismiss() {
      setError(null);
      setNotice(null);
      setFailedText(null);
    },
    turnStarted() {
      setNotice(null);
      // A new turn has not been asked to stop yet, whatever the last one did.
      askedToStop.current = false;
      enter("streaming");
    },
    turnEnded() {
      // Read once: the latch is about the turn that is ending now, and every
      // decision below belongs to that same answer.
      const asked = askedToStop.current;

      // The request expired with the turn. "stopping" says an abort was asked
      // for and the answer may still arrive; once the turn has ended there is
      // nothing left to arrive, and the composer's hint prefers a notice over
      // the state -- so leaving the notice here kept the "still answering"
      // sentence on screen over a turn that had stopped, and the "stopped"
      // sentence the state owns could never be reached. Handing the hint back
      // to the state is the fix, not a second sentence: `null` reaches the
      // page's own wording for the state, which is the same fact.
      //
      // Only the stop request is cleared. A queued or approval notice was not
      // about this abort, and this transition never decided those.
      if (asked) setNotice((current) => (current === "stopping" ? null : current));

      // Only a turn the reader actually asked to stop ends as "stopped". A turn
      // that ran to its own end is not a stop, and reporting one as a stop tells
      // the reader their click caused something it did not.
      //
      // `sending` is included because a turn can start and end while the reply to
      // the send that caused it is still in flight. That reply is older news and
      // is guarded the same way, so trusting it to end the state would leave the
      // box in `sending` -- no stop button, no send button -- until it lands, or
      // for good if it never does. There is no turn left to be sending to.
      if (phase.current === "streaming" || phase.current === "sending") {
        enter(asked ? "stopped" : "idle");
      }

      askedToStop.current = false;
    },
    awaitingApproval() {
      setNotice("awaiting-approval");
    },
  };
}

/**
 * The engine's or the platform's own words for a failure.
 *
 * @param thrown whatever was thrown
 * @returns a sentence a reader can act on
 */
function reasonOf(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.message;

  return String(thrown);
}
