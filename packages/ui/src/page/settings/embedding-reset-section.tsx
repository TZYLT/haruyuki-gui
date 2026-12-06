/**
 * The "Reset the vector space" block of the vector-index settings section.
 *
 * ## What this block draws
 *
 * One target choice, the preview the engine returned, one confirmation, and then
 * what the engine reported. The order is the engine's contract: the preview
 * deletes nothing, the confirmation names exactly the spaces the preview listed,
 * and the destructive call is made only after the host's own confirmation.
 *
 * ## Why the matched spaces are drawn at all
 *
 * "Delete every space for this agent" is a sentence a reader cannot check. The
 * rows are the check: each matched space and the model its metadata recorded. A
 * space whose model could not be read says so instead of showing a plausible model
 * the engine never reported.
 *
 * ## What it deliberately does not draw
 *
 * It never says an index is ready or that a search will now work: removing spaces
 * is not a build, and the only claim this block makes about the result is the one
 * the engine's own counts and flags carry. When the engine refused because the
 * target changed, the block repeats its sentence and both id sets and claims no
 * deletion, because the engine refused the whole call.
 */

import { useId, type ReactElement } from "react";

import type { EmbeddingCopy } from "./embedding-copy.js";
import type {
  EmbeddingActions,
  EmbeddingResetReadingView,
  EmbeddingScope,
} from "./embedding-state.js";
import {
  useEmbeddingReset,
  type EmbeddingResetChange,
  type EmbeddingResetNotice,
  type EmbeddingResetOptions,
  type EmbeddingResetPreview,
} from "./embedding-reset-state.js";

/** What the block needs to draw. */
export interface EmbeddingResetBlockProps {
  /** The section's resolved wording, including this block's own sentences. */
  readonly copy: EmbeddingCopy;
  readonly scope: EmbeddingScope;
  readonly actions: EmbeddingActions;
  readonly generation: number;
  /** Called after a confirmed call that removed or failed to remove a space. */
  readonly onApplied?: EmbeddingResetOptions["onApplied"];
}

/** One target choice and the sentence that names it. */
const TARGETS = ["current", "model", "all"] as const;

/** The sentence for one target choice. */
function targetLabel(copy: EmbeddingCopy, target: (typeof TARGETS)[number]): string {
  switch (target) {
    case "current":
      return copy.resetTargetCurrent;
    case "model":
      return copy.resetTargetModel;
    case "all":
      return copy.resetTargetAll;
  }
}

/** The id list a changed-target refusal stated, as one line. */
function idLine(ids: readonly string[]): string {
  return ids.length === 0 ? "—" : ids.join(", ");
}

/** The notice line, when the last step reported something. */
function ResetNoticeLine({
  copy,
  notice,
  onDismiss,
}: {
  readonly copy: EmbeddingCopy;
  readonly notice: EmbeddingResetNotice;
  readonly onDismiss: () => void;
}): ReactElement {
  const sentences: Record<EmbeddingResetNotice["kind"], string> = {
    declined: copy.resetDeclined,
    refused: copy.noticeRefused,
    failed: copy.noticeFailed,
    stale: copy.stale,
    "model-required": copy.resetModelRequired,
  };

  const engineWords = notice.kind === "refused" || notice.kind === "stale";
  const alert = notice.kind === "refused" || notice.kind === "stale" || notice.kind === "failed";

  return (
    <p
      role={alert ? "alert" : "status"}
      data-testid="embedding-reset-notice"
      data-kind={notice.kind}
    >
      {engineWords && notice.message !== "" ? notice.message : sentences[notice.kind]}{" "}
      <button type="button" onClick={onDismiss}>
        {copy.noticeDismiss}
      </button>
    </p>
  );
}

/** The matched spaces, or the sentence for an empty match. */
function MatchedBlock({
  copy,
  preview,
}: {
  readonly copy: EmbeddingCopy;
  readonly preview: EmbeddingResetPreview;
}): ReactElement {
  if (preview.reading.matched.length === 0) {
    return (
      <p data-testid="embedding-reset-matched-empty">
        {copy.resetMatchedEmpty}
        {preview.reading.nothingDeleted ? ` ${copy.resetNothingDeleted}` : null}
      </p>
    );
  }

  return (
    <table data-testid="embedding-reset-matched">
      <caption>{copy.resetMatchedTitle}</caption>
      <thead>
        <tr>
          <th>{copy.resetMatchedSpace}</th>
          <th>{copy.resetMatchedModel}</th>
        </tr>
      </thead>
      <tbody>
        {preview.reading.matched.map((fact) => (
          <tr key={fact.spaceId} data-testid="embedding-reset-matched-row">
            <td>{fact.spaceId}</td>
            <td>{fact.model === null ? copy.unreported : fact.model}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What the engine reported for a confirmed call, and for a preview's counts. */
function ResultBlock({
  copy,
  reading,
  confirmed,
}: {
  readonly copy: EmbeddingCopy;
  readonly reading: EmbeddingResetReadingView;
  readonly confirmed: boolean;
}): ReactElement {
  return (
    <div data-testid="embedding-reset-result" data-confirmed={confirmed ? "true" : "false"}>
      {confirmed ? null : (
        <p data-testid="embedding-reset-preview-text">
          {copy.resetPreviewText}: {reading.preview ?? copy.unreported}
        </p>
      )}
      {reading.nothingDeleted ? (
        <p data-testid="embedding-reset-result-nothing-deleted">{copy.resetNothingDeleted}</p>
      ) : null}
      <dl>
        <dt>{copy.resetRemovedLabel}</dt>
        <dd data-testid="embedding-reset-removed">{reading.removedSpaces}</dd>
        <dt>{copy.resetFailedLabel}</dt>
        <dd data-testid="embedding-reset-failed">{reading.failedSpaces}</dd>
        {reading.failedSpaceIds.length === 0 ? null : (
          <div data-testid="embedding-reset-failed-ids">
            <dt>{copy.resetFailedIdsLabel}</dt>
            <dd>{idLine(reading.failedSpaceIds)}</dd>
          </div>
        )}
        <dt>{copy.resetRemainingLabel}</dt>
        <dd data-testid="embedding-reset-remaining">{reading.remainingSpaces}</dd>
        <dt>{copy.resetCurrentExistsLabel}</dt>
        <dd data-testid="embedding-reset-current-exists">
          {reading.currentSpaceExists ? copy.deviceYes : copy.deviceNo}
        </dd>
      </dl>
      {reading.requiresRebuild ? (
        <p data-testid="embedding-reset-rebuild">{copy.resetRebuildRequired}</p>
      ) : null}
    </div>
  );
}

/** The two id sets a changed-target refusal stated. */
function ChangedBlock({
  copy,
  change,
  onPreviewAgain,
}: {
  readonly copy: EmbeddingCopy;
  readonly change: EmbeddingResetChange;
  readonly onPreviewAgain: () => void;
}): ReactElement {
  return (
    <div role="alert" data-testid="embedding-reset-changed">
      <p>{copy.resetTargetChanged}</p>
      <dl>
        <dt>{copy.resetTargetChangedExpected}</dt>
        <dd data-testid="embedding-reset-changed-expected">{idLine(change.expectedSpaces)}</dd>
        <dt>{copy.resetTargetChangedCurrent}</dt>
        <dd data-testid="embedding-reset-changed-current">{idLine(change.currentSpaces)}</dd>
      </dl>
      <button type="button" onClick={onPreviewAgain}>
        {copy.resetPreviewAgain}
      </button>
    </div>
  );
}

/**
 * Draw the reset block for one scope.
 *
 * @param props the wording, the scope, the host's verbs and the generation
 * @returns the block
 */
export function EmbeddingResetBlock({
  copy,
  scope,
  actions,
  generation,
  onApplied,
}: EmbeddingResetBlockProps): ReactElement {
  const controller = useEmbeddingReset(scope, actions, generation, {
    ...(onApplied === undefined ? {} : { onApplied }),
  });
  const { state } = controller;
  const groupName = useId();
  const modelInputId = useId();

  return (
    <section data-testid="embedding-reset">
      <h3>{copy.resetTitle}</h3>
      <p>{copy.resetDescription}</p>

      <fieldset>
        <legend>{copy.resetTargetLabel}</legend>
        {TARGETS.map((target) => (
          <label key={target} htmlFor={`${groupName}-${target}`}>
            <input
              id={`${groupName}-${target}`}
              type="radio"
              name={groupName}
              value={target}
              checked={state.target === target}
              disabled={controller.busy}
              onChange={() => controller.selectTarget(target)}
            />
            {targetLabel(copy, target)}
          </label>
        ))}
      </fieldset>

      {state.target === "model" ? (
        <label htmlFor={modelInputId}>
          {copy.resetModelLabel}
          <input
            id={modelInputId}
            type="text"
            value={state.model}
            disabled={controller.busy}
            onChange={(event) => controller.setModel(event.target.value)}
          />
        </label>
      ) : null}

      {state.notice === null ? null : (
        <ResetNoticeLine copy={copy} notice={state.notice} onDismiss={controller.dismissNotice} />
      )}

      {state.changed === null ? null : (
        <ChangedBlock copy={copy} change={state.changed} onPreviewAgain={controller.preview} />
      )}

      {state.preview === null ? (
        // Nothing has been previewed, so this is the only control: it asks the
        // engine what the target matches and deletes nothing.
        <button type="button" disabled={controller.busy} onClick={controller.preview}>
          {controller.busy ? copy.resetPreviewing : copy.resetPreviewAction}
        </button>
      ) : (
        <div role="group" data-testid="embedding-reset-confirm">
          <MatchedBlock copy={copy} preview={state.preview} />
          {state.preview.reading.preview === null ? null : (
            <p data-testid="embedding-reset-preview-text">
              {copy.resetPreviewText}: {state.preview.reading.preview}
            </p>
          )}
          {state.preview.reading.nothingDeleted ? (
            <p data-testid="embedding-reset-nothing-deleted">{copy.resetNothingDeleted}</p>
          ) : null}
          <p>{copy.resetConfirmAsk}</p>
          <button
            type="button"
            disabled={controller.busy}
            onClick={() => void controller.confirm()}
          >
            {controller.busy ? copy.resetWorking : copy.resetConfirmAction}
          </button>
          <button type="button" disabled={controller.busy} onClick={controller.cancel}>
            {copy.resetConfirmKeep}
          </button>
        </div>
      )}

      {state.result === null ? null : (
        <ResultBlock copy={copy} reading={state.result} confirmed={state.preview === null} />
      )}
    </section>
  );
}
