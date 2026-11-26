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
 * Why the poll is the authority and the pushes are notices
 *   A push reaches only a window that is already listening, and a window created
 *   after the engine came up has no other way to learn the current answer, so the
 *   poll can never be removed and is what decides when the watch is over. The
 *   pushes sit beside it: `failed` shows the error page before the first
 *   round-trip finishes, `changed` carries a restart starting and a pair that
 *   appeared after the last ready answer, and either one re-arms the watch when
 *   the state it carries can still move. None of them stops the watch -- a push
 *   says "there is something new", the poll says "nothing more will come" -- which
 *   is what keeps the two paths from cancelling each other.
 *
 * Why `ready` is not the end when it names no conversation
 *   `ready` is a statement about the engine, not about its data. On a fresh home the
 *   engine is up before any agent or conversation exists, so the settled pair is
 *   `null` and the first send is what creates the real one. A watch that stopped on
 *   that answer would be right for every later launch and wrong for exactly the
 *   first one, so it keeps asking -- more slowly, because a send may not come for a
 *   while -- until the answer names a pair. That slow path is what still works when
 *   the push is lost.
 *
 * Why a ready answer with no pair field counts the same as a `null` one
 *   An absent field says the producer did not settle the pair; `null` says it
 *   settled "none". Neither says the pair can never appear, and a window that
 *   stopped on either would sit on "unbound" for a conversation that exists -- the
 *   exact shape of the defect the slow path exists to prevent. The cost is one IPC
 *   per five seconds for a state that ends with the reader's next send.
 *
 * Why the watch still listens to the failure push
 *   The push is what shows the failure page before the first status round-trip
 *   completes, and it is also the only notice a failure gets after the watch has
 *   settled on ready (a restart the user asked for from a running window). The
 *   shell re-arms the watch when a push arrives, which is why a failure is not the
 *   end of the story in either direction.
 */

import type {
  RuntimeConversation,
  RuntimeFailure,
  RuntimeSource,
  RuntimeStatus,
} from "../shared/runtime.js";

import { asRuntimeFailure } from "./runtime-values.js";

/**
 * How long the watch waits before asking again while the runtime is not up.
 *
 * Short, because the failure page's own action restarts the runtime and the next
 * answer is the only notice that it worked.
 */
export const WATCH_INTERVAL_MS = 1_000;

/**
 * How long the watch waits once the runtime is ready but names no conversation.
 *
 * Longer, because nothing is broken: a fresh home has no conversation until the
 * reader sends one, which may not happen for a while. Polling at the short
 * interval would ask a question whose answer cannot change without a send.
 */
export const WATCH_INTERVAL_WITHOUT_CONVERSATION_MS = 5_000;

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

/**
 * What the watch does after one status answer.
 *
 * A delay rather than a boolean because there are three outcomes, not two. `false`
 * stops the watch; a number is how long to wait before asking again. The slow
 * delay is the rule that keeps a conversation created after readiness reachable
 * even when the push that would have announced it is lost.
 */
export type StatusWatchDelay = number | false;

/** The gate the failure page and the status watch share. */
export interface RuntimeGate {
  /** @returns the state the failure page renders from */
  get(): RuntimeGateState;
  /** @param listener called after each state change @returns unsubscribe */
  subscribe(listener: () => void): () => void;
  /**
   * Record one answer from the status channel, or one pushed status.
   *
   * Both take the same path: a value that changes what the page can draw is the
   * same value however it arrived, so a push cannot publish a pair an answer
   * would not have.
   *
   * @param status the answer, or `undefined` when the channel sent nothing a reader
   *   can use
   * @returns how long the watch waits before asking again, or `false` when the
   *   answer is settled: a ready runtime that names a conversation. A ready
   *   runtime that names none -- settled `null`, or an absent field -- is not
   *   settled, because the first send can still create the pair
   */
  applyStatus(status: RuntimeStatus | undefined): StatusWatchDelay;
  /** Record a failure the main process pushed, or a pick reported as failed. */
  setFailure(failure: RuntimeFailure): void;
  /** Drop the failure because the action that replaced it restarted the runtime. */
  clearFailure(): void;
}

/**
 * Read one pushed status, or refuse it.
 *
 * The payload crossed the bridge, so it arrives as `unknown`: the push is main to
 * renderer, and nothing on this side produced it. Every field the gate reads is
 * checked, and a shape this build cannot read is refused rather than half-applied
 * -- a status whose pair is unreadable must not clear a pair the page already
 * shows. A refusal costs nothing, because the watch is still asking.
 *
 * @param value whatever the bridge pushed
 * @returns the status, or `null` when the value is not one this build can apply
 */
export function readRuntimeStatus(value: unknown): RuntimeStatus | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const appVersion = record["appVersion"];

  if (typeof appVersion !== "string") return null;

  const source = readSource(record["source"]);
  const engineVersion =
    typeof record["engineVersion"] === "string" ? record["engineVersion"] : undefined;
  const externalNotice =
    typeof record["externalNotice"] === "string" ? record["externalNotice"] : undefined;

  const settled = {
    appVersion,
    ...(source === undefined ? {} : { source }),
    ...(engineVersion === undefined ? {} : { engineVersion }),
    ...(externalNotice === undefined ? {} : { externalNotice }),
  };

  if (record["phase"] === "failed") {
    const failure = asRuntimeFailure(record["failure"]);

    return failure === null ? null : { phase: "failed", failure, ...settled };
  }

  if (record["phase"] === "starting") return { phase: "starting", ...settled };

  if (record["phase"] !== "ready") return null;

  const conversation = record["conversation"];

  if (conversation === undefined) return { phase: "ready", ...settled };
  if (conversation === null) return { phase: "ready", ...settled, conversation: null };

  const pair = readConversation(conversation);

  return pair === null ? null : { phase: "ready", ...settled, conversation: pair };
}

/**
 * Read one status's source, or `undefined` when it is not one this build knows.
 *
 * Unknown rather than refused: the source is a label on a page, and a status from
 * a newer producer should still apply its phase and pair.
 *
 * @param value the source field of a pushed status
 * @returns the source, or `undefined`
 */
function readSource(value: unknown): RuntimeSource | undefined {
  return value === "bundled" || value === "external" || value === "path" ? value : undefined;
}

/**
 * Read one conversation pair off the wire.
 *
 * Both ids are checked for content, not merely for type: an empty id is what the
 * feed reports as unavailable, so a pushed pair carrying one would be a pair the
 * page cannot address while looking like one it can.
 *
 * @param value the pair field of a pushed status
 * @returns the pair, or `null` when the value is not one
 */
function readConversation(value: unknown): RuntimeConversation | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const agentId = record["agentId"];
  const conversationId = record["conversationId"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { agentId, conversationId };
}

/**
 * Whether one pushed status should nudge the watch.
 *
 * A push is a notice, never the authority: it says "there may be something new",
 * and the poll is what decides when the story is over. So this asks for another
 * ask whenever the pushed state can still move -- the runtime is starting or
 * failed, or it is ready with no pair named. A ready answer that names a pair
 * needs no nudge: it has already been applied, and a running watch stops on its
 * own next answer. Nothing here stops a watch, which is what keeps the two paths
 * from cancelling each other.
 *
 * @param status one read pushed status
 * @returns whether the window should ask the status channel again
 */
export function pushNeedsPoll(status: RuntimeStatus): boolean {
  return (
    status.phase !== "ready" || status.conversation === undefined || status.conversation === null
  );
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

        // Only a named pair is final. `null` means the engine has no conversation
        // yet -- true on a fresh home until the first send creates one -- and an
        // absent field means the producer never said, which is ignorance rather
        // than absence. A conversation can still appear in both states, and until
        // it does the page stays on "unbound", so the watch asks again. The slower
        // interval, because nothing is broken: the next send is what changes the
        // answer, and polling for it at the short interval would only add IPC.
        if (status.conversation === undefined || status.conversation === null) {
          return WATCH_INTERVAL_WITHOUT_CONVERSATION_MS;
        }

        // A named pair ends the watch: nothing but another ready transition can
        // change it, and a later failure re-arms the watch through `setFailure`.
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

      return WATCH_INTERVAL_MS;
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
