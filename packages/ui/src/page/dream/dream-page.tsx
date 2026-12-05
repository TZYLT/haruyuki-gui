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
 * - **A refusal of input never becomes a request.** An invalid budget, an empty
 *   note, a note over the limit and a full queue are refused in place; the test
 *   asserts the host verb was never called, not merely that the page said no.
 *
 * ## Why the copy is injected
 *
 * Every sentence comes from {@link dreamTranslator}, whose default is this
 * module's English sheet. A host that supplies `t` gets its own language; a host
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

import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";

import { Button, EmptyState, ErrorState, Input, Skeleton, Switch } from "../../components/index.js";
import { PageSurface } from "../PageSurface.js";
import {
  DREAM_NOTE_MAX_CHARS,
  DREAM_NOTE_QUEUE_LIMIT,
  type DreamFailureKind,
  type DreamFailureView,
  type DreamInstantFormatter,
  type DreamNoteView,
  type DreamOutcome,
  type DreamPageProps,
  type DreamReading,
  type DreamSettingsView,
  type DreamStatusView,
} from "./contract.js";
import { dreamTranslator, type DreamCopyKey, type DreamTranslate } from "./copy.js";
import {
  beginDreamAddNote,
  beginDreamRemoveNote,
  beginDreamRun,
  beginDreamSettingsSave,
  dreamBeginLoad,
  dreamQueueFull,
  dreamRefreshNotes,
  dreamRefreshSettings,
  dreamRefreshStatus,
  dreamRunBlockedReason,
  editDreamBudgetText,
  editDreamNoteText,
  initialDreamPageState,
  settleDreamAddNote,
  settleDreamRemoveNote,
  settleDreamRun,
  settleDreamSettingsWrite,
  settleNotesRead,
  settleSettingsRead,
  settleStatusRead,
  toggleDreamEnabled,
  toggleDreamTier,
  type DreamDraftRefusal,
  type DreamEffect,
  type DreamPageState,
  type DreamTransition,
} from "./state.js";
import { ensureDreamStyles } from "./styles.js";

/** Which message key names each failure kind. */
const FAILURE_KEY: Readonly<Record<DreamFailureKind, DreamCopyKey>> = {
  refused: "failure.refused",
  transport: "failure.transport",
  permission: "failure.permission",
  engine: "failure.engine",
  invalid: "failure.invalid",
  malformed: "failure.malformed",
};

/** Which message key names each draft refusal. */
const REFUSAL_KEY: Readonly<Record<DreamDraftRefusal, DreamCopyKey>> = {
  "budget-not-positive": "validation.budget",
  "note-empty": "validation.noteEmpty",
  "note-too-long": "validation.noteTooLong",
  "queue-full": "validation.queueFull",
};

/**
 * The default instant presentation.
 *
 * Deliberately locale-neutral: a page that formatted with the ambient locale
 * would make its own rendering depend on the machine, and a timestamp here is a
 * diagnostic fact rather than a sentence. A host that wants local time injects
 * {@link DreamInstantFormatter}. An unparseable reading is drawn verbatim, not as
 * "Invalid Date", because the string is still the engine's answer.
 *
 * @param instant milliseconds since the epoch, or an ISO string from a reading
 * @returns the formatted instant
 */
function defaultFormatInstant(instant: number | string): string {
  const date = new Date(instant);

  if (Number.isNaN(date.getTime())) return String(instant);

  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Resolve a draft refusal into the sentence that explains it.
 *
 * @param t the page's translator
 * @param reason why the draft was refused
 * @returns the sentence shown beside the control
 */
function refusalSentence(t: DreamTranslate, reason: DreamDraftRefusal): string {
  switch (reason) {
    case "note-too-long":
      return t("validation.noteTooLong", { limit: DREAM_NOTE_MAX_CHARS });
    case "queue-full":
      return t("validation.queueFull", { limit: DREAM_NOTE_QUEUE_LIMIT });
    default:
      return t(REFUSAL_KEY[reason]);
  }
}

/**
 * The failure's own sentences: its headline, the host's message, the engine's words.
 *
 * @param t the page's translator
 * @param failure the failure to describe
 * @returns the lines, headline first
 */
function failureLines(t: DreamTranslate, failure: DreamFailureView): string[] {
  const lines = [t(FAILURE_KEY[failure.kind])];

  if (failure.message.trim() !== "") lines.push(failure.message);

  if (failure.engineText !== null && failure.engineText !== failure.message) {
    lines.push(failure.engineText);
  }

  return lines;
}

/**
 * The detail sentence for an {@link ErrorState}, or `undefined` when the headline
 * already says everything.
 *
 * @param t the page's translator
 * @param failure the failure to describe
 * @returns the remaining sentences joined, or `undefined`
 */
function failureDetail(t: DreamTranslate, failure: DreamFailureView): string | undefined {
  const detail = failureLines(t, failure).slice(1).join("\n");

  return detail === "" ? undefined : detail;
}

/** One label/value pair in a reading's table. */
function Row({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReactNode;
}): ReactElement {
  return (
    <>
      <p className="hz-dream__row-label">{label}</p>
      <p className="hz-dream__row-value">{value}</p>
    </>
  );
}

/** A block of sentences under a title; the engine's text stays verbatim. */
function Notice({
  tone,
  title,
  detail,
  testId,
}: {
  readonly tone: "success" | "warning" | "danger";
  readonly title: string;
  readonly detail?: readonly string[];
  readonly testId: string;
}): ReactElement {
  return (
    <div
      className="hz-dream__notice"
      data-tone={tone}
      role={tone === "danger" ? "alert" : "status"}
      data-testid={testId}
    >
      <p className="hz-dream__notice-title">{title}</p>
      {detail?.map((line, index) => (
        // The same sentence may repeat across failures; the index keeps the pair unique.
        <p className="hz-dream__detail" key={`${index}:${line}`}>
          {line}
        </p>
      ))}
    </div>
  );
}

/**
 * Draw a reading's failure with only the sentences that exist.
 *
 * `ErrorState`'s `detail` is optional, which under `exactOptionalPropertyTypes`
 * means "string when present", not "string or undefined". Passing an explicit
 * `undefined` is therefore a type error in a shell that compiles with that flag
 * (the desktop renderer does) even though it is a no-op at runtime. Spreading the
 * property only when a detail sentence exists keeps both contracts true and the
 * rendered element identical: `ErrorState` draws its description paragraph only
 * for a string, so no empty paragraph appears either way.
 *
 * @param props the failure, wording and retry verb
 * @returns the error block
 */
function ReadingError({
  failure,
  t,
  onRetry,
}: {
  readonly failure: DreamFailureView;
  readonly t: DreamTranslate;
  readonly onRetry: () => void;
}): ReactElement {
  const detail = failureDetail(t, failure);

  return (
    <ErrorState
      title={t(FAILURE_KEY[failure.kind])}
      {...(detail === undefined ? {} : { detail })}
      onRetry={onRetry}
    />
  );
}

/* ------------------------------------------------------------------------- */
/* Status                                                                    */
/* ------------------------------------------------------------------------- */

/** Props of {@link DreamStatusSection}. */
export interface DreamStatusSectionProps {
  readonly reading: DreamReading<DreamStatusView>;
  readonly t: DreamTranslate;
  readonly formatInstant: DreamInstantFormatter;
  readonly onRefresh: () => void;
}

/**
 * The status section.
 *
 * The four rows are drawn even when nothing has been read: the reader learns what
 * the page can report, and every value says "Unknown" rather than disappearing. A
 * live run adds its own figures beside it; a known-but-absent run says so with a
 * sentence, because silence would be indistinguishable from an unread value.
 *
 * @param props the reading, wording and refresh verb
 * @returns the section
 */
export function DreamStatusSection({
  reading,
  t,
  formatInstant,
  onRefresh,
}: DreamStatusSectionProps): ReactElement {
  const headingId = useId();
  const value = reading.kind === "ready" ? reading.value : null;
  const unknown = t("unknown");

  const enabled = value === null ? unknown : t(value.enabled ? "status.on" : "status.off");

  let running: ReactNode = unknown;

  if (value !== null) {
    running =
      value.running === null
        ? t("status.notRunning")
        : t("status.runningSince", { at: formatInstant(value.running.startedAt) });
  }

  let lastRun: ReactNode = unknown;

  if (value !== null) {
    lastRun =
      value.lastRun === null
        ? t("status.noLastRun")
        : t("status.lastRunEntry", {
            status: value.lastRun.status,
            trigger: value.lastRun.triggerSource,
            at: formatInstant(value.lastRun.endedAt ?? value.lastRun.startedAt),
          });
  }

  let nextEligible: ReactNode = unknown;

  if (value !== null) {
    nextEligible =
      value.nextEligibleAt === null
        ? t("status.noNextEligible")
        : t("status.nextEligibleAt", { at: formatInstant(value.nextEligibleAt) });
  }

  return (
    <section className="hz-dream__section" aria-labelledby={headingId} data-testid="dream-status">
      <h2 className="hz-dream__heading" id={headingId}>
        {t("status.heading")}
      </h2>

      {reading.kind === "loading" ? (
        <Skeleton height={16} count={3} />
      ) : reading.kind === "error" ? (
        <ReadingError failure={reading.failure} t={t} onRetry={onRefresh} />
      ) : (
        <div className="hz-dream__rows">
          <Row label={t("status.enabled")} value={enabled} />
          <Row label={t("status.running")} value={running} />
          <Row label={t("status.lastRun")} value={lastRun} />
          <Row label={t("status.nextEligible")} value={nextEligible} />
          {value !== null && value.running !== null ? (
            <>
              <Row
                label={t("status.runningUsage")}
                value={`${value.running.spentTokens} / ${value.running.budgetTokens}`}
              />
              <Row label={t("status.runningTier")} value={value.running.tier ?? t("unknown")} />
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
          {t("status.refresh")}
        </Button>
      </div>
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
  readonly t: DreamTranslate;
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
  t,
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
        {t("settings.heading")}
      </h2>

      {reading.kind === "loading" && draft === null ? (
        <Skeleton height={16} count={3} />
      ) : reading.kind === "error" && draft === null ? (
        <ReadingError failure={reading.failure} t={t} onRetry={onRefresh} />
      ) : draft === null ? (
        <p className="hz-dream__muted">{t("unknown")}</p>
      ) : (
        <>
          <Switch
            checked={draft.enabled}
            onChange={onToggleEnabled}
            label={t("settings.enabled")}
            disabled={!writable || state.savingSettings}
          />

          <div className="hz-dream__field">
            <label className="hz-dream__field-label" htmlFor={budgetId}>
              {t("settings.budget")}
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
              {t("settings.budgetHint")}
            </p>
          </div>

          <div className="hz-dream__field">
            <span className="hz-dream__field-label" id={tiersId}>
              {t("settings.tiers")}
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
              {state.savingSettings ? t("settings.saving") : t("settings.save")}
            </Button>
          </div>

          {!writable ? <p className="hz-dream__muted">{t("settings.unavailable")}</p> : null}

          {notice === null ? null : notice.kind === "saved" ? (
            <Notice tone="success" title={t("settings.saved")} testId="dream-settings-notice" />
          ) : notice.kind === "refused" ? (
            <Notice
              tone="danger"
              title={refusalSentence(t, notice.reason)}
              testId="dream-settings-notice"
            />
          ) : notice.kind === "failed" ? (
            <Notice
              tone="danger"
              title={t("settings.saveFailed")}
              detail={failureLines(t, notice.failure)}
              testId="dream-settings-notice"
            />
          ) : (
            <Notice
              tone="warning"
              title={t("settings.unconfirmed")}
              detail={failureLines(t, notice.failure).slice(1)}
              testId="dream-settings-notice"
            />
          )}
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------- */
/* Notes                                                                     */
/* ------------------------------------------------------------------------- */

/** Props of {@link DreamNotesSection}. */
export interface DreamNotesSectionProps {
  readonly reading: DreamReading<readonly DreamNoteView[]>;
  readonly state: DreamPageState;
  readonly t: DreamTranslate;
  readonly formatInstant: DreamInstantFormatter;
  readonly addable: boolean;
  readonly removable: boolean;
  readonly onRefresh: () => void;
  readonly onEditText: (text: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (noteId: string) => void;
}

/** A short excerpt for a remove button's accessible name, never for the row's text. */
function excerpt(text: string): string {
  return text.length <= 60 ? text : `${text.slice(0, 60)}…`;
}

/**
 * The notes section.
 *
 * The composer measures the draft verbatim -- the counter is characters typed,
 * not characters after trimming -- and the add button is refused by the same rule
 * the send path applies. An over-long note is never shortened here; the reader's
 * text stays in the field so they can decide what to cut. The queue cap is drawn
 * as a standing sentence and disables the button, because the engine would refuse
 * the append anyway and a disabled control with a reason beats a failed request.
 *
 * Each row's remove button carries an excerpt in its accessible name so two notes
 * with the same wording are still distinguishable to a screen reader. The excerpt
 * is an accessible name only; the row's own text is never shortened.
 *
 * @param props the reading, draft, wording and the page's verbs
 * @returns the section
 */
export function DreamNotesSection({
  reading,
  state,
  t,
  formatInstant,
  addable,
  removable,
  onRefresh,
  onEditText,
  onAdd,
  onRemove,
}: DreamNotesSectionProps): ReactElement {
  const headingId = useId();
  const noteId = useId();
  const hintId = useId();
  const counterId = useId();
  const notice = state.noteNotice;
  const full = dreamQueueFull(state);
  const notes = reading.kind === "ready" ? reading.value : null;

  return (
    <section className="hz-dream__section" aria-labelledby={headingId} data-testid="dream-notes">
      <h2 className="hz-dream__heading" id={headingId}>
        {t("notes.heading")}
      </h2>

      <p className="hz-dream__muted" id={hintId}>
        {t("notes.hint", { limit: DREAM_NOTE_MAX_CHARS })}
      </p>

      <div className="hz-dream__field">
        <label className="hz-dream__field-label" htmlFor={noteId}>
          {t("notes.label")}
        </label>
        <textarea
          className="hz-dream__note-input"
          id={noteId}
          value={state.noteText}
          onChange={(event) => onEditText(event.target.value)}
          placeholder={t("notes.placeholder")}
          aria-describedby={`${hintId} ${counterId}`}
          data-testid="dream-note-input"
        />
        <p className="hz-dream__counter" id={counterId}>
          {t("notes.counter", { used: state.noteText.length, limit: DREAM_NOTE_MAX_CHARS })}
        </p>
      </div>

      <div className="hz-dream__actions">
        <Button
          variant="primary"
          onClick={onAdd}
          disabled={!addable || state.addingNote || full}
          loading={state.addingNote}
          data-testid="dream-note-add"
        >
          {state.addingNote ? t("notes.adding") : t("notes.add")}
        </Button>
        <Button variant="secondary" onClick={onRefresh} loading={reading.kind === "loading"}>
          {t("notes.refresh")}
        </Button>
      </div>

      {!addable ? <p className="hz-dream__muted">{t("notes.unavailable")}</p> : null}
      {full ? (
        <p className="hz-dream__muted" data-testid="dream-queue-full">
          {t("validation.queueFull", { limit: DREAM_NOTE_QUEUE_LIMIT })}
        </p>
      ) : null}

      {notice === null ? null : notice.kind === "added" ? (
        <Notice tone="success" title={t("notes.added")} testId="dream-notes-notice" />
      ) : notice.kind === "already-gone" ? (
        <Notice tone="warning" title={t("notes.alreadyGone")} testId="dream-notes-notice" />
      ) : notice.kind === "refused" ? (
        <Notice
          tone="danger"
          title={refusalSentence(t, notice.reason)}
          testId="dream-notes-notice"
        />
      ) : (
        <Notice
          tone="danger"
          title={notice.action === "add" ? t("notes.addFailed") : t("notes.removeFailed")}
          detail={failureLines(t, notice.failure)}
          testId="dream-notes-notice"
        />
      )}

      {reading.kind === "loading" ? (
        <Skeleton height={16} count={3} />
      ) : reading.kind === "error" ? (
        <ReadingError failure={reading.failure} t={t} onRetry={onRefresh} />
      ) : notes === null ? (
        <p className="hz-dream__muted">{t("unknown")}</p>
      ) : notes.length === 0 ? (
        <EmptyState title={t("notes.emptyTitle")} description={t("notes.emptyBody")} />
      ) : (
        <ul className="hz-dream__notes" data-testid="dream-note-list">
          {notes.map((note) => (
            <li className="hz-dream__note" key={note.id}>
              <div className="hz-dream__note-body">
                <p className="hz-dream__note-text">{note.text}</p>
                <p className="hz-dream__note-meta">
                  {[note.author, formatInstant(note.createdAt), note.lastOutcome]
                    .filter((part): part is string => part !== null)
                    .join(" · ")}
                </p>
              </div>
              <span className="hz-dream__note-remove">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onRemove(note.id)}
                  disabled={!removable || state.noteBusyId !== null}
                  loading={state.noteBusyId === note.id}
                  aria-label={`${t("notes.remove")}: ${excerpt(note.text)}`}
                >
                  {state.noteBusyId === note.id ? t("notes.removing") : t("notes.remove")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------- */
/* Run                                                                       */
/* ------------------------------------------------------------------------- */

/** Props of {@link DreamRunSection}. */
export interface DreamRunSectionProps {
  readonly state: DreamPageState;
  readonly t: DreamTranslate;
  readonly available: boolean;
  readonly onRun: () => void;
}

/**
 * The manual-run section.
 *
 * The button is disabled while a run is live and while the page's own request is
 * in flight; the hint beside it says which, so a disabled control always has a
 * reason on screen. A started run's follow-up reading is drawn as the state it
 * is; when part of it could not be read, the receipt is still reported as started
 * and the missing part is named rather than guessed.
 *
 * @param props the state, wording and the run verb
 * @returns the section
 */
export function DreamRunSection({
  state,
  t,
  available,
  onRun,
}: DreamRunSectionProps): ReactElement {
  const headingId = useId();
  const blocked = dreamRunBlockedReason(state, available);
  const run = state.run;
  const hint =
    blocked === "unavailable"
      ? t("run.unavailable")
      : blocked === "running"
        ? t("run.inProgress")
        : blocked === "pending"
          ? t("run.running")
          : null;

  return (
    <section className="hz-dream__section" aria-labelledby={headingId} data-testid="dream-run">
      <h2 className="hz-dream__heading" id={headingId}>
        {t("run.heading")}
      </h2>

      <div className="hz-dream__actions">
        <Button
          variant="primary"
          onClick={onRun}
          disabled={blocked !== null}
          loading={run.kind === "pending"}
          data-testid="dream-run-now"
        >
          {run.kind === "pending" ? t("run.running") : t("run.start")}
        </Button>
      </div>

      {hint === null ? null : (
        <p className="hz-dream__run-hint" data-testid="dream-run-hint">
          {hint}
        </p>
      )}

      {run.kind === "started" ? (
        <Notice
          tone="success"
          title={t("run.started")}
          detail={[
            ...(run.runId === null ? [] : [t("run.runId", { id: run.runId })]),
            ...(run.readBackFailures.length === 0 ? [] : [t("run.startedUnread")]),
            ...run.readBackFailures.flatMap((failure) => failureLines(t, failure)),
          ]}
          testId="dream-run-notice"
        />
      ) : run.kind === "refused" ? (
        <Notice
          tone="danger"
          title={t("run.refused")}
          detail={run.reason === "" ? [] : [run.reason]}
          testId="dream-run-notice"
        />
      ) : run.kind === "failed" ? (
        <Notice
          tone="danger"
          title={t("run.failed")}
          detail={[...failureLines(t, run.failure), t("run.outcomeNote")]}
          testId="dream-run-notice"
        />
      ) : null}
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

  const t = dreamTranslator(translate);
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

  if (seenScopeKey !== scopeKey) {
    setSeenScopeKey(scopeKey);
    generation.current += 1;
    // During render, before paint: one scope's draft, notices and queue must never
    // be drawn under another's heading, not even for one frame.
    setState(initialDreamPageState());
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
   * are only reachable from a control that is disabled when the verb is absent,
   * so this is a guard rather than a state a reader can reach.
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
      case "run-now": {
        const start = actions.runNow;
        if (start === undefined) break;
        void start().then((outcome) => settle(at, outcome, settleDreamRun));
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

  return (
    <PageSurface title={t("title")} scroll="surface">
      <div className="hz-dream" data-testid="dream-page">
        <DreamStatusSection
          reading={state.status}
          t={t}
          formatInstant={format}
          onRefresh={() => apply(dreamRefreshStatus(stateRef.current))}
        />

        <DreamSettingsSection
          reading={state.settings}
          state={state}
          t={t}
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
          t={t}
          formatInstant={format}
          addable={actions.addNote !== undefined}
          removable={actions.removeNote !== undefined}
          onRefresh={() => apply(dreamRefreshNotes(stateRef.current))}
          onEditText={(text) => setState((current) => editDreamNoteText(current, text))}
          onAdd={() => apply(beginDreamAddNote(stateRef.current))}
          onRemove={(noteId) => apply(beginDreamRemoveNote(stateRef.current, noteId))}
        />

        <DreamRunSection
          state={state}
          t={t}
          available={actions.runNow !== undefined}
          onRun={() => apply(beginDreamRun(stateRef.current))}
        />
      </div>
    </PageSurface>
  );
}
