/**
 * The "Reset the vector space" block of the vector-index settings section.
 */

import { useId, type ReactElement } from "react";

import { Alert, Button, Input } from "../../components/index.js";
import type { EmbeddingCopy } from "./embedding-copy.js";
import { ensureEmbeddingSettingsStyles } from "./embedding-styles.js";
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

const TARGETS = ["current", "model", "all"] as const;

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

function idLine(ids: readonly string[]): string {
  return ids.length === 0 ? "—" : ids.join(", ");
}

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
    <div data-testid="embedding-reset-notice" data-kind={notice.kind}>
      <Alert tone={alert ? "danger" : "warning"} onDismiss={onDismiss}>
        {engineWords && notice.message !== "" ? notice.message : sentences[notice.kind]}
      </Alert>
    </div>
  );
}

function MatchedBlock({
  copy,
  preview,
}: {
  readonly copy: EmbeddingCopy;
  readonly preview: EmbeddingResetPreview;
}): ReactElement {
  if (preview.reading.matched.length === 0) {
    return (
      <p className="hz-embedding-card__hint" data-testid="embedding-reset-matched-empty">
        {copy.resetMatchedEmpty}
        {preview.reading.nothingDeleted ? ` ${copy.resetNothingDeleted}` : null}
      </p>
    );
  }

  return (
    <div className="hz-embedding-table-wrap">
      <table className="hz-embedding-table" data-testid="embedding-reset-matched">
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
              <td className="hz-embedding-table__mono">{fact.spaceId}</td>
              <td className="hz-embedding-table__mono">
                {fact.model === null ? copy.unreported : fact.model}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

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
    <div
      className="hz-embedding-card__divider hz-embedding-form"
      data-testid="embedding-reset-result"
      data-confirmed={confirmed ? "true" : "false"}
    >
      {confirmed ? null : (
        <p className="hz-embedding-card__hint" data-testid="embedding-reset-preview-text">
          {copy.resetPreviewText}: {reading.preview ?? copy.unreported}
        </p>
      )}
      {reading.nothingDeleted ? (
        <p className="hz-embedding-card__hint" data-testid="embedding-reset-result-nothing-deleted">
          {copy.resetNothingDeleted}
        </p>
      ) : null}
      <dl className="hz-embedding-facts">
        <div className="hz-embedding-fact">
          <dt>{copy.resetRemovedLabel}</dt>
          <dd data-testid="embedding-reset-removed">{reading.removedSpaces}</dd>
        </div>
        <div className="hz-embedding-fact">
          <dt>{copy.resetFailedLabel}</dt>
          <dd data-testid="embedding-reset-failed">{reading.failedSpaces}</dd>
        </div>
        {reading.failedSpaceIds.length === 0 ? null : (
          <div className="hz-embedding-fact" data-testid="embedding-reset-failed-ids">
            <dt>{copy.resetFailedIdsLabel}</dt>
            <dd>{idLine(reading.failedSpaceIds)}</dd>
          </div>
        )}
        <div className="hz-embedding-fact">
          <dt>{copy.resetRemainingLabel}</dt>
          <dd data-testid="embedding-reset-remaining">{reading.remainingSpaces}</dd>
        </div>
        <div className="hz-embedding-fact">
          <dt>{copy.resetCurrentExistsLabel}</dt>
          <dd data-testid="embedding-reset-current-exists">
            {reading.currentSpaceExists ? copy.deviceYes : copy.deviceNo}
          </dd>
        </div>
      </dl>
      {reading.requiresRebuild ? (
        <div data-testid="embedding-reset-rebuild">
          <Alert tone="warning">{copy.resetRebuildRequired}</Alert>
        </div>
      ) : null}
    </div>
  );
}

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
    <div data-testid="embedding-reset-changed">
      <Alert tone="danger" title={copy.resetTargetChanged}>
        <dl className="hz-embedding-facts">
          <div className="hz-embedding-fact">
            <dt>{copy.resetTargetChangedExpected}</dt>
            <dd data-testid="embedding-reset-changed-expected">{idLine(change.expectedSpaces)}</dd>
          </div>
          <div className="hz-embedding-fact">
            <dt>{copy.resetTargetChangedCurrent}</dt>
            <dd data-testid="embedding-reset-changed-current">{idLine(change.currentSpaces)}</dd>
          </div>
        </dl>
        <div className="hz-embedding-actions">
          <Button type="button" variant="secondary" size="sm" onClick={onPreviewAgain}>
            {copy.resetPreviewAgain}
          </Button>
        </div>
      </Alert>
    </div>
  );
}

/**
 * Draw the reset block for one scope.
 */
export function EmbeddingResetBlock({
  copy,
  scope,
  actions,
  generation,
  onApplied,
}: EmbeddingResetBlockProps): ReactElement {
  ensureEmbeddingSettingsStyles();
  const controller = useEmbeddingReset(scope, actions, generation, {
    ...(onApplied === undefined ? {} : { onApplied }),
  });
  const { state } = controller;
  const groupName = useId();
  const modelInputId = useId();

  return (
    <section className="hz-embedding-card hz-embedding-card--danger" data-testid="embedding-reset">
      <div className="hz-embedding-card__head">
        <h3 className="hz-embedding-card__title">{copy.resetTitle}</h3>
      </div>
      <p className="hz-embedding-card__hint">{copy.resetDescription}</p>

      <fieldset className="hz-embedding-fieldset">
        <legend>{copy.resetTargetLabel}</legend>
        {TARGETS.map((target) => (
          <label key={target} className="hz-embedding-radio-row" htmlFor={`${groupName}-${target}`}>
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
        <label className="hz-embedding-field" htmlFor={modelInputId}>
          <span className="hz-embedding-field__label">{copy.resetModelLabel}</span>
          <Input
            id={modelInputId}
            type="text"
            value={state.model}
            disabled={controller.busy}
            onChange={controller.setModel}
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
        <div className="hz-embedding-actions">
          <Button
            type="button"
            variant="danger"
            size="sm"
            disabled={controller.busy}
            onClick={controller.preview}
          >
            {controller.busy ? copy.resetPreviewing : copy.resetPreviewAction}
          </Button>
        </div>
      ) : (
        <div
          role="group"
          className="hz-embedding-confirm-box"
          data-testid="embedding-reset-confirm"
        >
          <MatchedBlock copy={copy} preview={state.preview} />
          {state.preview.reading.preview === null ? null : (
            <p className="hz-embedding-card__hint" data-testid="embedding-reset-preview-text">
              {copy.resetPreviewText}: {state.preview.reading.preview}
            </p>
          )}
          {state.preview.reading.nothingDeleted ? (
            <p className="hz-embedding-card__hint" data-testid="embedding-reset-nothing-deleted">
              {copy.resetNothingDeleted}
            </p>
          ) : null}
          <p className="hz-embedding-card__hint">{copy.resetConfirmAsk}</p>
          <div className="hz-embedding-actions">
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={controller.busy}
              onClick={() => void controller.confirm()}
            >
              {controller.busy ? copy.resetWorking : copy.resetConfirmAction}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={controller.busy}
              onClick={controller.cancel}
            >
              {copy.resetConfirmKeep}
            </Button>
          </div>
        </div>
      )}

      {state.result === null ? null : (
        <ResultBlock copy={copy} reading={state.result} confirmed={state.preview === null} />
      )}
    </section>
  );
}
