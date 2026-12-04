/**
 * The compaction settings section: the stored mode and rate, the read-only
 * prompt and clip length, and one save at a time whose result is proven by a
 * fresh read of the same agent.
 *
 * ## What this surface may draw
 *
 * The mode this backend can run and the rate a reader typed. The stored mode
 * word is shown when it is not one this backend runs, next to a sentence saying
 * so, because a reader whose agent was configured elsewhere needs to know why
 * the control does not show it as current. The prompt and the clip length are
 * drawn as stored and are not editable here: the write verb carries them over
 * untouched, and a field the engine offers no proven write contract for is
 * shown, not guessed at.
 *
 * ## Why the form is not painted optimistically
 *
 * Pressing save does not move the drawn value, and a failed save does not leave
 * the reader's edit looking stored. The state machine records the change, the
 * host patches and re-reads, and only a `confirmed` outcome moves the value. An
 * unconfirmed save rolls the form back to the last confirmed reading and says
 * the read-back disagreed, which is the difference between "we sent it" and
 * "the agent states it".
 *
 * ## Why the reader's edit is compared before it is sent
 *
 * The engine stores an out-of-range rate verbatim, so this side refuses one
 * before the host is called: an unknown mode, a rate that is not a whole number
 * and a rate outside 1..100 each get their own inline sentence and the save
 * control stays out of reach. The same verdict disables the button, so pressing
 * it can never be the first time the rule is checked.
 *
 * ## Why a late answer is dropped
 *
 * The panel is mounted for one agent under one engine connection. A read or a
 * save can outlive that binding, so every request is stamped with the epoch it
 * was issued in and an answer from another epoch is discarded instead of drawn
 * under the new heading. A change of agent or of engine home starts a fresh
 * state with a fresh read.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { Button, EmptyState, ErrorState, Input, Skeleton } from "../../components/index.js";
import {
  beginCompactionRead,
  beginCompactionWrite,
  compactionBusy,
  compactionDraftOf,
  compactionPendingRead,
  compactionTargetOf,
  dismissCompactionWrite,
  initialCompactionSettingsState,
  LOCAL_COMPACTION_MODE,
  parseCompactionDraft,
  retryCompactionRead,
  sameCompactionTarget,
  selectCompactionTarget,
  settleCompactionRead,
  settleCompactionWrite,
  type CompactionDraft,
  type CompactionDraftProblem,
  type CompactionReadTicket,
  type CompactionScope,
  type CompactionSettingsActions,
  type CompactionSettingsFailure,
  type CompactionSettingsState,
  type CompactionSettingsValue,
  type CompactionTarget,
  type CompactionWriteRequest,
} from "./compaction-settings-state.js";
import {
  resolveCompactionCopy,
  type CompactionCopy,
  type CompactionCopyOverrides,
} from "./compaction-settings-copy.js";
import { ensureCompactionSettingsStyles } from "./compaction-settings-styles.js";

/** Props of {@link CompactionSettingsPanel}. */
export interface CompactionSettingsPanelProps {
  /** The agent whose settings are shown. `""` means no agent is selected. */
  readonly agentId: string;
  /** The engine home and connection the agent was captured under, or `null`. */
  readonly scope: CompactionScope | null;
  /** The two host verbs. */
  readonly actions: CompactionSettingsActions;
  /** Copy-package overrides. Unsupplied keys keep the module's English defaults. */
  readonly copy?: CompactionCopyOverrides;
}

/** The draft before any reading has arrived. */
const EMPTY_DRAFT: CompactionDraft = { mode: null, percent: "" };

/**
 * Draw the compaction settings section.
 *
 * @param props the agent, its connection, the host verbs and the wording
 * @returns the section
 */
export function CompactionSettingsPanel({
  agentId,
  scope,
  actions,
  copy: overrides,
}: CompactionSettingsPanelProps): ReactElement {
  ensureCompactionSettingsStyles();

  const copy = resolveCompactionCopy(overrides);
  const headingId = useId();
  const modeDescriptionId = useId();
  const percentHintId = useId();
  const target = compactionTargetOf(agentId, scope);
  const [state, setState] = useState<CompactionSettingsState>(() =>
    initialCompactionSettingsState(target),
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const [draft, setDraft] = useState<CompactionDraft>(EMPTY_DRAFT);
  // The epoch already handed to the host, so a re-render between "ask" and
  // "answer" cannot start the same read twice.
  const inFlight = useRef<number | null>(null);
  const [seenTarget, setSeenTarget] = useState(target);

  // A new agent or a new engine connection is a new scope. Adjusting during
  // render (rather than in an effect) means the first paint after the change
  // already belongs to the new target, so one agent's settings are never drawn
  // under another agent's heading.
  if (!sameCompactionTarget(seenTarget, target)) {
    setSeenTarget(target);
    inFlight.current = null;
    setState((current) => selectCompactionTarget(current, target));
    setDraft(EMPTY_DRAFT);
  }

  const pending = compactionPendingRead(state);

  useEffect(() => {
    if (pending === null) return;
    if (inFlight.current === pending.epoch) return;

    inFlight.current = pending.epoch;
    setState((current) => beginCompactionRead(current, pending));

    void actions
      .readCompactionSettings({
        agentId: pending.target.agentId,
        scope: pending.target.scope,
      })
      .then((result) => {
        if (inFlight.current === pending.epoch) inFlight.current = null;

        const before = stateRef.current;
        const next = settleCompactionRead(before, pending, result);

        if (next === before) return;

        stateRef.current = next;
        setState(next);

        if (result.ok) setDraft(compactionDraftOf(next.value));
      });
  }, [actions, pending]);

  const submit = useCallback(() => {
    const check = parseCompactionDraft(stateRef.current.value, draft);

    if (!check.ok) return;

    const started = beginCompactionWrite(stateRef.current, check.change);

    if (started === stateRef.current) return;

    stateRef.current = started;
    setState(started);

    const currentTarget = started.target;

    if (currentTarget === null) return;

    const request = writeRequestOf(currentTarget, check.change.mode, check.change.percent);

    void actions.writeCompactionSettings(request).then((result) => {
      const before = stateRef.current;
      const next = settleCompactionWrite(before, result);

      if (next === before) return;

      stateRef.current = next;
      setState(next);
      setDraft(compactionDraftOf(next.value));
    });
  }, [actions, draft]);

  const cancel = useCallback(() => {
    setDraft(compactionDraftOf(stateRef.current.value));

    const dismissed = dismissCompactionWrite(stateRef.current);

    if (dismissed === stateRef.current) return;

    stateRef.current = dismissed;
    setState(dismissed);
  }, []);

  const retry = useCallback(() => {
    const next = retryCompactionRead(stateRef.current);

    if (next === stateRef.current) return;

    stateRef.current = next;
    setState(next);
  }, []);

  const value = state.value;
  const busy = compactionBusy(state);
  const readFailureDetail = state.read.failure?.detail ?? null;
  const draftCheck = parseCompactionDraft(value, draft);
  // Derived rather than stored: the sentence under the field must describe the
  // text that is on screen now, not the text that was there when anything was
  // last submitted.
  const draftProblem: CompactionDraftProblem | null = draftCheck.ok ? null : draftCheck.problem;
  const canSave = !busy && state.read.phase === "ready" && draftCheck.ok;

  return (
    <section className="hz-gap-panel" aria-labelledby={headingId} data-testid="compaction-settings">
      <header className="hz-gap-panel__header">
        <div>
          <h4 className="hz-gap-panel__heading" id={headingId}>
            {copy["page.settings.compaction.title"]}
          </h4>
          <p className="hz-gap-panel__description">
            {copy["page.settings.compaction.description"]}
          </p>
        </div>
      </header>

      {target === null ? (
        <EmptyState
          title={
            agentId === ""
              ? copy["page.settings.compaction.noAgent"]
              : copy["page.settings.compaction.noScope"]
          }
          data-testid="compaction-no-target"
        />
      ) : (
        <>
          <dl className="hz-gap-panel__scope">
            <div className="hz-gap-panel__scope-item">
              <dt className="hz-gap-panel__scope-term">
                {copy["page.settings.compaction.agentLabel"]}
              </dt>
              <dd className="hz-gap-panel__scope-value" data-testid="compaction-agent">
                {target.agentId}
              </dd>
            </div>
          </dl>

          <WriteNotice state={state} copy={copy} />

          {state.read.phase === "loading" && value === null ? (
            <div className="hz-gap-panel__state" data-testid="compaction-loading">
              <p className="hz-gap-panel__working">{copy["page.settings.compaction.loading"]}</p>
              <Skeleton count={2} />
            </div>
          ) : null}

          {state.read.phase === "failed" ? (
            <div className="hz-gap-panel__state" data-testid="compaction-read-failed">
              {readFailureDetail === null ? (
                <ErrorState title={readFailureTitle(state.read.failure, copy)} />
              ) : (
                <ErrorState
                  title={readFailureTitle(state.read.failure, copy)}
                  detail={readFailureDetail}
                />
              )}
              <div className="hz-gap-panel__row-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={retry}
                  data-testid="compaction-retry"
                >
                  {copy["page.settings.compaction.retry"]}
                </Button>
              </div>
            </div>
          ) : null}

          {value !== null && state.read.phase === "ready" ? (
            <>
              <ModeField
                value={value}
                draft={draft}
                copy={copy}
                busy={busy}
                descriptionId={modeDescriptionId}
                onSelect={(mode) => {
                  setDraft((current) => ({ ...current, mode }));
                }}
              />

              <div className="hz-gap-panel__field">
                <label className="hz-gap-panel__field-label" htmlFor={`${headingId}-percent`}>
                  {copy["page.settings.compaction.percentLabel"]}
                </label>
                <Input
                  id={`${headingId}-percent`}
                  value={draft.percent}
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  invalid={
                    draftProblem === "percent-not-integer" ||
                    draftProblem === "percent-out-of-range"
                  }
                  aria-describedby={percentHintId}
                  onChange={(next) => {
                    setDraft((current) => ({ ...current, percent: next }));
                  }}
                  suffix="%"
                  data-testid="compaction-percent-input"
                />
                <p className="hz-gap-panel__hint" id={percentHintId}>
                  {copy["page.settings.compaction.percentHint"]}
                </p>
                <DraftProblemSentence problem={draftProblem} copy={copy} />
              </div>

              <div className="hz-gap-panel__field">
                <p className="hz-gap-panel__field-label">
                  {copy["page.settings.compaction.promptLabel"]}
                </p>
                <p className="hz-compaction__prompt" data-testid="compaction-prompt">
                  {value.prompt ?? copy["page.settings.compaction.notSet"]}
                </p>
              </div>

              <div className="hz-gap-panel__field">
                <p className="hz-gap-panel__field-label">
                  {copy["page.settings.compaction.clipCharsLabel"]}
                </p>
                <p className="hz-compaction__value" data-testid="compaction-clip-chars">
                  {value.clipChars === null
                    ? copy["page.settings.compaction.notSet"]
                    : String(value.clipChars)}
                </p>
              </div>

              <p className="hz-gap-panel__hint">{copy["page.settings.compaction.readOnlyNote"]}</p>

              <div className="hz-gap-panel__row-actions">
                <Button
                  variant="primary"
                  size="sm"
                  type="button"
                  disabled={!canSave}
                  loading={busy}
                  onClick={submit}
                  data-testid="compaction-save"
                >
                  {busy
                    ? copy["page.settings.compaction.working"]
                    : copy["page.settings.compaction.save"]}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  disabled={busy}
                  onClick={cancel}
                  data-testid="compaction-cancel"
                >
                  {copy["page.settings.compaction.cancel"]}
                </Button>
              </div>

              {draftProblem === "unchanged" ? (
                <p className="hz-gap-panel__hint" data-testid="compaction-unchanged">
                  {copy["page.settings.compaction.unchanged"]}
                </p>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Props of the mode field. */
interface ModeFieldProps {
  /** The confirmed reading. */
  readonly value: CompactionSettingsValue;
  /** The reader's draft. */
  readonly draft: CompactionDraft;
  /** The resolved wording. */
  readonly copy: CompactionCopy;
  /** Whether a request is travelling. */
  readonly busy: boolean;
  /** The id of the description paragraph. */
  readonly descriptionId: string;
  /** Called with the selected mode. */
  readonly onSelect: (mode: string) => void;
}

/**
 * Draw the mode the local backend runs, and the stored word when it is not that
 * one.
 *
 * @param props the reading, the draft and the wording
 * @returns the field
 */
function ModeField({
  value,
  draft,
  copy,
  busy,
  descriptionId,
  onSelect,
}: ModeFieldProps): ReactElement {
  const storedUnsupported = value.mode !== null && !value.modeSupported;
  const groupName = useId();

  return (
    <fieldset className="hz-gap-panel__field" disabled={busy} data-testid="compaction-mode">
      <legend className="hz-gap-panel__field-label">
        {copy["page.settings.compaction.modeLabel"]}
      </legend>
      <label className="hz-compaction__choice">
        <input
          type="radio"
          name={groupName}
          value={LOCAL_COMPACTION_MODE}
          checked={draft.mode === LOCAL_COMPACTION_MODE}
          aria-describedby={descriptionId}
          onChange={() => {
            onSelect(LOCAL_COMPACTION_MODE);
          }}
          data-testid="compaction-mode-radio"
        />
        {copy["page.settings.compaction.modeSlidingWindow"]}
      </label>
      <p className="hz-compaction__choice-description" id={descriptionId}>
        {copy["page.settings.compaction.modeSlidingWindowDescription"]}
      </p>

      {storedUnsupported ? (
        <p className="hz-gap-panel__hint" data-testid="compaction-mode-unavailable">
          {copy["page.settings.compaction.modeUnavailable"]}{" "}
          <code className="hz-compaction__mode-word">{value.mode}</code>
        </p>
      ) : null}

      {value.mode === null ? (
        <p className="hz-gap-panel__hint" data-testid="compaction-mode-not-set">
          {copy["page.settings.compaction.modeNotSet"]}
        </p>
      ) : null}
    </fieldset>
  );
}

/** Props of the draft-problem sentence. */
interface DraftProblemSentenceProps {
  /** The current problem, or `null`. */
  readonly problem: CompactionDraftProblem | null;
  /** The resolved wording. */
  readonly copy: CompactionCopy;
}

/**
 * Draw the inline sentence for a refused rate.
 *
 * @param props the problem and the wording
 * @returns the sentence, or nothing when the problem is not about the rate
 */
function DraftProblemSentence({ problem, copy }: DraftProblemSentenceProps): ReactElement | null {
  if (problem === "percent-not-integer") {
    return (
      <p
        className="hz-gap-panel__notice hz-gap-panel__notice--danger"
        role="alert"
        data-testid="compaction-percent-error"
      >
        {copy["page.settings.compaction.percentInvalid"]}
      </p>
    );
  }

  if (problem === "percent-out-of-range") {
    return (
      <p
        className="hz-gap-panel__notice hz-gap-panel__notice--danger"
        role="alert"
        data-testid="compaction-percent-error"
      >
        {copy["page.settings.compaction.percentOutOfRange"]}
      </p>
    );
  }

  if (problem === "mode-unavailable") {
    return (
      <p className="hz-gap-panel__notice hz-gap-panel__notice--danger" role="alert">
        {copy["page.settings.compaction.modeUnavailable"]}
      </p>
    );
  }

  return null;
}

/** Props of the write notice. */
interface WriteNoticeProps {
  /** The surface state. */
  readonly state: CompactionSettingsState;
  /** The resolved wording. */
  readonly copy: CompactionCopy;
}

/**
 * Draw the sentence a finished save left behind.
 *
 * @param props the state and the wording
 * @returns the notice, or nothing before the first save
 */
function WriteNotice({ state, copy }: WriteNoticeProps): ReactElement | null {
  const write = state.write;

  if (write.kind === "confirmed") {
    return (
      <p className="hz-gap-panel__notice" data-testid="compaction-notice" data-notice="confirmed">
        {copy["page.settings.compaction.confirmed"]}
      </p>
    );
  }

  if (write.kind === "unconfirmed") {
    return (
      <div
        className="hz-gap-panel__notice"
        data-testid="compaction-notice"
        data-notice="unconfirmed"
        role="status"
      >
        <span>
          {write.couldNotReRead
            ? copy["page.settings.compaction.unconfirmedNoRead"]
            : copy["page.settings.compaction.unconfirmed"]}
        </span>
        {write.mismatched.length === 0 ? null : (
          <>
            <span>{copy["page.settings.compaction.mismatchLabel"]}</span>
            <ul className="hz-gap-panel__mismatch" data-testid="compaction-mismatch">
              {write.mismatched.map((field) => (
                <li className="hz-gap-panel__mismatch-key" key={field}>
                  {field === "mode"
                    ? copy["page.settings.compaction.modeLabel"]
                    : copy["page.settings.compaction.percentLabel"]}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    );
  }

  if (write.kind === "failed") {
    return (
      <div
        className="hz-gap-panel__notice hz-gap-panel__notice--danger"
        data-testid="compaction-notice"
        data-notice="failed"
        role="alert"
      >
        <span>{writeFailureTitle(write.failure, copy)}</span>
        {write.failure.detail === null ? null : (
          <p className="hz-gap-panel__notice-detail" data-testid="compaction-failure-detail">
            {write.failure.detail}
          </p>
        )}
      </div>
    );
  }

  return null;
}

/**
 * The sentence one read failure draws.
 *
 * @param failure the failure, when there was one
 * @param copy the wording
 * @returns the sentence
 */
function readFailureTitle(failure: CompactionSettingsFailure | null, copy: CompactionCopy): string {
  if (failure?.code === "NOT_CONNECTED") return copy["page.settings.compaction.disconnected"];
  if (failure?.code === "STALE") return copy["page.settings.compaction.stale"];

  return copy["page.settings.compaction.readFailed"];
}

/**
 * The sentence one save failure draws.
 *
 * @param failure the failure
 * @param copy the wording
 * @returns the sentence
 */
function writeFailureTitle(failure: CompactionSettingsFailure, copy: CompactionCopy): string {
  if (failure.code === "NOT_CONNECTED") return copy["page.settings.compaction.disconnected"];
  if (failure.code === "STALE") return copy["page.settings.compaction.stale"];
  if (failure.phase === "read") return copy["page.settings.compaction.failedRead"];

  return copy["page.settings.compaction.failed"];
}

/**
 * Build the write request from the accepted fields.
 *
 * @param target the agent and connection
 * @param mode the accepted mode, or `null`
 * @param percent the accepted whole percent, or `null`
 * @returns the request, carrying only the fields that changed
 */
function writeRequestOf(
  target: CompactionTarget,
  mode: string | null,
  percent: number | null,
): CompactionWriteRequest {
  const request: {
    agentId: string;
    scope: CompactionScope;
    mode?: string;
    percent?: number;
  } = { agentId: target.agentId, scope: target.scope };

  if (mode !== null) request.mode = mode;
  if (percent !== null) request.percent = percent;

  return request;
}
