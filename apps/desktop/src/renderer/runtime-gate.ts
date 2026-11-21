/**
 * The renderer's runtime gate: the state the failure page renders from, the flag
 * the terminal page reads as "an engine can be reached", and the rule that says
 * whether the status watch should ask again.
 *
 * Why this is a module and not part of `main.tsx`
 *   `main.tsx` renders on import, so a behaviour decided inside it cannot be driven
 *   by a test. The decision that was wrong lives here instead: a `failed` answer
 *   used to end the watch, and nothing else in the window ever asked the runtime
 *   again, so an engine a user restarted from the failure page stayed invisible
 *   until the window was reloaded. Reading status answers in a function the shell
 *   calls -- and a test calls the same way -- keeps that rule checkable.
 *
 * Why the status watch is the recovery stream, and there is no second one
 *   The main process already keeps the ready status and already pushes `failed`, so
 *   a ready push would be the second stream this file exists to avoid. It would
 *   also not replace the poll: a push only reaches a window that was already
 *   listening, and a window created after the engine came up learns the current
 *   answer only by asking. Since the poll can never be removed, a ready push would
 *   be one more thing to keep in step with it for a fact the poll already carries.
 *   So the watch simply refuses to treat a failure as final: it keeps asking while
 *   the runtime is not ready, and stops only when the runtime says it is.
 *
 * Why the watch still listens to the failure push
 *   The push is what shows the failure page before the first status round-trip
 *   completes, and it is also the only notice a failure gets after the watch has
 *   settled on ready (a restart the user asked for from a running window). The
 *   shell re-arms the watch when a push arrives, which is why a failure is not the
 *   end of the story in either direction.
 */

import type { RuntimeConversation, RuntimeFailure, RuntimeStatus } from "../shared/runtime.js";

/**
 * The engine-ready flag the terminal page reads.
 *
 * Two independent facts, one verdict: the renderer-to-shell handshake succeeds as
 * soon as the shell is up, which is before the engine process has finished
 * starting, and a ready runtime is useless to a panel whose handshake was refused.
 * A panel that read either fact alone would offer a Reopen button whose command
 * cannot be sent, or start a session the panel has no frames for. It starts false
 * for the same reason: the safe default is "no engine".
 */
export interface EngineReadyStore {
  /** @returns whether an engine is reachable right now */
  get(): boolean;
  /** @param listener called after each change @returns unsubscribe */
  subscribe(listener: () => void): () => void;
  /** The renderer-to-shell handshake was accepted. */
  setBridgeAccepted(): void;
  /** The runtime reported an engine ready, or no longer ready. */
  setRuntimeReady(next: boolean): void;
}

/**
 * Build the one flag the terminal page subscribes to.
 *
 * @returns the store; it holds no bridge and does no work until it is fed
 */
export function createEngineReadyStore(): EngineReadyStore {
  let accepted = false;
  let runtimeReady = false;
  let value = false;
  const listeners = new Set<() => void>();

  /** Recompute the verdict from the two facts and wake the panel when it moved. */
  const refresh = (): void => {
    const next = accepted && runtimeReady;

    if (value === next) return;

    value = next;
    for (const listener of listeners) listener();
  };

  return {
    get: () => value,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    setBridgeAccepted: () => {
      accepted = true;
      refresh();
    },
    setRuntimeReady: (next) => {
      runtimeReady = next;
      refresh();
    },
  };
}

/** What the gate's page renders from. */
export interface RuntimeGateState {
  /** The failure to show, or `null` when the frame may render. */
  readonly failure: RuntimeFailure | null;
  /** The runtime's recovery notice, shown above the frame. */
  readonly notice: string | null;
}

/** @returns the gate before it has seen anything: no failure and no notice */
export function initialRuntimeGateState(): RuntimeGateState {
  return { failure: null, notice: null };
}

/** What the gate needs from the rest of the shell. */
export interface RuntimeGateDeps {
  /** The flag the terminal page and its toolbar read. */
  readonly engineReady: EngineReadyStore;
  /**
   * Publish the pair the runtime resolved.
   *
   * `null` is its settled answer that there is nothing to read, which the feed
   * reports as unavailable rather than asking about a conversation nobody named.
   */
  readonly conversation: (pair: RuntimeConversation | null) => void;
}

/** The gate the failure page and the status watch share. */
export interface RuntimeGate {
  /** @returns the state the failure page renders from */
  get(): RuntimeGateState;
  /** @param listener called after each state change @returns unsubscribe */
  subscribe(listener: () => void): () => void;
  /**
   * Record one answer from the status channel.
   *
   * @param status the answer, or `undefined` when the channel sent nothing a reader
   *   can use
   * @returns whether the watch should ask again; only a ready runtime settles it
   */
  applyStatus(status: RuntimeStatus | undefined): boolean;
  /** Record a failure the main process pushed, or a pick reported as failed. */
  setFailure(failure: RuntimeFailure): void;
  /** Drop the failure because the action that replaced it restarted the runtime. */
  clearFailure(): void;
}

/**
 * Build the gate.
 *
 * @param deps the flag to move and the pair to publish
 * @returns the gate; it holds no channel and starts from the initial state
 */
export function createRuntimeGate(deps: RuntimeGateDeps): RuntimeGate {
  let state = initialRuntimeGateState();
  const listeners = new Set<() => void>();

  /** Replace the state and wake the page, unless nothing actually moved. */
  const publish = (next: RuntimeGateState): void => {
    if (next.failure === state.failure && next.notice === state.notice) return;

    state = next;
    for (const listener of listeners) listener();
  };

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    applyStatus: (status) => {
      if (status?.phase === "ready") {
        // The status is the runtime's own verdict, so a failure the page still
        // shows is over: leaving it up would keep the frame off the screen for an
        // engine that is running. The failure page's own action usually cleared it
        // already, and this is the answer for the paths that did not.
        publish({ failure: null, notice: status.externalNotice ?? null });
        deps.engineReady.setRuntimeReady(true);

        // An absent field means the producer did not settle the pair, so whatever
        // the window already shows keeps standing; `null` is the settled "none".
        if (status.conversation !== undefined) deps.conversation(status.conversation);

        // Nothing is left to learn, so another ask would poll for a fact that is
        // already final. A later failure re-arms the watch through `setFailure`.
        return false;
      }

      // `starting`, `failed` and an answer this build cannot read all mean the same
      // thing to the watch: the engine is not up, so ask again. A failure is not a
      // verdict on the watch either -- the failure page's own action restarts the
      // runtime, and the next answer is the only notice that the restart worked.
      // Ending the watch here is exactly what made that restart need a reload.
      const failure = status?.phase === "failed" ? status.failure : state.failure;
      const notice = status?.phase === "failed" ? null : state.notice;

      publish({ failure, notice });
      deps.engineReady.setRuntimeReady(false);

      return true;
    },
    setFailure: (failure) => {
      publish({ failure, notice: null });
      deps.engineReady.setRuntimeReady(false);
    },
    clearFailure: () => {
      if (state.failure === null) return;

      publish({ failure: null, notice: state.notice });
    },
  };
}
