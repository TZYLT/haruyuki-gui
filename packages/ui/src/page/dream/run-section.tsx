/**
 * The dream page's manual-run section: one optional budget and one button.
 *
 * The section is its own module because the budget field is a promise, not
 * decoration: whatever is typed here travels with the run request (or is refused
 * before anything is sent), and the budget a run actually used is never drawn from
 * this field -- it is read from the engine's status. Keeping the field and that
 * rule together keeps the page body from turning one optional number into two
 * meanings.
 *
 * The button is disabled while a run is live and while the page's own request is
 * in flight; the hint beside it says which, so a disabled control always has a
 * reason on screen. A started run's follow-up reading is drawn as the state it
 * is; when part of it could not be read, the receipt is still reported as started
 * and the missing part is named rather than guessed. A host with no run verb draws
 * no budget field and no button at all.
 */

import { useId, type ReactElement } from "react";

import { Button, Input } from "../../components/index.js";
import type { DreamFailureView } from "./contract.js";
import type { DreamTranslate } from "./copy.js";
import { Notice, failureLines, refusalSentence } from "./parts.js";
import { dreamRunBlockedReason, type DreamDraftRefusal, type DreamPageState } from "./state.js";

/** Props of {@link DreamRunSection}. */
export interface DreamRunSectionProps {
  readonly state: DreamPageState;
  readonly copy: DreamTranslate;
  readonly available: boolean;
  readonly onRun: () => void;
  readonly onEditBudget: (text: string) => void;
}

/**
 * The manual-run section.
 *
 * @param props the state, wording, the run verb and the budget editor
 * @returns the section
 */
export function DreamRunSection({
  state,
  copy,
  available,
  onRun,
  onEditBudget,
}: DreamRunSectionProps): ReactElement {
  const headingId = useId();
  const budgetId = useId();
  const budgetHintId = useId();
  const blocked = dreamRunBlockedReason(state, available);
  const run = state.run;
  const hint =
    blocked === "unavailable"
      ? copy("run.unavailable")
      : blocked === "running"
        ? copy("run.inProgress")
        : blocked === "pending"
          ? copy("run.running")
          : null;
  const refusal: DreamDraftRefusal | null = run.kind === "invalid" ? run.reason : null;

  return (
    <section className="hz-dream__section" aria-labelledby={headingId} data-testid="dream-run">
      <h2 className="hz-dream__heading" id={headingId}>
        {copy("run.heading")}
      </h2>

      {available ? (
        <div className="hz-dream__field">
          <label className="hz-dream__field-label" htmlFor={budgetId}>
            {copy("run.budget")}
          </label>
          <Input
            className="hz-dream__budget"
            id={budgetId}
            value={state.runBudgetText}
            onChange={onEditBudget}
            inputMode="numeric"
            disabled={run.kind === "pending"}
            invalid={refusal !== null}
            aria-describedby={budgetHintId}
            data-testid="dream-run-budget"
          />
          <p className="hz-dream__muted" id={budgetHintId}>
            {copy("run.budgetHint")}
          </p>
        </div>
      ) : null}

      {available ? (
        <div className="hz-dream__actions">
          <Button
            variant="primary"
            onClick={onRun}
            disabled={blocked !== null}
            loading={run.kind === "pending"}
            data-testid="dream-run-now"
          >
            {run.kind === "pending" ? copy("run.running") : copy("run.start")}
          </Button>
        </div>
      ) : null}

      {hint === null ? null : (
        <p className="hz-dream__run-hint" data-testid="dream-run-hint">
          {hint}
        </p>
      )}

      {run.kind === "started" ? (
        <Notice
          tone="success"
          title={copy("run.started")}
          detail={[
            ...(run.runId === null ? [] : [copy("run.runId", { id: run.runId })]),
            ...(run.readBackFailures.length === 0 ? [] : [copy("run.startedUnread")]),
            ...run.readBackFailures.flatMap((failure: DreamFailureView) =>
              failureLines(copy, failure),
            ),
          ]}
          testId="dream-run-notice"
        />
      ) : run.kind === "refused" ? (
        <Notice
          tone="danger"
          title={copy("run.refused")}
          detail={run.reason === "" ? [] : [run.reason]}
          testId="dream-run-notice"
        />
      ) : run.kind === "invalid" ? (
        <Notice tone="danger" title={refusalSentence(copy, run.reason)} testId="dream-run-notice" />
      ) : run.kind === "failed" ? (
        <Notice
          tone="danger"
          title={copy("run.failed")}
          detail={[...failureLines(copy, run.failure), copy("run.outcomeNote")]}
          testId="dream-run-notice"
        />
      ) : null}
    </section>
  );
}
