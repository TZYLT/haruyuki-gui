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
 *
 * Why the first-run reads are the gate's, with a generation
 *   Once the engine is up, whether the window can show a conversation depends on
 *   facts the engine owns and this window has to ask for: whether a provider is
 *   configured, which model handle exists, which agents do. A pass over those three
 *   reads answers all of them, and its answer is only about the engine that was
 *   running when it started -- a restart in between makes it a statement about a
 *   workspace nobody is looking at any more. The gate therefore numbers each pass
 *   and drops a reply whose number is no longer current, which is the same rule the
 *   settings page applies to its own reads. The retry is a new pass for the same
 *   reason: it retires the one in flight instead of racing it.
 *
 *   The engine half of that identity is the status answer, not a second source: a
 *   status that leaves `ready` drops the read facts, and the next `ready` starts a
 *   fresh pass. A restart is not the only thing that can move the answer, though:
 *   the setup guide that closes a gap runs inside this same window, and the pass
 *   taken when the engine came up predates it. So the window says when the
 *   workspace may have moved -- the bind its guide's "open conversation" produced,
 *   which is also the pair the ordinary page will show -- and the gate takes one
 *   more pass for that engine. The signal is an event, not a timer and not a
 *   render: nothing here asks again on its own, so an idle window still costs one
 *   pass per engine rather than three reads per poll.
 */

import { isDraftHomeScope } from "../shared/draft-home.js";
import type {
  RuntimeConversation,
  RuntimeDraftHome,
  RuntimeFailure,
  RuntimeSource,
  RuntimeStatus,
} from "../shared/runtime.js";

import { asRuntimeFailure } from "./runtime-values.js";
import {
  beginFirstRunReads,
  failFirstRunReads,
  forgetFirstRunReads,
  initialWorkspaceFirstRunFacts,
  sameWorkspaceFirstRunStatus,
  settleFirstRunReads,
  withEngine,
  workspaceFirstRunStatusOf,
  type WorkspaceEngineSnapshot,
  type WorkspaceFirstRunFacts,
  type WorkspaceFirstRunReader,
  type WorkspaceFirstRunStatus,
} from "./workspace-first-run-state.js";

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
  /**
   * The workspace's first-run posture, derived from the engine and the three reads.
   *
   * Beside the failure rather than inside it because the two answer different
   * questions: the failure is the engine refusing to start, and the posture is what
   * is configured once it has. A settled posture is not a failure, and a failed one
   * is not always a refused start.
   */
  readonly workspace: WorkspaceFirstRunStatus;
}

/** @returns the gate before it has seen anything: no failure and no notice */
export function initialRuntimeGateState(): RuntimeGateState {
  return {
    failure: null,
    notice: null,
    workspace: workspaceFirstRunStatusOf(initialWorkspaceFirstRunFacts()),
  };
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
  /**
   * Publish the engine home a draft read or write belongs to, when an answer
   * names one. A status without the field is a restart notice or a failure, and
   * it leaves whatever scope the window already has standing: a trial that is
   * rolled back must not move a page off the home its text belongs to.
   */
  readonly draftHome?: (scope: RuntimeDraftHome | null) => void;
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
  /**
   * Attach the reader the first-run facts come from, or detach it with `null`.
   *
   * The gate owns when a pass is started and which answer counts; the window owns
   * the bridge, so it hands the reader in rather than the gate reaching for one.
   * Attaching while the engine is already ready starts a pass, because the reads
   * for that engine have not been made yet.
   *
   * @param reader the port, or `null` when the window no longer has a bridge
   */
  attachFirstRunReader(reader: WorkspaceFirstRunReader | null): void;
  /**
   * Ask for the first-run facts again.
   *
   * The reader's own answer is the only notice that the workspace moved, so a
   * failed pass has no other way back. A reply still travelling is retired: its
   * answer describes the pass before this one.
   */
  retryFirstRun(): void;
  /**
   * Ask for the first-run facts again because the workspace may have moved.
   *
   * The pass taken when the engine became ready is answered before the setup
   * guide that runs inside this window can change anything, so it reports the gap
   * the reader is about to close. The window calls this when its guide binds a
   * pair -- the one event that says provider, model or agent may now be
   * configured -- and the new pass is what lets the overlay leave without a
   * reload.
   *
   * This is the same pass {@link retryFirstRun} starts, under the other intent:
   * a retry follows a pass that failed, a refresh follows a workspace that moved.
   * Like a retry it is not a way to start an engine: with no reader or with the
   * runtime not ready it does nothing.
   */
  refreshFirstRun(): void;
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

  const draftHome = readDraftHome(record["draftHome"]);
  const settled = {
    appVersion,
    ...(source === undefined ? {} : { source }),
    ...(engineVersion === undefined ? {} : { engineVersion }),
    ...(externalNotice === undefined ? {} : { externalNotice }),
    ...(draftHome === undefined ? {} : { draftHome }),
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
 * Read one status's draft scope, or `undefined` when the field is absent or bad.
 *
 * A scope this build cannot read is treated as absent rather than as a refusal of
 * the whole status: the pair and the phase are still usable, and the window keeps
 * the scope it already had instead of moving drafts on a value it cannot name.
 *
 * @param value the scope field of a status
 * @returns the scope, or `undefined`
 */
function readDraftHome(value: unknown): RuntimeDraftHome | undefined {
  if (!isDraftHomeScope(value)) return undefined;

  return { home: value.home, generation: value.generation };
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
  let facts: WorkspaceFirstRunFacts = initialWorkspaceFirstRunFacts();
  let failure: RuntimeFailure | null = null;
  let notice: string | null = null;
  let reader: WorkspaceFirstRunReader | null = null;

  /**
   * Which pass of first-run reads is current.
   *
   * Every pass takes the next number, and a reply is applied only while its number
   * is still the current one. That single counter covers both ways an answer can
   * be late -- a retry while the first pass was still travelling, and a restart
   * that replaced the engine the pass was asked about.
   */
  let generation = 0;

  const listeners = new Set<() => void>();

  /** Replace the state and wake the page, unless nothing actually moved. */
  const publish = (): void => {
    const next: RuntimeGateState = {
      failure,
      notice,
      workspace: workspaceFirstRunStatusOf(facts),
    };

    if (
      next.failure === state.failure &&
      next.notice === state.notice &&
      sameWorkspaceFirstRunStatus(next.workspace, state.workspace)
    ) {
      return;
    }

    state = next;
    for (const listener of listeners) listener();
  };

  /**
   * Start one pass over the three first-run reads.
   *
   * While the engine is not up a pass would only ask a question nothing can answer,
   * so a caller checks that first; the guard here is for the reader being gone.
   */
  const startFirstRunRead = (): void => {
    const current = reader;

    if (current === null) return;

    generation += 1;
    const pass = generation;

    facts = beginFirstRunReads(facts);
    publish();

    void current
      .read()
      .then((reads) => {
        if (pass !== generation) return;

        facts = settleFirstRunReads(facts, reads);
        publish();
      })
      .catch((error: unknown) => {
        if (pass !== generation) return;

        facts = failFirstRunReads(facts, {
          phase: "read",
          detail: error instanceof Error ? error.message : String(error),
        });
        publish();
      });
  };

  /**
   * Ask for one more pass over the facts of the engine that is up.
   *
   * The two reasons to ask -- a pass that failed, and a workspace that moved --
   * are the same act here: start a pass, and let the generation retire whatever
   * was travelling. With no engine up there is nothing to read against, and a
   * refresh is not a way to start one, so both are no-ops until `ready`.
   */
  const readFirstRunAgain = (): void => {
    if (facts.engine.phase !== "ready") return;

    startFirstRunRead();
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
        failure = null;
        notice = status.externalNotice ?? null;

        const enteringReady = facts.engine.phase !== "ready";

        facts = withEngine(facts, {
          phase: "ready",
          // An absent pair field means the producer did not settle it, which is
          // ignorance rather than a conversation. The posture draws both as "no
          // conversation named yet", and the publish below still keeps whatever the
          // window already shows: it is the feed's pair, not this posture's.
          conversation: status.conversation ?? null,
        });

        deps.engineReady.setRuntimeReady(true);

        // The scope moves only when the answer names one: a restart notice and a
        // failure both leave the window on the home its drafts belong to.
        //
        // The home is published before the pair, because one status describes one
        // engine: the pair belongs to the home this answer names. The per-agent
        // layout keys are (home, agent), and a pair published first would be
        // attributed to the home that is being left -- the new conversation could
        // then be adopted into an old home's workspace and the same agent id under
        // the new home would keep painting the previous engine's conversation.
        if (status.draftHome !== undefined) deps.draftHome?.(status.draftHome);

        // An absent field means the producer did not settle the pair, so whatever
        // the window already shows keeps standing; `null` is the settled "none".
        if (status.conversation !== undefined) deps.conversation(status.conversation);

        // The reads belong to the engine this answer is about. They are made when
        // that engine becomes reachable, not on every later answer: nothing about
        // provider, model or agent can change without a restart, and the slow poll
        // on an unbound workspace would otherwise repeat the three reads every five
        // seconds. A window whose guide configures the workspace asks for one more
        // pass explicitly (`refreshFirstRun`); that is the exception, and it is an
        // event rather than a second schedule.
        if (enteringReady) startFirstRunRead();

        publish();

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
      failure = status?.phase === "failed" ? status.failure : failure;
      notice = status?.phase === "failed" ? null : notice;

      const leavingReady = facts.engine.phase === "ready";

      facts = withEngine(
        facts,
        status?.phase === "failed"
          ? { phase: "failed", failure: status.failure }
          : { phase: "reading" },
      );

      // A pass that was still travelling describes the engine that just went away.
      // Its reply is dropped rather than applied to the next one's posture; the
      // `ready` answer that follows starts the pass that counts.
      if (leavingReady) generation += 1;

      deps.engineReady.setRuntimeReady(false);
      publish();

      return WATCH_INTERVAL_MS;
    },
    setFailure: (next) => {
      failure = next;
      notice = null;

      if (facts.engine.phase === "ready") generation += 1;

      facts = withEngine(facts, { phase: "failed", failure: next });

      deps.engineReady.setRuntimeReady(false);
      publish();
    },
    clearFailure: () => {
      if (failure === null) return;

      failure = null;

      // The failed start is dismissed, not disproven: the next status answer is
      // what says which engine is up, and until it arrives the engine is unknown
      // rather than failed.
      if (facts.engine.phase === "failed") facts = withEngine(facts, { phase: "reading" });

      publish();
    },
    attachFirstRunReader: (next) => {
      if (reader === next) return;

      reader = next;

      // Whatever was travelling belongs to the reader that just left.
      generation += 1;

      if (next === null) {
        facts = forgetFirstRunReads(facts);
        publish();

        return;
      }

      // The engine may already be up: a window can mount its gate after the status
      // answer arrived, and no read has been made against that engine yet.
      if (facts.engine.phase === "ready") {
        startFirstRunRead();

        return;
      }

      publish();
    },
    retryFirstRun: readFirstRunAgain,
    refreshFirstRun: readFirstRunAgain,
  };
}
