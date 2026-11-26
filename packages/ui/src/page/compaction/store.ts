/**
 * The compaction store: one conversation's compaction phase, driven by values.
 *
 * What it owns
 *   The phase the panel draws, and the three steps that move it: prepare, commit,
 *   cancel. Commands arrive as injected functions, never as an import: the
 *   panel's sender and the desktop shell's own wiring already differ, and a store
 *   that named one of them would force the other shell to write a second store.
 *   Everything here is value-in, value-out; a transport that rejects is folded
 *   into the failed arm instead of leaving the panel waiting forever.
 *
 * Why a handle is single use
 *   The engine keeps one pending preview per conversation and answers a second
 *   use of its handle with `prepare_expired`. So this store drops the preview as
 *   soon as a commit or cancel attempt starts, and never retries on an expired
 *   answer: the answer is a fact about the handle, not a transient fault, and an
 *   automatic prepare would hide the fact that the reader has to choose again.
 *   The panel turns `prepare-expired` into "prepare again" without an error
 *   colour; that decision is the panel's, and this store only preserves the
 *   classification.
 *
 * Why a second prepare while one is in flight is ignored
 *   The engine silently replaces the first preview with the second, so two
 *   in-flight prepares can only produce a preview nobody asked to keep. There is
 *   no cancellation the engine accepts before a handle exists, so the store
 *   refuses the duplicate instead of racing them.
 *
 *   The same reasoning covers a prepare that arrives while a cancel is travelling.
 *   The cancel is spending this conversation's handle, and a prepare that started
 *   now would race it: the engine answers one of the two with `busy`, and which
 *   one is not something this store can decide. The duplicate is refused with a
 *   diagnostic instead.
 *
 * Why a cancel publishes a waiting phase
 *   A cancel is a request like the other two, so the reader must not be offered
 *   the preview's controls while it travels: the handle is being spent, and a
 *   confirm pressed in that window would be refused by this store and look like a
 *   button that does nothing. The store therefore publishes `preparing` for the
 *   duration -- the arm the panel already draws as "a step is in flight", and the
 *   one that makes the page's derived busy flag true. The cost is that the table
 *   is not drawn while the cancel travels, and the panel's wording names the
 *   prepare rather than the cancel; both are brief and both are preferable to a
 *   live confirm with nothing behind it. `preparing` is chosen over a new arm
 *   because a new arm would have to be drawn by every surface that switches on
 *   the phase, and this module does not own those.
 *
 * Why results and faults are different
 *   "Nothing to compact" and "the run was cancelled" arrive on the failed arm
 *   because the phase has nowhere else to put them, but they are outcomes: the
 *   store copies the core failure through untouched so the panel can paint them
 *   neutrally. A store that rewrote them as `unknown` would turn a normal end
 *   into an error in exactly one layer, where nobody would look for it.
 *
 * Why nothing is reloaded here
 *   A commit lands with no pushed frames: the engine writes the new summary and
 *   drops the folded messages, then says nothing at all. Re-reading the
 *   conversation is therefore the page's job, and the page does it from its own
 *   effect when it sees the receipt. This store only records the receipt.
 *
 *   Keeping it out of here is not tidiness. The store has no data source and must
 *   not grow one -- it would tie a preview's lifecycle to the page's transport --
 *   and a commit driven from two panes of one conversation would run the reload
 *   twice for one fold. The receipt is published once per transition, so the page
 *   that draws it is the right place to react to it.
 *
 * Why the failure of "no row to commit" is refused locally
 *   A commit needs a row. When the engine suggested none, there is nothing to
 *   send: a request without an index would ask the engine to pick by rate, which
 *   is a different decision from the one the reader was shown. The local refusal
 *   is a failed phase, not a silent no-op, and it is logged so a "the button did
 *   nothing" report has a first hop to inspect.
 */

import type { CompactionFailure, CompactionPhase } from "@haruyuki/core/compaction";

/**
 * Diagnostic codes this store reports.
 *
 * Codes only, never a conversation id or a command body. The list is closed and
 * walkable so a log filter or a test can name every path.
 *
 * - `COMPACTION_PREPARE_IN_FLIGHT` - a prepare arrived while one was running and
 *   was ignored.
 * - `COMPACTION_PREPARE_DURING_COMMIT` - a prepare arrived while a commit was in
 *   flight and was ignored.
 * - `COMPACTION_PREPARE_DURING_CANCEL` - a prepare arrived while a cancel was in
 *   flight and was ignored; the cancel is spending this conversation's handle.
 * - `COMPACTION_COMMIT_WITHOUT_PREVIEW` - a commit arrived with no preview to
 *   land; nothing was sent.
 * - `COMPACTION_COMMIT_NO_ROW` - a commit arrived without a row and the engine
 *   had suggested none; refused locally.
 * - `COMPACTION_COMMIT_DURING_CANCEL` - a commit arrived while a cancel was in
 *   flight; ignored until the cancel settles.
 * - `COMPACTION_CANCEL_DURING_COMMIT` - a cancel arrived while a commit was in
 *   flight; the panel disables that control, so this is a wiring report.
 * - `COMPACTION_STALE_PREVIEW_DISCARDED` - a prepare answered after the reader
 *   had left; its preview or its unused handle is dropped (and released, best
 *   effort).
 * - `COMPACTION_UNUSED_PREVIEW_RELEASED` - a prepare answered that this side
 *   will not show, and it named a handle the engine still holds; a release was
 *   sent. The answer is an outcome rather than a preview, so nothing else would
 *   ever spend that handle.
 * - `COMPACTION_TRANSPORT_REJECTED` - an injected command rejected instead of
 *   answering; folded into the failed arm.
 */
export const COMPACTION_STORE_DIAGNOSTICS = [
  "COMPACTION_PREPARE_IN_FLIGHT",
  "COMPACTION_PREPARE_DURING_COMMIT",
  "COMPACTION_PREPARE_DURING_CANCEL",
  "COMPACTION_COMMIT_WITHOUT_PREVIEW",
  "COMPACTION_COMMIT_NO_ROW",
  "COMPACTION_COMMIT_DURING_CANCEL",
  "COMPACTION_CANCEL_DURING_COMMIT",
  "COMPACTION_STALE_PREVIEW_DISCARDED",
  "COMPACTION_UNUSED_PREVIEW_RELEASED",
  "COMPACTION_TRANSPORT_REJECTED",
] as const;

/** The closed set of store diagnostics (see above). */
export type CompactionStoreDiagnostic = (typeof COMPACTION_STORE_DIAGNOSTICS)[number];

/** What a prepare needs: the conversation and the agent that owns it. */
export interface CompactionPrepareTarget {
  readonly conversationId: string;
  readonly agentId: string;
}

/** What a commit needs: the conversation, the handle, and the row to keep. */
export interface CompactionCommitTarget {
  readonly conversationId: string;
  readonly prepareId: string;
  /** The 1-based row to keep; omitted asks the engine to choose by rate. */
  readonly blockIndex?: number;
}

/** What a cancel needs: the conversation and the handle to release. */
export interface CompactionCancelTarget {
  readonly conversationId: string;
  readonly prepareId: string;
}

/**
 * The three commands the store calls.
 *
 * Structural on purpose: a shell passes the compaction sender it already has, or
 * its own three functions. The store never names a transport, a capability or a
 * capability family.
 */
export interface CompactionStoreCommands {
  prepare(target: CompactionPrepareTarget): Promise<CompactionPhase>;
  commit(target: CompactionCommitTarget): Promise<CompactionPhase>;
  cancel(target: CompactionCancelTarget): Promise<CompactionPhase>;
}

/** What the store is built from. */
export interface CompactionStoreOptions {
  /** The injected commands. No transport import, no wire vocabulary. */
  readonly commands: CompactionStoreCommands;
  /** Diagnostic sink: codes only, never a command body. */
  readonly log?: (code: CompactionStoreDiagnostic) => void;
}

/** The store the page holds and the panel reads. */
export interface CompactionStore {
  /**
   * The current phase, as a stable snapshot.
   *
   * Hand this to `useSyncExternalStore`; it returns the same object between
   * changes, which is what stops React from re-rendering on every read.
   *
   * @returns the phase
   */
  getSnapshot(): CompactionPhase;
  /**
   * Subscribe to phase changes.
   *
   * @param listener called after every transition
   * @returns an unsubscribe function
   */
  subscribe(listener: () => void): () => void;
  /**
   * Ask for a preview.
   *
   * Ignored while a prepare, a commit or a cancel is already in flight. An answer
   * that is an outcome rather than a preview still releases the handle it names,
   * best effort.
   *
   * @param conversationId the conversation to compact
   * @param agentId the agent that owns it
   * @returns the phase after the attempt
   */
  prepare(conversationId: string, agentId: string): Promise<CompactionPhase>;
  /**
   * Land the current preview at one row.
   *
   * @param blockIndex the 1-based row to keep; defaults to the engine's suggestion
   * @returns the phase after the attempt
   */
  commit(blockIndex?: number): Promise<CompactionPhase>;
  /**
   * Leave the panel, releasing a pending preview when one exists.
   *
   * @returns the phase after the attempt
   */
  cancel(): Promise<CompactionPhase>;
  /** Drop every local fact and return to idle. Sends nothing. */
  reset(): void;
}

/** The one idle phase instance, so an unchanged state does not notify. */
const IDLE: CompactionPhase = { kind: "idle" };

/**
 * The failed arm for a refusal this side made.
 *
 * `commandCode` stays `null` because no command layer produced this value: it is
 * the store saying the request was not worth sending.
 *
 * @param kind the classification to report
 * @returns the failed phase
 */
function localFailure(kind: CompactionFailure["kind"]): CompactionPhase {
  return { kind: "failed", failure: { kind, commandCode: null, engineText: null } };
}

/**
 * Build the store one panel uses.
 *
 * @param options the injected commands and the optional diagnostic sink
 * @returns the store
 */
export function createCompactionStore(options: CompactionStoreOptions): CompactionStore {
  const { commands } = options;
  const log = options.log ?? ((): void => undefined);

  const listeners = new Set<() => void>();
  let phase: CompactionPhase = IDLE;
  /**
   * Which attempt may still write the phase.
   *
   * Every prepare, commit and cancel that is allowed to start takes a new number.
   * A late answer compares its number with the current one: if it lost, it is a
   * fact about a preview the reader has already left, and writing it would
   * resurrect a panel that was closed.
   */
  let generation = 0;
  let conversationId: string | null = null;
  let cancelInFlight = false;

  /** Publish one phase, if it is a change. */
  function publish(next: CompactionPhase): void {
    if (next === phase) return;

    phase = next;

    for (const listener of listeners) listener();
  }

  /**
   * Run one injected command, folding a rejection into the failed arm.
   *
   * A transport that throws is a wiring fault, but the reader still needs an
   * answer: leaving the panel in "preparing" would be a spinner nobody can clear.
   *
   * @param call the command to run
   * @returns the phase it answered, or a local failed phase
   */
  async function answer(call: () => Promise<CompactionPhase>): Promise<CompactionPhase> {
    try {
      return await call();
    } catch {
      log("COMPACTION_TRANSPORT_REJECTED");

      return localFailure("unknown");
    }
  }

  /**
   * Release a preview the reader abandoned, best effort.
   *
   * The engine keeps a preview until its handle expires; a cancel the reader did
   * not wait for is still worth sending. Its answer is deliberately dropped.
   *
   * Two callers use this: a prepare whose answer arrived after the reader left,
   * and a prepare whose answer is an outcome rather than a preview but still
   * named a handle. In both cases the handle is one this side will never spend,
   * so releasing it is the only way the engine stops holding it.
   *
   * @param id the conversation the preview belongs to
   * @param previewId the handle to release
   */
  function releaseAbandoned(id: string, previewId: string): void {
    void answer(() => commands.cancel({ conversationId: id, prepareId: previewId }));
  }

  async function prepare(conversationIdArg: string, agentId: string): Promise<CompactionPhase> {
    if (cancelInFlight) {
      // A cancel is spending this conversation's handle. Starting a prepare now
      // would race it, and whichever call the engine answers second is a fact
      // about a preview the reader does not hold.
      log("COMPACTION_PREPARE_DURING_CANCEL");

      return phase;
    }

    if (phase.kind === "preparing") {
      log("COMPACTION_PREPARE_IN_FLIGHT");

      return phase;
    }

    if (phase.kind === "committing") {
      log("COMPACTION_PREPARE_DURING_COMMIT");

      return phase;
    }

    generation += 1;
    const attempt = generation;
    const id = conversationIdArg;

    conversationId = id;
    cancelInFlight = false;
    publish({ kind: "preparing" });

    const result = await answer(() => commands.prepare({ conversationId: id, agentId }));

    if (attempt !== generation) {
      // The reader left (or reset) while this call was in flight. A handle that
      // arrives now is not theirs to keep: drop the answer and release the engine
      // side.
      if (result.kind === "preview") {
        log("COMPACTION_STALE_PREVIEW_DISCARDED");
        releaseAbandoned(id, result.preview.prepareId);
      } else if (result.kind === "failed" && result.failure.pendingPrepareId !== undefined) {
        log("COMPACTION_STALE_PREVIEW_DISCARDED");
        releaseAbandoned(id, result.failure.pendingPrepareId);
      }

      return phase;
    }

    // A prepare that answers "nothing to compact" from a zero-row success still
    // named a handle the engine holds pending. Nothing downstream spends it -- a
    // phase that is not a preview has no commit to send -- so it is released
    // here, best effort. The phase stays the failure the panel draws: one
    // outcome, not an empty picker.
    if (result.kind === "failed" && result.failure.pendingPrepareId !== undefined) {
      log("COMPACTION_UNUSED_PREVIEW_RELEASED");
      releaseAbandoned(id, result.failure.pendingPrepareId);
    }

    publish(result);

    return phase;
  }

  async function commit(blockIndex?: number): Promise<CompactionPhase> {
    if (cancelInFlight) {
      log("COMPACTION_COMMIT_DURING_CANCEL");

      return phase;
    }

    if (phase.kind !== "preview") {
      log("COMPACTION_COMMIT_WITHOUT_PREVIEW");

      return phase;
    }

    const preview = phase.preview;
    const chosen = blockIndex ?? preview.suggestionIndex;

    if (chosen === null) {
      // The engine named no row this table has, and the reader named none: the
      // only honest options are "send nothing" and "say why". A request without
      // an index would silently compress by rate instead. This is a refusal by
      // this side, not an engine fault, so it gets its own kind rather than
      // `unknown`: nothing failed, the reader still has to pick a row.
      log("COMPACTION_COMMIT_NO_ROW");
      publish(localFailure("no-row-chosen"));

      return phase;
    }

    const id = conversationId;

    if (id === null) {
      // A preview cannot exist without a conversation, so this is a store bug.
      log("COMPACTION_COMMIT_WITHOUT_PREVIEW");
      publish(localFailure("unknown"));

      return phase;
    }

    generation += 1;
    const attempt = generation;

    // The handle is single use: the moment a commit is attempted, the preview is
    // no longer offered to another commit. Its content is kept in the phase so
    // the panel can keep drawing the table while the answer travels.
    publish({ kind: "committing", preview });

    const result = await answer(() =>
      commands.commit({ conversationId: id, prepareId: preview.prepareId, blockIndex: chosen }),
    );

    if (attempt !== generation) return phase;

    publish(result);

    return phase;
  }

  async function cancel(): Promise<CompactionPhase> {
    // A cancel already travelling is the duplicate this call would be: the first
    // one is spending the handle, and this one has nothing left to release. The
    // check comes first because a cancel in flight publishes `preparing` below,
    // so the arm test further down could not tell the two situations apart.
    if (cancelInFlight) return phase;

    if (phase.kind === "committing") {
      log("COMPACTION_CANCEL_DURING_COMMIT");

      return phase;
    }

    if (phase.kind === "preparing") {
      // No handle exists yet, so there is nothing to cancel on the engine. The
      // reader is leaving; the answer is discarded when it arrives.
      generation += 1;
      cancelInFlight = false;
      publish(IDLE);

      return phase;
    }

    if (phase.kind !== "preview") {
      // A receipt or a failure has nothing pending: leaving the panel is a local
      // act, and no command is worth sending for it.
      generation += 1;
      cancelInFlight = false;
      publish(IDLE);

      return phase;
    }

    const id = conversationId;

    if (id === null) {
      generation += 1;
      publish(IDLE);

      return phase;
    }

    const preview = phase.preview;

    cancelInFlight = true;
    generation += 1;
    const attempt = generation;

    // The handle is being spent, so the preview's controls must not stay on
    // offer while the request travels: a confirm pressed now would be refused by
    // this store and read as a button that does nothing. `preparing` is the arm
    // that already means "a step is in flight" to every surface a phase reaches.
    publish({ kind: "preparing" });

    const result = await answer(() =>
      commands.cancel({ conversationId: id, prepareId: preview.prepareId }),
    );

    cancelInFlight = false;

    if (attempt !== generation) return phase;

    publish(result);

    return phase;
  }

  function reset(): void {
    generation += 1;
    cancelInFlight = false;
    conversationId = null;
    publish(IDLE);
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);

    return (): void => {
      listeners.delete(listener);
    };
  }

  return {
    getSnapshot: (): CompactionPhase => phase,
    subscribe,
    prepare,
    commit,
    cancel,
    reset,
  };
}
