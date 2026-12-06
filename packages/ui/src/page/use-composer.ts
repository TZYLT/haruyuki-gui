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
  /**
   * The engine's answer for how many turns it is holding for this conversation.
   *
   * This is the terminal for the queued notice, and it is the notice's own
   * subject rather than a proxy: the sentence claims the engine is holding this
   * message, and the queue is the engine's statement about exactly that. A
   * failure block is not a substitute -- it is content about one run, and a page
   * cannot tell one run's ending from another's, so reading it as "the turn my
   * send started ended" is the cross-turn confusion this state machine exists to
   * avoid.
   */
  readonly queueObserved: (conversationId: string | null, count: number) => void;
  /**
   * The engine reported that the round this send started died before any text.
   *
   * The queued notice claims the engine is holding this message and this round is
   * about to start. That claim has a second ending besides the queue emptying: the
   * round the acknowledgement promised started at once and failed on the provider,
   * leaving one error block and no text. The sentence is false then, and the
   * failure is the only thing that says so.
   *
   * Named apart from a failed send on purpose: `send`'s failure is a message the
   * engine never took, and this one is a round the engine took and then lost.
   *
   * Only this send's own round counts, and the caller cannot say which round an
   * error block belongs to either. So this reads the two facts that can settle it:
   * the conversation must be the one the notice belongs to, and the engine must
   * never have reported holding the message. A message the engine reports holding
   * has not started, so the failure is some other turn's; that send still ends on
   * the queue emptying, as before.
   */
  readonly roundFailed: (conversationId: string | null) => void;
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
  /**
   * The conversation this composer is bound to, or `null` before one is known.
   *
   * The queued notice is about one conversation's queue, and a page can be
   * switched to another conversation while that notice is showing. Without the
   * binding the notice could be cleared by an ending in a conversation the
   * reader is looking at now, or kept while describing one they left; both
   * would be a statement about a turn nobody is watching.
   *
   * Optional so a caller that cannot name a conversation still drives every
   * other transition. `null` is "this host cannot say", and a send made then is
   * never matched against a count -- an unmatched count is not evidence, and
   * clearing on one would withdraw a notice on somebody else's queue.
   */
  readonly conversationId?: string | null;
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

  /**
   * The conversation whose queue the send now in flight is watching.
   *
   * Set when a send starts rather than when its acknowledgement lands. The two
   * are not the same instant: the engine can publish the queue entry and drain
   * it again before the reply to the send that caused it arrives, and a watch
   * opened at the acknowledgement would miss that whole episode, leaving the
   * notice with nothing left that could withdraw it. Opening it at the send means
   * every reading in between is one this notice gets to see.
   *
   * `null` means no send is being watched -- either none is in flight, or this
   * host cannot name a conversation, in which case no count can ever be matched
   * to it.
   */
  const watchIn = useRef<string | null>(null);

  /**
   * Whether the queued notice is the notice on screen right now.
   *
   * Kept apart from {@link watchIn} rather than encoded as "the id is null",
   * because a notice in a conversation this host cannot name is a real notice:
   * collapsing the two would make "no notice" and "a notice I cannot place" the
   * same state, and the second is the one that must not be cleared by a count
   * belonging to somebody else.
   */
  const noticeShows = useRef(false);

  /**
   * Whether this conversation's queue has been seen holding something.
   *
   * The notice is withdrawn on the queue *emptying*, not on it merely being
   * empty. The two are different facts and only one is evidence: a zero read
   * before the engine has published the entry the acknowledgement promised is a
   * stale reading, not a statement that the message left. Waiting for a positive
   * count first makes the transition a change the engine reported rather than an
   * absence the page inferred.
   */
  const queueHeld = useRef(false);

  /**
   * Whether the queue has already been seen to hold and then empty for this send.
   *
   * Read once, at the acknowledgement. A queue that filled and drained while the
   * send was still in flight has nothing left to wait for, so the notice is not
   * raised for it at all: the sentence would be false the instant it appeared,
   * and the page must not draw a line it already knows how to withdraw.
   */
  const queueSettled = useRef(false);

  /**
   * Whether this send's round has already been reported lost.
   *
   * Separate from the notice for the same reason {@link queueSettled} is: the
   * acknowledgement and the failure are two frames with no order between them. A
   * failure that lands first must still stop the notice from being raised, or the
   * page would draw a promise about a round that ended before the promise existed.
   */
  const roundLost = useRef(false);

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
      noticeShows.current = false;
      watchIn.current = options.conversationId ?? null;
      queueHeld.current = false;
      queueSettled.current = false;
      roundLost.current = false;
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
        watchIn.current = null;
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
        if (outcome.kind === "queued") {
          queueHeld.current = false;

          // A queue that filled and drained while the reply was in flight has
          // already ended this notice; raising it would be showing a line that is
          // false at the instant it appears. A round already reported lost is the
          // same case one frame earlier: the notice would promise a round that
          // has ended.
          if (!queueSettled.current && !roundLost.current) {
            noticeShows.current = true;
            setNotice("queued");
          }
        }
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
      noticeShows.current = false;
      watchIn.current = null;
      queueHeld.current = false;
      roundLost.current = false;
      setNotice("stopping");
    } catch (thrown: unknown) {
      setError(reasonOf(thrown));
    } finally {
      stopping.current = false;
    }
  }, [options]);

  /**
   * Record the engine's queue count and withdraw the notice it falsifies.
   *
   * The sentence says the engine is holding this message. When the count for the
   * conversation the send went to has been seen above zero and is now zero, the
   * engine holds nothing there, so the sentence is false -- no matter how the
   * message left, whether it started running, failed before its first token, or
   * was dropped. That is why the queue is this notice's terminal: a failure block
   * is content about one run, and the page holds no per-turn id that would say
   * whose ending it is looking at, so clearing on one would also clear the notice
   * of a message that is still waiting.
   *
   * Only the conversation the send went to is read. A page can be switched to
   * another conversation while a notice is showing, and a count for the one now
   * on screen is an answer about a queue this notice is not about; reading it
   * would withdraw the notice on a change of subject, which is not an ending.
   *
   * A count of zero arriving before any positive one also leaves the notice
   * alone, and so does a host that never supplies a count. An absence the page
   * inferred is not a departure the engine reported, and a notice left standing
   * is a stale line rather than a false statement about somebody else's turn.
   */
  const queueObserved = useCallback((conversationId: string | null, count: number): void => {
    if (watchIn.current === null) return;
    if (conversationId !== watchIn.current) return;

    if (count > 0) {
      queueHeld.current = true;
      queueSettled.current = false;

      return;
    }

    if (!queueHeld.current) return;

    queueHeld.current = false;
    queueSettled.current = true;

    if (!noticeShows.current) return;

    noticeShows.current = false;
    watchIn.current = null;
    setNotice((current) => (current === "queued" ? null : current));
  }, []);

  /**
   * Withdraw the queued notice when its own round failed before any text.
   *
   * The failure blocks the page can see carry no turn identity, so this is the
   * narrowest rule the evidence supports rather than a general "an error
   * appeared" rule -- that one would withdraw the notice of a message the engine
   * is still holding.
   *
   * Two facts narrow it. The conversation must be the one the notice belongs to:
   * a page can be switched while a notice shows, and a failure in the page now on
   * screen is a statement about another conversation's round. And the engine must
   * never have reported holding this message: a message it reports holding has not
   * started yet, so a round that ended in failure cannot be its own. A send whose
   * message was seen queued keeps the queue as its only terminal, exactly as it
   * had before.
   *
   * What is left is the case the sentence was wrong about: acknowledged `queued`,
   * never reported held, and the round failed with no text. There is nothing the
   * reader is still waiting for, so the line promising a round must go.
   */
  const roundFailed = useCallback((conversationId: string | null): void => {
    if (watchIn.current === null) return;
    if (conversationId !== watchIn.current) return;
    if (queueHeld.current) return;

    // Recorded before the notice check: the acknowledgement can land after the
    // failure frame, because a frame is not queued behind the reply to the send
    // that caused it. Without this the ack would raise a notice for a round that
    // has already ended, and nothing would be left to withdraw it.
    roundLost.current = true;

    if (!noticeShows.current) return;

    noticeShows.current = false;
    watchIn.current = null;
    setNotice((current) => (current === "queued" ? null : current));
  }, []);

  return {
    state,
    error,
    notice,
    failedText,
    send,
    stop,
    queueObserved,
    roundFailed,
    dismiss() {
      setError(null);
      noticeShows.current = false;
      watchIn.current = null;
      queueHeld.current = false;
      roundLost.current = false;
      setNotice(null);
      setFailedText(null);
    },
    turnStarted() {
      noticeShows.current = false;
      watchIn.current = null;
      queueHeld.current = false;
      roundLost.current = false;
      setNotice(null);
      // A new turn has not been asked to stop yet, whatever the last one did.
      askedToStop.current = false;
      enter("streaming");
    },
    turnEnded() {
      // Read once: the latch is about the turn that is ending now, and every
      // decision below belongs to that same answer.
      const asked = askedToStop.current;

      // "stopping" expires with the turn: it says an abort was asked for and the
      // answer may still arrive, and once the turn has ended there is nothing
      // left to arrive. The composer's hint prefers a notice over the state -- so
      // leaving the notice here kept the "still answering" sentence on screen
      // over a turn that had stopped, and the "stopped" sentence the state owns
      // could never be reached. Handing the hint back to the state is the fix,
      // not a second sentence: `null` reaches the page's own wording for the
      // state, which is the same fact.
      //
      // The "queued" notice is deliberately not cleared here, and neither is the
      // approval wait. This transition is the end of a turn that grew text, and a
      // queued notice is only showing because its turn never did -- it never
      // started, or the engine dropped it. An ending seen here therefore
      // describes some *other* turn, so withdrawing the notice on it is the
      // cross-turn confusion this state machine exists to avoid. The notice has
      // its own terminal, which is evidence about the queue it was raised for;
      // the approval wait is the run's, and a caller can raise it while a turn is
      // still open.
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
      noticeShows.current = false;
      watchIn.current = null;
      queueHeld.current = false;
      roundLost.current = false;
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
