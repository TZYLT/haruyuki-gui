/**
 * The subagent runs of one conversation, as a flat list.
 *
 * The rows are one list in the order the host read them, never a tree the page
 * rebuilds: the engine reports runs as rows that name a parent, and the host
 * decides whether to hand them over in engine order or in the order
 * `view.subagentTree` nests them. A depth carried on a row indents it and keeps
 * the DOM flat -- a nested list would make every row's depth a matter of markup
 * the page cannot also sort, and the requirement for this surface is the flat
 * list first.
 *
 * Three rules shape the rows:
 *
 * - **A status is one of four engine words, drawn as a word.** No fifth word is
 *   guessed, and a pending run is not drawn as running: the two are different
 *   things the engine saw.
 * - **A figure the row did not carry is named, not zeroed.** Tokens and duration
 *   are figures the engine may omit; drawing 0 for them would be a measurement
 *   nobody took, so an absent one gets its own sentence.
 * - **The transcript entry exists only when the host can read one.** The panel
 *   itself belongs to the host and to the existing read-only overlay; this section
 *   only offers the row-level button, and a host with no read verb gets a
 *   sentence instead of a dead control.
 *
 * The rows themselves are not clickable: the only action a run has is reading its
 * transcript, and that action is a button with its own name.
 */

import { useId, type ReactElement } from "react";

import { Button, EmptyState, ErrorState, Tag } from "../../components/index.js";
import type { TagTone } from "../../components/index.js";
import type { ConcurrencyTranslator } from "./copy.js";
import type { SubagentReading, SubagentRunView, SubagentStatus } from "./contract.js";
import { ensureConcurrencyStyles } from "./styles.js";

/** The sentence one status draws. */
const STATUS_KEYS = {
  pending: "page.concurrency.subagents.status.pending",
  running: "page.concurrency.subagents.status.running",
  completed: "page.concurrency.subagents.status.completed",
  error: "page.concurrency.subagents.status.error",
} as const satisfies Record<SubagentStatus, string>;

/** The tag tone one status draws. `error` is the engine's failed run. */
const STATUS_TONES = {
  pending: "neutral",
  running: "accent",
  completed: "success",
  error: "danger",
} as const satisfies Record<SubagentStatus, TagTone>;

/** Props of {@link SubagentsSection}. */
export interface SubagentsSectionProps {
  /** The runs as the host last read them. */
  readonly reading: SubagentReading;
  /** The sentences this section draws. */
  readonly copy: ConcurrencyTranslator;
  /** Re-read the runs; used by the error state's retry. */
  readonly onRefresh?: () => void;
  /**
   * Open one run's transcript.
   *
   * Supplying it is what draws the per-row entry; without it the section says the
   * host cannot read a transcript rather than offering a control that does nothing.
   */
  readonly onReadTranscript?: (run: SubagentRunView) => void;
}

/**
 * Quote a token count, or name its absence.
 *
 * @param run the row
 * @param copy the section's translator
 * @returns the sentence for the progress line
 */
function tokensText(run: SubagentRunView, copy: ConcurrencyTranslator): string {
  return run.totalTokens === null
    ? copy("page.concurrency.subagents.tokensUnknown")
    : copy("page.concurrency.subagents.tokens", { count: run.totalTokens });
}

/**
 * Quote a duration in seconds, or name its absence.
 *
 * Sub-second runs keep one decimal so a real measurement is not rounded away;
 * longer runs print whole seconds, because the extra digit is noise at that size.
 *
 * @param run the row
 * @param copy the section's translator
 * @returns the sentence for the progress line
 */
function durationText(run: SubagentRunView, copy: ConcurrencyTranslator): string {
  if (run.durationMs === null) {
    return copy("page.concurrency.subagents.durationUnknown");
  }

  const seconds = run.durationMs / 1_000;
  const shown = seconds < 10 ? Math.round(seconds * 10) / 10 : Math.round(seconds);

  return copy("page.concurrency.subagents.duration", { seconds: shown });
}

/**
 * Render the subagent runs of one conversation.
 *
 * @param props the reading, the wording and the transcript entry
 * @returns the section
 */
export function SubagentsSection({
  reading,
  copy,
  onRefresh,
  onReadTranscript,
}: SubagentsSectionProps): ReactElement {
  ensureConcurrencyStyles();

  const headingId = useId();

  return (
    <section
      className="hz-concurrency__section"
      aria-labelledby={headingId}
      data-testid="subagents"
    >
      <h2 className="hz-concurrency__heading" id={headingId}>
        {copy("page.concurrency.subagents.heading")}
      </h2>
      {reading.kind === "loading" ? (
        <p className="hz-concurrency__muted" role="status" data-testid="subagents-loading">
          {copy("page.concurrency.subagents.loading")}
        </p>
      ) : null}
      {reading.kind === "error" ? (
        <ErrorState
          title={copy("page.concurrency.subagents.errorTitle")}
          detail={reading.failure.engineText ?? reading.failure.message}
          data-testid="subagents-error"
          {...(onRefresh === undefined ? {} : { onRetry: onRefresh })}
        />
      ) : null}
      {reading.kind === "ready" && reading.runs.length === 0 ? (
        <EmptyState
          title={copy("page.concurrency.subagents.emptyTitle")}
          description={copy("page.concurrency.subagents.emptyBody")}
          data-testid="subagents-empty"
        />
      ) : null}
      {reading.kind === "ready" && reading.runs.length > 0 ? (
        <>
          <ul
            className="hz-concurrency__rows"
            aria-label={copy("page.concurrency.subagents.heading")}
            data-testid="subagents-list"
          >
            {reading.runs.map((run, index) => (
              <li
                className="hz-concurrency__row"
                key={`${run.subagentId}:${String(index)}`}
                data-testid="subagent-row"
                data-subagent-id={run.subagentId}
                data-status={run.status}
                data-depth={Math.max(0, Math.floor(run.depth))}
              >
                <div className="hz-concurrency__row-main">
                  <span className="hz-concurrency__row-text">{run.label}</span>
                  <Tag
                    text={copy(STATUS_KEYS[run.status])}
                    tone={STATUS_TONES[run.status]}
                    data-testid="subagent-status"
                  />
                  {run.depth > 0 ? (
                    <span className="hz-concurrency__muted">
                      {copy("page.concurrency.subagents.nested")}
                    </span>
                  ) : null}
                </div>
                <p className="hz-concurrency__progress" data-testid="subagent-progress">
                  <span data-testid="subagent-tokens">{tokensText(run, copy)}</span>
                  <span aria-hidden="true"> · </span>
                  <span data-testid="subagent-duration">{durationText(run, copy)}</span>
                </p>
                {run.error === null ? null : (
                  <p className="hz-concurrency__engine-text" data-testid="subagent-error">
                    {run.error}
                  </p>
                )}
                {onReadTranscript === undefined ? null : (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={copy("page.concurrency.subagents.readTranscriptName", {
                      label: run.label,
                    })}
                    data-testid="subagent-transcript-entry"
                    onClick={() => onReadTranscript(run)}
                  >
                    {copy("page.concurrency.subagents.readTranscript")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {onReadTranscript === undefined ? (
            <p className="hz-concurrency__muted">
              {copy("page.concurrency.subagents.transcriptUnavailable")}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
