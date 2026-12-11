/**
 * The dream page: one scroll axis, four sections, and nothing that decides what
 * the engine said.
 *
 * ## What it draws, in the order a reader needs it
 *
 * Status first, because "is it on, is one running, when does the next one
 * happen" is the question the page exists to answer. Settings second, because it
 * is what changes that answer. The note queue third, because it is the input the
 * next run reads. The manual run last, as an action rather than a reading.
 *
 * ## The four rules this surface is built around
 *
 * - **Unknown is written as unknown.** A reading the page has not obtained draws
 *   the word, not a default: an empty status area would read as "disabled" and a
 *   zero budget would read as a setting nobody made. `null` inside a read value
 *   keeps the engine's own meaning (no run recorded, no idle window due).
 * - **A declined run is drawn as a decline.** The engine's successful reply with
 *   `started: false` and a reason arrives as a refusal, and it is announced with
 *   the page's own "no run started" sentence plus the engine's words. It is never
 *   painted as a started run and never as a broken link.
 * - **A save is proven by a read.** The write's answer is a receipt; the values
 *   drawn after a save are the ones the confirming read reported. A read that
 *   fails leaves the reader's draft alone and says the save could not be
 *   confirmed, rather than showing the numbers they typed as if they had landed.
 *   The same rule covers the note queue and the manual run: a clear paints an
 *   empty queue only after a read says so, and a run's state is the reading that
 *   follows it rather than the receipt.
 * - **A refusal of input never becomes a request.** An invalid or over-ceiling
 *   budget, an empty note, a note over the limit and a full queue are refused in
 *   place; the test asserts the host verb was never called, not merely that the
 *   page said no.
 *
 * ## Why the copy is injected
 *
 * Every sentence comes from {@link dreamTranslator}, whose default is this
 * module's English sheet. A host that supplies `copy` gets its own language; a host
 * that does not still gets readable English. Nothing user-facing is inlined in
 * JSX, which is the shape the repository's i18n lint rule enforces.
 *
 * ## Why the scope is a key
 *
 * The queue and the status belong to one agent and one conversation. A host that
 * switches agent or reconnect generation changes `scopeKey`; the page starts over
 * -- empty readings, no draft, no notices -- and drops answers that belong to the
 * scope that was left. Drawing one agent's notes under another's heading is the
 * failure this key exists to make impossible, not a cosmetic issue.
 *
 * ## Layout
 *
 * The page renders its own {@link PageSurface} with `scroll="surface"`. That one
 * decision is the single-scroll-axis promise: the body scrolls, the sections do
 * not, and a narrow window gets one scrollbar rather than two.
 */

import { useEffect, useId, useRef, useState, type ReactElement } from "react";

import { Button, Input, Skeleton, Switch } from "../../components/index.js";
import { PageSurface } from "../PageSurface.js";
import {
  type DreamFailureView,
  type DreamInstantFormatter,
  type DreamOutcome,
  type DreamPageProps,
  type DreamReading,
  type DreamRunOpenRequest,
  type DreamRunOpenView,
  type DreamSettingsView,
  type DreamStatusView,
} from "./contract.js";
import { dreamTranslator, type DreamTranslate } from "./copy.js";
import { DreamNotesSection } from "./notes-section.js";
import {
  Notice,
  ReadingError,
  Row,
  defaultFormatInstant,
  failureLines,
  refusalSentence,
} from "./parts.js";
import { DreamRunSection } from "./run-section.js";
import {
  beginDreamAddNote,
  beginDreamClearNotes,
  beginDreamRemoveNote,
  beginDreamRun,
  beginDreamSettingsSave,
  dreamBeginLoad,
  dreamCanClearNotes,
  dreamRefreshNotes,
  dreamRefreshSettings,
  dreamRefreshStatus,
  editDreamBudgetText,
  editDreamNoteText,
  editDreamRunBudgetText,
  initialDreamPageState,
  settleDreamAddNote,
  settleDreamClearNotes,
  settleDreamRemoveNote,
  settleDreamRun,
  settleDreamSettingsWrite,
  settleNotesRead,
  settleSettingsRead,
  settleStatusRead,
  toggleDreamEnabled,
  toggleDreamTier,
  type DreamEffect,
  type DreamPageState,
  type DreamTransition,
} from "./state.js";
import { ensureDreamStyles } from "./styles.js";

/* ------------------------------------------------------------------------- */
/* Status                                                                    */
/* ------------------------------------------------------------------------- */

/** What the page currently knows about the "open that run" request. */
export type RunOpenState =
  | { readonly kind: "idle" }
  | { readonly kind: "opening" }
  | { readonly kind: "opened"; readonly readOnly: boolean }
  | { readonly kind: "missing"; readonly reason: "no-record" | "no-run" | "read-failed" }
  | { readonly kind: "failed"; readonly failure: DreamFailureView };

/** Props of {@link DreamStatusSection}. */
export interface DreamStatusSectionProps {
  readonly reading: DreamReading<DreamStatusView>;
  readonly copy: DreamTranslate;
  readonly formatInstant: DreamInstantFormatter;
  readonly onRefresh: () => void;
  /** Whether the host can open a recorded run's transcript. */
  readonly canOpenRun: boolean;
  /** What the last open request produced. */
  readonly runOpen: RunOpenState;
  /** Ask the host to open the newest recorded run's transcript. */
  readonly onOpenRun: () => void;
}

/**
 * Draw the outcome of one "open that run" request.
 *
 * "Opened" is the host's answer that the transcript is now in front of the
 * reader; the page cannot draw that transcript itself. "Missing" is a fact about
 * the engine, and the reason is drawn as the engine's records support it.
 *
 * @param runOpen the request state
 * @param copy the translator
 * @returns the notice, or `null` when there is nothing to say
 */
function runOpenNotice(runOpen: RunOpenState, copy: DreamTranslate): ReactElement | null {
  if (runOpen.kind === "opened") {
    return (
      <Notice tone="success" title={copy("status.openedRun")} testId="dream-run-open-notice" />
    );
  }

  if (runOpen.kind === "missing") {
    return (
      <Notice
        tone="warning"
        title={copy("status.openMissing")}
        detail={[runOpen.reason]}
        testId="dream-run-open-notice"
      />
    );
  }

  if (runOpen.kind === "failed") {
    return (
      <Notice
        tone="danger"
        title={copy("status.openFailed")}
        detail={failureLines(copy, runOpen.failure)}
        testId="dream-run-open-notice"
      />
    );
  }

  return null;
}

/**
 * The status section.
 *
 * The four rows are drawn even when nothing has been read: the reader learns what
 * the page can report, and every value says "Unknown" rather than disappearing. A
 * live run adds its own figures beside it; a known-but-absent run says so with a
 * sentence, because silence would be indistinguishable from an unread value.
 *
 * "Open that run" appears only when a recorded run exists and the host injected a
 * verb for it: an entry point that would do nothing is not an entry point.
 *
 * @param props the reading, wording, refresh verb and the open-run verb
 * @returns the section
 */
export function DreamStatusSection({
  reading,
  copy,
  formatInstant,
  onRefresh,
  canOpenRun,
  runOpen,
  onOpenRun,
}: DreamStatusSectionProps): ReactElement {
  const headingId = useId();
  const value = reading.kind === "ready" ? reading.value : null;
  const unknown = copy("unknown");

  const enabled = value === null ? unknown : copy(value.enabled ? "status.on" : "status.off");

  let running: string = unknown;

  if (value !== null) {
    running =
      value.running === null
        ? copy("status.notRunning")
        : copy("status.runningSince", { at: formatInstant(value.running.startedAt) });
  }

  let lastRun: string = unknown;

  if (value !== null) {
    lastRun =
      value.lastRun === null
        ? copy("status.noLastRun")
        : copy("status.lastRunEntry", {
            status: value.lastRun.status,
            trigger: value.lastRun.triggerSource,
            at: formatInstant(value.lastRun.endedAt ?? value.lastRun.startedAt),
          });
  }

  let nextEligible: string = unknown;

  if (value !== null) {
    nextEligible =
      value.nextEligibleAt === null
        ? copy("status.noNextEligible")
        : copy("status.nextEligibleAt", { at: formatInstant(value.nextEligibleAt) });
  }

  return (
    <section className="hz-dream__section" aria-labelledby={headingId} data-testid="dream-status">
      <h2 className="hz-dream__heading" id={headingId}>
        {copy("status.heading")}
      </h2>

      {reading.kind === "loading" ? (
        <Skeleton height={16} count={3} />
      ) : reading.kind === "error" ? (
        <ReadingError failure={reading.failure} copy={copy} onRetry={onRefresh} />
      ) : (
        <div className="hz-dream__rows">
          <Row label={copy("status.enabled")} value={enabled} />
          <Row label={copy("status.running")} value={running} />
          <Row label={copy("status.lastRun")} value={lastRun} />
          <Row label={copy("status.nextEligible")} value={nextEligible} />
          {value !== null && value.running !== null ? (
            <>
              <Row
                label={copy("status.runningUsage")}
                value={`${value.running.spentTokens} / ${value.running.budgetTokens}`}
              />
              <Row
                label={copy("status.runningTier")}
                value={value.running.tier ?? copy("unknown")}
              />
            </>
          ) : null}
        </div>
      )}

      <div className="hz-dream__actions">
        <Button
          variant="secondary"
          size="sm"
          loading={reading.kind === "loading"}
          onClick={onRefresh}
        >
          {copy("status.refresh")}
        </Button>
        {canOpenRun ? (
          <Button
            variant="secondary"
            size="sm"
            loading={runOpen.kind === "opening"}
            disabled={runOpen.kind === "opening"}
            onClick={onOpenRun}
            data-testid="dream-open-run"
          >
            {runOpen.kind === "opening" ? copy("status.opening") : copy("status.openRun")}
          </Button>
        ) : null}
      </div>

      {runOpenNotice(runOpen, copy)}
    </section>
  );
}

/* ------------------------------------------------------------------------- */
/* Settings                                                                  */
/* ------------------------------------------------------------------------- */

/** Props of {@link DreamSettingsSection}. */
export interface DreamSettingsSectionProps {
  readonly reading: DreamReading<DreamSettingsView>;
  readonly state: DreamPageState;
  readonly copy: DreamTranslate;
  readonly writable: boolean;
  readonly onRefresh: () => void;
  readonly onEditBudget: (text: string) => void;
  readonly onToggleEnabled: (enabled: boolean) => void;
  readonly onToggleTier: (tier: string, on: boolean) => void;
  readonly onSave: () => void;
}

/**
 * The settings section.
 *
 * The budget field is text, not a number input: a number input silently strips a
 * value the browser cannot parse, and this page's promise is that an invalid
 * value is refused with a sentence rather than quietly replaced. The draft is the
 * reader's until a save is confirmed by a read, which is why the confirming
 * values replace it and a failed read does not.
 *
 * @param props the reading, draft, wording and the page's verbs
 * @returns the section
 */
export function DreamSettingsSection({
  reading,
  state,
  copy,
  writable,
  onRefresh,
  onEditBudget,
  onToggleEnabled,
  onToggleTier,
  onSave,
}: DreamSettingsSectionProps): ReactElement {
  const headingId = useId();
  const budgetId = useId();
  const budgetHintId = useId();
  const tiersId = useId();
  const draft = state.draft;
  const notice = state.settingsNotice;
  const budgetRefused =
    notice !== null && notice.kind === "refused" && notice.reason === "budget-not-positive";

  return (
    <section className="hz-dream__section" aria-labelledby={headingId} data-testid="dream-settings">
      <h2 className="hz-dream__heading" id={headingId}>
        {copy("settings.heading")}
      </h2>

      {reading.kind === "loading" && draft === null ? (
        <Skeleton height={16} count={3} />
      ) : reading.kind === "error" && draft === null ? (
        <ReadingError failure={reading.failure} copy={copy} onRetry={onRefresh} />
      ) : draft === null ? (
        <p className="hz-dream__muted">{copy("unknown")}</p>
      ) : (
        <>
          <Switch
            checked={draft.enabled}
            onChange={onToggleEnabled}
            label={copy("settings.enabled")}
            disabled={!writable || state.savingSettings}
          />

          <div className="hz-dream__field">
            <label className="hz-dream__field-label" htmlFor={budgetId}>
              {copy("settings.budget")}
            </label>
            <Input
              className="hz-dream__budget"
              id={budgetId}
              value={draft.budgetText}
              onChange={onEditBudget}
              inputMode="numeric"
              disabled={!writable || state.savingSettings}
              invalid={budgetRefused}
              aria-describedby={budgetHintId}
              data-testid="dream-budget"
            />
            <p className="hz-dream__muted" id={budgetHintId}>
              {copy("settings.budgetHint")}
            </p>
          </div>

          <div className="hz-dream__field">
            <span className="hz-dream__field-label" id={tiersId}>
              {copy("settings.tiers")}
            </span>
            <div className="hz-dream__tiers" role="group" aria-labelledby={tiersId}>
              {Object.keys(draft.tiers).map((tier) => (
                <Switch
                  key={tier}
                  checked={draft.tiers[tier] === true}
                  onChange={(on) => onToggleTier(tier, on)}
                  label={tier}
                  disabled={!writable || state.savingSettings}
                />
              ))}
            </div>
          </div>

          <div className="hz-dream__actions">
            <Button
              variant="primary"
              onClick={onSave}
              disabled={!writable}
              loading={state.savingSettings}
              data-testid="dream-save"
            >
              {state.savingSettings ? copy("settings.saving") : copy("settings.save")}
            </Button>
          </div>

          {!writable ? <p className="hz-dream__muted">{copy("settings.unavailable")}</p> : null}

          {notice === null ? null : notice.kind === "saved" ? (
            <Notice tone="success" title={copy("settings.saved")} testId="dream-settings-notice" />
          ) : notice.kind === "refused" ? (
            <Notice
              tone="danger"
              title={refusalSentence(copy, notice.reason)}
              testId="dream-settings-notice"
            />
          ) : notice.kind === "failed" ? (
            <Notice
              tone="danger"
              title={copy("settings.saveFailed")}
              detail={failureLines(copy, notice.failure)}
              testId="dream-settings-notice"
            />
          ) : (
            <Notice
              tone="warning"
              title={copy("settings.unconfirmed")}
              detail={failureLines(copy, notice.failure).slice(1)}
              testId="dream-settings-notice"
            />
          )}
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------- */
/* The page                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The dream page.
 *
 * The component executes the requests its state transitions produce and settles
 * each answer back into the state; it never decides what an answer means. Answers
 * that arrive after `scopeKey` changed are dropped, because they belong to the
 * scope that was left.
 *
 * Requests are dispatched through `queueMicrotask` rather than called inline so a
 * transition's own state update is committed before its effect runs; the effect
 * then reads a settled state and a fresh scope generation.
 *
 * @param props the host's verbs, wording and presentation
 * @returns the page
 */
export function DreamPage({
  actions,
  t: translate,
  formatInstant,
  scopeKey,
}: DreamPageProps): ReactElement {
  ensureDreamStyles();

  const copy = dreamTranslator(translate);
  const format = formatInstant ?? defaultFormatInstant;
  const [state, setState] = useState<DreamPageState>(initialDreamPageState);
  const stateRef = useRef(state);
  // Kept in step with the render *and* with each applied transition, so a
  // transition's effects chain onto the state that transition just produced
  // rather than onto the last committed paint.
  stateRef.current = state;
  // Bumped when the bound scope changes. Every request captures the value it
  // started under and drops its answer when it no longer matches.
  const generation = useRef(0);
  const [seenScopeKey, setSeenScopeKey] = useState(scopeKey);
  // A transient request, not a reading: it answers "what did opening that run
  // do", and belongs to the scope that asked. A scope change forgets it.
  const [runOpen, setRunOpen] = useState<RunOpenState>({ kind: "idle" });

  if (seenScopeKey !== scopeKey) {
    setSeenScopeKey(scopeKey);
    generation.current += 1;
    // During render, before paint: one scope's draft, notices and queue must never
    // be drawn under another's heading, not even for one frame.
    setState(initialDreamPageState());
    setRunOpen({ kind: "idle" });
  }

  /**
   * Ask the host to open the newest recorded run's transcript.
   *
   * The request names the run the status reading reported; the host resolves the
   * record and navigates, because only it can reach the hidden records and the
   * transcript surface. An answer that arrives after the scope changed is
   * dropped, like every other answer on this page.
   */
  function openNewestRun(): void {
    const open = actions.openRun;
    const last =
      stateRef.current.status.kind === "ready" ? stateRef.current.status.value.lastRun : null;

    if (open === undefined || last === null) return;

    const request: DreamRunOpenRequest = {
      runId: last.runId,
      status: last.status,
      triggerSource: last.triggerSource,
      startedAt: last.startedAt,
      endedAt: last.endedAt,
    };
    const at = generation.current;

    setRunOpen({ kind: "opening" });

    const settleOpen = (outcome: DreamOutcome<DreamRunOpenView>): void => {
      if (generation.current !== at) return;

      setRunOpen(
        outcome.ok
          ? outcome.value.state === "opened"
            ? { kind: "opened", readOnly: outcome.value.readOnly }
            : { kind: "missing", reason: outcome.value.reason }
          : { kind: "failed", failure: outcome.failure },
      );
    };

    void open(request).then(settleOpen, () => {
      settleOpen({
        ok: false,
        failure: { kind: "transport", message: copy("status.openFailed"), engineText: null },
      });
    });
  }

  /**
   * Commit one transition and run the requests it implies.
   *
   * @param next the transition to apply
   */
  function apply(next: DreamTransition): void {
    stateRef.current = next.state;
    setState(next.state);

    const at = generation.current;

    for (const effect of next.effects) {
      queueMicrotask(() => execute(effect, at));
    }
  }

  /**
   * Settle one answer, if it still belongs to the current scope.
   *
   * @param at the generation the request started under
   * @param outcome the answer
   * @param step the pure transition that folds it into the state
   */
  function settle<T>(
    at: number,
    outcome: DreamOutcome<T>,
    step: (current: DreamPageState, answer: DreamOutcome<T>) => DreamTransition,
  ): void {
    if (generation.current !== at) return;

    apply(step(stateRef.current, outcome));
  }

  /**
   * Perform one request and settle its answer.
   *
   * A verb the host did not supply is skipped: the transitions that ask for one
   * are only reachable from a control that is disabled or absent when the verb is
   * missing, so this is a guard rather than a state a reader can reach.
   *
   * @param effect the request
   * @param at the generation it belongs to
   */
  function execute(effect: DreamEffect, at: number): void {
    if (generation.current !== at) return;

    switch (effect.kind) {
      case "read-status":
        void actions.readStatus().then((outcome) => settle(at, outcome, settleStatusRead));
        break;
      case "read-settings":
        void actions.readSettings().then((outcome) => settle(at, outcome, settleSettingsRead));
        break;
      case "read-notes":
        void actions.readNotes().then((outcome) => settle(at, outcome, settleNotesRead));
        break;
      case "write-settings": {
        const write = actions.writeSettings;
        if (write === undefined) break;
        void write(effect.patch).then((outcome) => settle(at, outcome, settleDreamSettingsWrite));
        break;
      }
      case "add-note": {
        const add = actions.addNote;
        if (add === undefined) break;
        void add(effect.text, effect.queuedNotes).then((outcome) =>
          settle(at, outcome, settleDreamAddNote),
        );
        break;
      }
      case "remove-note": {
        const remove = actions.removeNote;
        if (remove === undefined) break;
        void remove(effect.noteId).then((outcome) => settle(at, outcome, settleDreamRemoveNote));
        break;
      }
      case "clear-notes": {
        const clear = actions.clearNotes;
        if (clear === undefined) break;
        void clear().then((outcome) => settle(at, outcome, settleDreamClearNotes));
        break;
      }
      case "run-now": {
        const start = actions.runNow;
        if (start === undefined) break;
        void start(effect.budgetTokens).then((outcome) => settle(at, outcome, settleDreamRun));
        break;
      }
      default:
        break;
    }
  }

  // One load per scope. The dependency is `scopeKey` alone on purpose: a host that
  // switches agent starts over, while a host that only re-renders does not. The
  // verbs are read from the render that scheduled the request, which is the render
  // bound to that same scope.
  useEffect(() => {
    const next = dreamBeginLoad(stateRef.current);
    stateRef.current = next.state;
    setState(next.state);

    const at = generation.current;

    for (const effect of next.effects) queueMicrotask(() => execute(effect, at));
  }, [scopeKey]);

  const clearable =
    actions.clearNotes !== undefined &&
    (state.clearingNotes || (state.notes.kind === "ready" && state.notes.value.length > 0));
  const lastRun = state.status.kind === "ready" ? state.status.value.lastRun : null;
  const canOpenRun = actions.openRun !== undefined && lastRun !== null;

  return (
    <PageSurface title={copy("title")} scroll="surface">
      <div className="hz-dream" data-testid="dream-page">
        <DreamStatusSection
          reading={state.status}
          copy={copy}
          formatInstant={format}
          onRefresh={() => apply(dreamRefreshStatus(stateRef.current))}
          canOpenRun={canOpenRun}
          runOpen={runOpen}
          onOpenRun={openNewestRun}
        />

        <DreamSettingsSection
          reading={state.settings}
          state={state}
          copy={copy}
          writable={actions.writeSettings !== undefined}
          onRefresh={() => apply(dreamRefreshSettings(stateRef.current))}
          onEditBudget={(text) => setState((current) => editDreamBudgetText(current, text))}
          onToggleEnabled={(enabled) => setState((current) => toggleDreamEnabled(current, enabled))}
          onToggleTier={(tier, on) => setState((current) => toggleDreamTier(current, tier, on))}
          onSave={() => apply(beginDreamSettingsSave(stateRef.current))}
        />

        <DreamNotesSection
          reading={state.notes}
          state={state}
          copy={copy}
          formatInstant={format}
          addable={actions.addNote !== undefined}
          removable={actions.removeNote !== undefined}
          clearable={clearable}
          onRefresh={() => apply(dreamRefreshNotes(stateRef.current))}
          onEditText={(text) => setState((current) => editDreamNoteText(current, text))}
          onAdd={() => apply(beginDreamAddNote(stateRef.current))}
          onRemove={(noteId) => apply(beginDreamRemoveNote(stateRef.current, noteId))}
          onClear={() => apply(beginDreamClearNotes(stateRef.current))}
        />

        <DreamRunSection
          state={state}
          copy={copy}
          available={actions.runNow !== undefined}
          onRun={() => apply(beginDreamRun(stateRef.current))}
          onEditBudget={(text) => setState((current) => editDreamRunBudgetText(current, text))}
        />
      </div>
    </PageSurface>
  );
}
