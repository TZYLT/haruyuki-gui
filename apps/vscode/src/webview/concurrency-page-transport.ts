/**
 * The concurrent-work page's panel transport: one channel and the calls over it.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/concurrency` reaches everything
 * through one injected `ConcurrencyPageInjection`: two readings, the sentences
 * it draws, a removal verb, two refresh verbs and a read-only transcript read.
 * This module is that port inside a panel document. Each call posts one request
 * frame, waits for the answer that names it, and hands the page the host's
 * result -- or the host's sentence when the host could not answer. The two
 * readings additionally arrive as unsolicited updates, because the engine's
 * queue and run list move without anybody asking.
 *
 * ## Why late answers and foreign pairs are dropped
 *
 * Every call mints its own request id, and an answer for any other id is not
 * news about the action on screen. The pair stamp is the second half of the same
 * rule: an answer produced for a conversation the reader has left says nothing
 * about the one now shown, and the host drops those on its side too. A binding
 * change settles every call still waiting -- no answer for the previous pair
 * will ever be applied -- and bumps the generation the container keys the page
 * on, which is what makes the page read again under the pair the host confirmed
 * rather than keeping another conversation's rows.
 *
 * ## Why the subscription is installed by the first call
 *
 * The page reads on mount, and a child's effect runs before its parent's. A
 * subscription installed in the container's effect would therefore miss an
 * answer the host delivered in the same turn as the request. It is installed by
 * the first call instead, before that call posts, and released when the
 * container unmounts.
 *
 * ## Why a removal's reason is not in its answer
 *
 * The engine's receipt says only that a row left. The reason -- `dequeued` or
 * `cancelled` -- arrives as a departure frame, and the host forwards it when it
 * has one. So the disposition is looked up here at the moment the outcome is
 * built, and a removal whose departure has not arrived draws the page's neutral
 * sentence rather than a claim about who removed it.
 *
 * ## Why nothing is asked without a host
 *
 * A plain browser has no extension host behind it, so a request posted there
 * would wait on a host that does not exist. A call with no host settles as the
 * same stale failure an unbound panel gets, and the page draws its initial
 * state.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  ConcurrencyFailure,
  ConcurrencyPageInjection,
  QueueDisposition,
  QueueReading,
  QueueRemovalOutcome,
  SubagentReading,
  TranscriptReading,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import {
  CONCURRENCY_PAGE_ACTIONS,
  concurrencyPageRequest,
  readConcurrencyPageInbound,
  type ConcurrencyPageAction,
  type ConcurrencyPageBindingStamp,
  type ConcurrencyPageOutboundMessage,
  type ConcurrencyPageReadings,
  type ConcurrencyPageResult,
} from "./concurrency-page-messages.js";

/* ------------------------------------------------------------------------- */
/* The channel                                                               */
/* ------------------------------------------------------------------------- */

/** The panel channel this page needs: one send, one subscription. */
export interface ConcurrencyPageChannel {
  /** Hand one request to the extension host. */
  post(message: ConcurrencyPageOutboundMessage): void;
  /**
   * Listen for answers and updates.
   *
   * @param listener called once per message that reaches the document
   * @returns a function that stops the listening
   */
  subscribe(listener: (message: unknown) => void): () => void;
}

/**
 * The panel's own channel.
 *
 * A document without a host handle posts nothing and hears nothing, which is the
 * honest state for a plain browser. The bridge owns the handle, so this module
 * never calls `acquireVsCodeApi` itself.
 *
 * @returns the channel backed by the panel bridge
 */
export function createWebviewConcurrencyPageChannel(): ConcurrencyPageChannel {
  return {
    post(message: ConcurrencyPageOutboundMessage): void {
      webviewApi()?.postMessage(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      const onMessage = (event: MessageEvent): void => {
        listener(event.data);
      };

      globalThis.addEventListener?.("message", onMessage);

      return () => {
        globalThis.removeEventListener?.("message", onMessage);
      };
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The port the shared body injects                                          */
/* ------------------------------------------------------------------------- */

/** The two readings as this document holds them. */
const NOTHING_MEASURED: ConcurrencyPageReadings = {
  queue: { kind: "loading" },
  subagents: { kind: "loading" },
};

/** The sentence a page with no host behind it reports for every call. */
const NO_HOST: ConcurrencyFailure = {
  kind: "transport",
  message: "This document has no extension host to answer it.",
  engineText: null,
};

/** The sentence for a call the host stopped answering because the pair moved. */
const STALE: ConcurrencyFailure = {
  kind: "transport",
  message: "The conversation moved while the request was out.",
  engineText: null,
};

/**
 * How many unconsumed departures this document keeps.
 *
 * A reason is consumed by the removal outcome it belongs to; one left behind is
 * about a row another tab removed or one that started running. The window is
 * bounded so a long session cannot turn the table into a leak, and it is far
 * larger than the number of removals that can be in flight at once.
 */
const MAX_HELD_DEPARTURES = 64;

/** What one call is waiting for, so its answer can be routed by id. */
interface Waiting {
  readonly settle: (result: ConcurrencyPageResult) => void;
}

/** @param left one pair @param right another @returns whether they name the same pair */
function samePair(
  left: ConcurrencyPageBindingStamp | null,
  right: ConcurrencyPageBindingStamp | null,
): boolean {
  if (left === null || right === null) return left === right;

  return left.agentId === right.agentId && left.conversationId === right.conversationId;
}

/**
 * Build the page's injection over one channel and keep it current.
 *
 * @param channel the panel channel
 * @param connected whether a host can answer at all
 * @param copy the sentences this page draws, resolved by the container
 * @returns the injection the shared body takes, and the generation the page is
 *   keyed on
 */
export function useConcurrencyPageInjection(
  channel: ConcurrencyPageChannel,
  connected: boolean,
  copy: ConcurrencyPageInjection["copy"],
): { readonly injection: ConcurrencyPageInjection; readonly generation: number } {
  /** The calls that have been sent and not yet settled, by request id. */
  const waiting = useRef(new Map<string, Waiting>());
  /** The pair the last announcement named, or `null` before one. */
  const binding = useRef<ConcurrencyPageBindingStamp | null>(null);
  /** Whether an announcement has been heard, so a `null` stamp is meaningful. */
  const announced = useRef(false);
  /** How many conversations this panel has shown; the page is keyed on it. */
  const [generation, setGeneration] = useState(0);
  /** The two readings the host last stated. */
  const [readings, setReadings] = useState<ConcurrencyPageReadings>(NOTHING_MEASURED);
  /** The reason the last read produced no readings, when it produced none. */
  const [failure, setFailure] = useState<ConcurrencyFailure | null>(null);
  /** The sequence every request id is taken from; page-local is enough. */
  const sequence = useRef(0);
  /** The live subscription, installed by the first call and released on unmount. */
  const listening = useRef<(() => void) | null>(null);
  /**
   * The engine's reason a row left, by the row id the removal used.
   *
   * Cleared with the pair: a departure belongs to one conversation's queue, and
   * a reason kept across a switch would attach to a row of the next conversation
   * that happened to reuse the id.
   */
  const dispositions = useRef(new Map<string, QueueDisposition | null>());

  /**
   * Settle one call, and delete it so a second answer for it is dropped.
   *
   * @param requestId the id the call minted
   * @param result what the call settles to
   */
  const settleCall = useCallback((requestId: string, result: ConcurrencyPageResult): void => {
    const entry = waiting.current.get(requestId);

    if (entry === undefined) return;

    waiting.current.delete(requestId);
    entry.settle(result);
  }, []);

  /** Settle every call the host's conversation moved away from. */
  const settleStale = useCallback((): void => {
    for (const [requestId] of [...waiting.current.entries()]) {
      settleCall(requestId, { ok: false, failure: STALE });
    }
  }, [settleCall]);

  /**
   * Apply one inbound message.
   *
   * @param raw whatever reached the listener
   */
  const receive = useCallback(
    (raw: unknown): void => {
      const message = readConcurrencyPageInbound(raw);

      if (message === null) return;

      if (message.kind === "binding") {
        const moved = announced.current && !samePair(binding.current, message.binding);

        announced.current = true;
        binding.current = message.binding;

        if (moved) {
          settleStale();
          dispositions.current.clear();
          setReadings(NOTHING_MEASURED);
          setFailure(null);
          setGeneration((previous) => previous + 1);
        }

        return;
      }

      if (message.kind === "departures") {
        const current = binding.current;

        if (current === null || current.conversationId !== message.conversationId) return;

        for (const departure of message.departures) {
          // A reason nobody consumed is a reason about a row this document did
          // not remove -- another tab did, or the row started. Keeping a bounded
          // window of them is enough: the newest are the ones a pending removal
          // can still match, and an unbounded table would only grow.
          if (dispositions.current.size >= MAX_HELD_DEPARTURES) {
            const oldest = dispositions.current.keys().next();

            if (!oldest.done) dispositions.current.delete(oldest.value);
          }

          dispositions.current.set(departure.itemId, departure.disposition);
        }

        return;
      }

      if (message.kind === "update") {
        // A reading filed under a pair this document is not drawing is the
        // previous conversation's news. It is dropped rather than painted, and
        // the binding announcement that follows is what asks for this pair's.
        // An update that arrives before any announcement is this document's own
        // first answer, so its stamp is adopted rather than refused.
        if (binding.current === null) {
          binding.current = message.binding;
          announced.current = true;
        } else if (!samePair(binding.current, message.binding)) {
          return;
        }

        setFailure(null);
        setReadings(message.readings);

        return;
      }

      const stamped = message.binding;

      if (stamped !== null) {
        if (binding.current === null) {
          // The construction-time announcement can reach a document that was not
          // listening yet. An answer carrying the host's pair is that statement
          // again, so it is adopted instead of dropping the only answer the page
          // will get for its first read.
          binding.current = stamped;
          announced.current = true;
        } else if (!samePair(binding.current, stamped)) {
          return;
        }
      } else if (binding.current !== null) {
        // An answer the host produced with no pair says nothing about the pair
        // this document draws: the two are different conversations.
        return;
      }

      settleCall(message.requestId, message.result);
    },
    [settleCall, settleStale],
  );

  /**
   * Make sure one listener exists, and install it before the first post.
   *
   * @returns the live subscription
   */
  const listen = useCallback((): (() => void) => {
    const live = listening.current;

    if (live !== null) return live;

    const unsubscribe = channel.subscribe(receive);

    listening.current = unsubscribe;

    return unsubscribe;
  }, [channel, receive]);

  useEffect(
    () => () => {
      listening.current?.();
      listening.current = null;
      waiting.current.clear();
    },
    [],
  );

  /**
   * Post one call and wait for the answer that names it.
   *
   * @param action the port call to make
   * @param subject the row or run the action addresses, when it addresses one
   * @returns what the host answered, or the failure that stopped it
   */
  const ask = useCallback(
    (action: ConcurrencyPageAction, subject?: string): Promise<ConcurrencyPageResult> => {
      if (!connected) {
        return Promise.resolve({ ok: false, failure: NO_HOST });
      }

      listen();

      sequence.current += 1;

      const requestId = `${action}-${String(sequence.current)}`;

      return new Promise<ConcurrencyPageResult>((settle) => {
        waiting.current.set(requestId, { settle });

        channel.post(concurrencyPageRequest(requestId, action, subject));
      });
    },
    [channel, connected, listen],
  );

  /**
   * Read both readings and apply them.
   *
   * The refresh verbs the page calls after a removal go through here: the host's
   * answer to a read is the measured list, and applying it is what replaces the
   * one on screen. A refusal is drawn as the two sections' error state rather
   * than left as a wait nobody can end.
   */
  const refresh = useCallback(async (): Promise<void> => {
    const result = await ask("read");

    if (result.ok) {
      if (result.value.state !== "readings") return;

      setFailure(null);
      setReadings(result.value.readings);

      return;
    }

    // A read refused before any pair was announced is a wait, not an error: the
    // binding that arrives with it is what starts the read that can succeed.
    if (!announced.current) return;

    setFailure(result.failure);
  }, [ask]);

  // The first read, and one per conversation the host moves this document to. A
  // page that never read would draw "reading" for the rest of the session.
  useEffect(() => {
    if (!connected) return;

    void refresh();
  }, [connected, generation, refresh]);

  /** @param itemId one queue row @returns the reason it left, when one arrived */
  const dispositionOf = useCallback((itemId: string): QueueDisposition | null => {
    const held = dispositions.current.get(itemId);

    dispositions.current.delete(itemId);

    return held ?? null;
  }, []);

  /**
   * Remove one queued turn, then re-read the queue.
   *
   * The removal's own receipt says whether a row left; the list that follows is
   * what proves it, so the readings are asked for again either way.
   *
   * @param itemId the engine's queue row id
   * @returns the outcome the section draws
   */
  const removeQueuedTurn = useCallback(
    async (itemId: string): Promise<QueueRemovalOutcome> => {
      const result = await ask("remove", itemId);

      if (!result.ok) return { kind: "failed", failure: result.failure };

      if (result.value.state !== "removal") {
        return {
          kind: "failed",
          failure: { ...NO_HOST, message: "The host answered a different action." },
        };
      }

      void refresh();

      return result.value.removed
        ? { kind: "removed", disposition: dispositionOf(itemId) }
        : { kind: "already-gone" };
    },
    [ask, dispositionOf, refresh],
  );

  /**
   * Read one run's transcript through the host.
   *
   * @param subagentId the run the reader pressed
   * @returns the overlay's reading
   */
  const readTranscript = useCallback(
    async (subagentId: string): Promise<TranscriptReading> => {
      const result = await ask("transcript", subagentId);

      if (!result.ok) return { ok: false, failure: result.failure };

      if (result.value.state !== "transcript") {
        return {
          ok: false,
          failure: { ...NO_HOST, message: "The host answered a different action." },
        };
      }

      return result.value.transcript;
    },
    [ask],
  );

  return {
    injection: useMemo<ConcurrencyPageInjection>(() => {
      // A read that failed replaces both readings: the two sections draw the
      // sentence the host gave, because an empty list would claim a measurement
      // nobody made.
      const queue: QueueReading = failure === null ? readings.queue : { kind: "error", failure };
      const subagents: SubagentReading =
        failure === null ? readings.subagents : { kind: "error", failure };

      return {
        queue,
        subagents,
        copy,
        removeQueuedTurn,
        refreshQueue: () => {
          void refresh();
        },
        refreshSubagents: () => {
          void refresh();
        },
        readTranscript,
      };
    }, [copy, failure, readTranscript, readings, refresh, removeQueuedTurn]),
    generation,
  };
}

/** The actions this document may send, re-exported so a test can pin the set. */
export { CONCURRENCY_PAGE_ACTIONS };
