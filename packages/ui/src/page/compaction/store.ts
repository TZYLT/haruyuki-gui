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
 *
 * Why a cut point named before the preview is checked by its message
 *   A caller may name the block it wants kept before any preview exists, and that
 *   name is a request about a table nobody has seen yet. A number cannot carry it:
 *   the preview's table is the reader's numbering table merged with the topics the
 *   summarizer proposed, renumbered oldest first, so the same block can sit at a
 *   different number after the answer. What survives is the message the block
 *   keeps, which is why a selection carries `boundaryMessageId` and the answered
 *   preview is searched for that identity -- never for the number.
 *
 *   When the identity cannot be located -- the view did not project it, no row
 *   carries it, or two rows do -- the store drops the preview whole, releases its
 *   handle, and publishes a refusal. It never falls back to the number, to the
 *   engine's suggestion, or to any other row: the reader asked for one segment,
 *   and the honest answers are that segment or an explanation.
 */

import type {
  CompactionBlockView,
  CompactionFailure,
  CompactionPhase,
} from "@haruyuki/core/compaction";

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
 * - `COMPACTION_PRESELECT_UNRESOLVED` - a selection was named without a usable
 *   identity (an empty message id or a number below one); nothing was asked.
 * - `COMPACTION_PRESELECT_UNIDENTIFIED` - the answered preview does not project
 *   the identity of its rows, so no selection can be located in it; the answer
 *   was dropped and its handle released.
 * - `COMPACTION_PRESELECT_AMBIGUOUS` - the answered preview carries the selected
 *   identity on more than one row; the answer was dropped and its handle
 *   released.
 * - `COMPACTION_PREVIEW_BLOCK_MISSING` - a selection was named and no row of the
 *   answered preview carries its identity; the answer was dropped and its handle
 *   released.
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
  "COMPACTION_PRESELECT_UNRESOLVED",
  "COMPACTION_PRESELECT_UNIDENTIFIED",
  "COMPACTION_PRESELECT_AMBIGUOUS",
  "COMPACTION_PREVIEW_BLOCK_MISSING",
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

/**
 * A cut point named before the preview existed.
 *
 * The number is the row the reader was looking at, kept so the request can be
 * described; the identity is what the store matches, because a preview renumbers
 * its table and the same message is the only fact that survives. Both come from
 * the caller, which read the table before asking and resolved the number against
 * it.
 */
export interface CompactionBlockSelection {
  /** The 1-based block number in the table the caller read, for description. */
  readonly number: number;
  /** The first message the block keeps; the row's stable identity. */
  readonly boundaryMessageId: string;
}

/**
 * Whether a selection names a block this side can ask about.
 *
 * A request without a usable identity would be answered by the compression rate,
 * which is a different decision from the one the reader made; it is therefore
 * refused before any command is sent, so the caller can keep the reader's input
 * and say why.
 *
 * @param selection the cut point a caller read before the preview
 * @returns whether the store can ask the engine for it
 */
export function isUsableCompactionSelection(selection: CompactionBlockSelection): boolean {
  return (
    Number.isInteger(selection.number) &&
    selection.number >= 1 &&
    selection.boundaryMessageId.trim() !== ""
  );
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
   * @param selection the cut point named before the answer, or omitted for the
   *   engine's own suggestion; the answered preview is searched for its identity,
   *   and a selection that cannot be located there is refused with its handle
   *   released rather than replaced by another row
   * @returns the phase after the attempt
   */
  prepare(
    conversationId: string,
    agentId: string,
    selection?: CompactionBlockSelection,
  ): Promise<CompactionPhase>;
  /**
   * The 1-based row of the current preview that the selection located, or `null`.
   *
   * Read it beside {@link getSnapshot}: it changes only as part of a transition
   * that notifies subscribers, so a surface that reads both in one render sees the
   * row and the preview it belongs to together.
   *
   * @returns the located row, or `null` when no selection was made
   */
  getPreselectedBlockIndex(): number | null;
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
 * The stable identity one preview row carries, when the shared view projects it.
 *
 * The engine names every row by the message it keeps, and the view is being
 * extended with that name. A build whose view carries no such field answers
 * `null` for every row, which the selection path reads as "cannot be located"
 * rather than as a reason to guess another row.
 *
 * @param block one preview row
 * @returns the message the block keeps, or `null` when the view did not say
 */
function blockBoundaryMessageId(block: CompactionBlockView): string | null {
  const value = (block as CompactionBlockView & { readonly boundaryMessageId?: unknown })
    .boundaryMessageId;

  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Where a named identity sits in one preview table, or why it sits nowhere. */
type LocatedRow =
  | { readonly kind: "found"; readonly index: number }
  | { readonly kind: "unidentified" }
  | { readonly kind: "ambiguous" }
  | { readonly kind: "missing" };

/**
 * Find the row that carries one message identity.
 *
 * The number a caller read is deliberately unused here: a preview renumbers its
 * table, so only the identity can say which segment the caller meant. A table
 * with two rows for one identity is not a table this side can pick from, and a
 * table that projects no identity cannot answer at all.
 *
 * @param blocks the answered preview's rows
 * @param boundaryMessageId the message the chosen block keeps
 * @returns the row's own index, or the reason none can be given
 */
function locateSelectedRow(
  blocks: readonly CompactionBlockView[],
  boundaryMessageId: string,
): LocatedRow {
  const matches = blocks.filter((block) => blockBoundaryMessageId(block) === boundaryMessageId);

  if (matches.length > 1) return { kind: "ambiguous" };

  const [match] = matches;

  if (match !== undefined) return { kind: "found", index: match.index };

  // Nothing carries the identity: either this view projects none at all, or it
  // does and the chosen row is gone. Telling the two apart matters in a log.
  return blocks.some((block) => blockBoundaryMessageId(block) !== null)
    ? { kind: "missing" }
    : { kind: "unidentified" };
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
  /**
   * The 1-based row of the current preview that the selection located, or `null`.
   *
   * It lives beside the phase rather than inside it because the phase is the
   * shared vocabulary of every surface: the row is this page's answer to a
   * selection, not a fact the engine reported. It is set only by a prepare this
   * store accepted, so a request the store ignored cannot move the selection of a
   * preview somebody else asked for.
   */
  let preselectedBlockIndex: number | null = null;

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

  async function prepare(
    conversationIdArg: string,
    agentId: string,
    selection?: CompactionBlockSelection,
  ): Promise<CompactionPhase> {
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

    // A selection without an identity is not a question this side can ask: a
    // request without one would be answered by the rate, which is a different
    // decision. Refuse it before the engine is called, and drop the preview this
    // ask would have replaced, since no new one is coming.
    if (selection !== undefined && !isUsableCompactionSelection(selection)) {
      log("COMPACTION_PRESELECT_UNRESOLVED");

      if (phase.kind === "preview" && conversationId !== null) {
        releaseAbandoned(conversationId, phase.preview.prepareId);
      }

      preselectedBlockIndex = null;
      publish(localFailure("block-index-out-of-range"));

      return phase;
    }

    const requested = selection ?? null;
    const id = conversationIdArg;

    generation += 1;
    const attempt = generation;

    conversationId = id;
    cancelInFlight = false;
    // Recorded only now, after every guard: an ask this store refused must not
    // change the selection of the preview it did not ask for. A bare prepare
    // clears it, so a selection is never carried into the next preview.
    preselectedBlockIndex = null;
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

    // A cut point named before the preview existed is located by the message it
    // keeps, never by its number: the answered table renumbers what the caller
    // read. A table that cannot answer for that identity is dropped whole --
    // handle released, failure published -- rather than drawn with another row
    // selected in its place.
    if (result.kind === "preview" && requested !== null) {
      const located = locateSelectedRow(result.preview.blocks, requested.boundaryMessageId);

      if (located.kind !== "found") {
        log(
          located.kind === "unidentified"
            ? "COMPACTION_PRESELECT_UNIDENTIFIED"
            : located.kind === "ambiguous"
              ? "COMPACTION_PRESELECT_AMBIGUOUS"
              : "COMPACTION_PREVIEW_BLOCK_MISSING",
        );
        releaseAbandoned(id, result.preview.prepareId);
        preselectedBlockIndex = null;
        publish(localFailure("block-index-out-of-range"));

        return phase;
      }

      preselectedBlockIndex = located.index;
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
    // The preview is being decided on: the row a caller named described this
    // table, and it is no longer a question once a commit or a refusal starts.
    preselectedBlockIndex = null;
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

    // Every path below leaves the preview: the row a command named described a
    // table that is no longer on offer.
    preselectedBlockIndex = null;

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
    preselectedBlockIndex = null;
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
    getPreselectedBlockIndex: (): number | null => preselectedBlockIndex,
    subscribe,
    prepare,
    commit,
    cancel,
    reset,
  };
}
