/**
 * The read-only transcript panel.
 *
 * Clicking the delegation anchor opens the subagent's own messages here. The
 * panel exists to answer one question -- "what did that child actually say?" --
 * and to answer it without becoming a second conversation. Everything below
 * follows from that:
 *
 * - **The data is the host's.** `runs` arrives already parsed and already
 *   classified into a state. This component never reads a store, never opens a
 *   socket, never subscribes to a feed and never fetches. A panel that fetched
 *   would need to own loading, retry and staleness, and the reader's place in
 *   the main conversation would depend on a second async lifecycle. The host
 *   knows which conversation id the engine reported and how to read it; this
 *   module only draws the result.
 * - **Read-only is structural, not a disabled composer.** There is no input, no
 *   send control, no approval bar and no composer in this tree at all -- not
 *   present-and-disabled, absent. A disabled control is still a promise that the
 *   panel could take input; the point is that it cannot. This is asserted in the
 *   test suite, because the absence of a component is the kind of fact that a
 *   later change silently reverses.
 * - **Closing returns the reader exactly where they were.** The panel is an
 *   overlay that does not query, mutate or scroll the conversation behind it, and
 *   `onClose` is a plain callback rather than a route change. Whether the
 *   conversation keeps its scroll position is then the host's single decision,
 *   not something this panel can disturb from a distance.
 * - **A run with no conversation of its own says so in words.** `unavailable` is
 *   an ordinary state, not an error: the engine reported a run whose
 *   `conversationId` is null, so there is nothing to read. An empty box would
 *   look like a loading failure; the sentence names the situation.
 * - **A failure is the engine's sentence.** `errorText` is rendered verbatim --
 *   no prefix, no rephrasing, no truncation -- because the engine's own words are
 *   the only ones with a chance of saying what went wrong. The retry control is
 *   offered, never automatic: an automatic retry on a panel mount would hammer a
 *   failing engine every time somebody clicked the anchor.
 *
 * One run means no chooser at all. A single-option picker is a control that
 * cannot change anything, and it would push the transcript down for no reason.
 */

import type { Block } from "@haruyuki/protocol";
import { useId, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";
import { MessageBlockList } from "../message/index.js";

import { ensureSubagentStyles } from "./styles.js";

/**
 * How much of a run is available to read.
 *
 * Five values rather than a boolean, because the five situations need five
 * different sentences and, in one case, a different control. Collapsing them
 * into "loaded / not loaded" is what produces an empty box that means any of
 * "still reading", "nothing yet", "no conversation" or "it broke".
 */
export type TranscriptState = "loading" | "ready" | "empty" | "unavailable" | "error";

/** One subagent run, as the host prepared it for display. */
export interface TranscriptRun {
  /** The engine's id for the run; the value the anchor passes back. */
  readonly subagentId: string;
  /** The engine's own description of the run, or its id when it named none. */
  readonly label: string;
  readonly state: TranscriptState;
  /** Parsed blocks, for a ready run. */
  readonly blocks?: readonly Block[];
  /** The engine's own sentence, for a failed run. Passed through untouched. */
  readonly errorText?: string;
}

/** Props of {@link TranscriptOverlay}. */
export interface TranscriptOverlayProps {
  /** Every run this transcript can show, in the order the engine reported them. */
  readonly runs: readonly TranscriptRun[];
  /** Which run is on screen. Must be one of `runs` for the panel to draw it. */
  readonly selectedId: string;
  /** Called with a run's id when the reader chooses another one. */
  readonly onSelect: (subagentId: string) => void;
  /** Called when the reader leaves the panel. */
  readonly onClose: () => void;
  /**
   * Called when the reader asks to read the failed run again.
   *
   * Optional: when the host has no way to retry, no retry button is drawn at
   * all rather than one that reports a click nobody listens to.
   */
  readonly onRetry?: () => void;
}

/**
 * Render the body of one run.
 *
 * The state decides the sentence, and only a `ready` run draws blocks. A
 * `ready` run with no blocks is treated as `empty`: the host is not obliged to
 * check that, and a blank body under a heading claims a transcript exists.
 *
 * @param run the selected run
 * @param onRetry the host's retry callback, when it has one
 * @param t the translator
 * @returns the body content
 */
function runBody(
  run: TranscriptRun,
  onRetry: (() => void) | undefined,
  t: ReturnType<typeof useT>,
): ReactElement {
  switch (run.state) {
    case "ready": {
      const blocks = run.blocks ?? [];

      if (blocks.length === 0) {
        return (
          <p className="hz-subagent-transcript__state" data-testid="transcript-empty">
            {t("component.transcript.empty")}
          </p>
        );
      }

      return (
        <div data-testid="transcript-ready">
          <MessageBlockList blocks={blocks} />
        </div>
      );
    }
    case "loading":
      return (
        <p className="hz-subagent-transcript__state" data-testid="transcript-loading">
          {t("component.transcript.loading")}
        </p>
      );
    case "empty":
      return (
        <p className="hz-subagent-transcript__state" data-testid="transcript-empty">
          {t("component.transcript.empty")}
        </p>
      );
    case "unavailable":
      return (
        <p className="hz-subagent-transcript__state" data-testid="transcript-unavailable">
          {t("component.transcript.unavailable")}
        </p>
      );
    case "error":
      return (
        <div data-testid="transcript-error">
          {/* The engine's sentence, untouched. It is the one piece of text on
              this panel that this module did not write, and rewriting it would
              hide what actually failed. */}
          <p className="hz-subagent-transcript__error">{run.errorText ?? ""}</p>
          {onRetry === undefined ? null : (
            <button
              type="button"
              className="hz-subagent-transcript__retry"
              data-testid="transcript-retry"
              onClick={onRetry}
            >
              {t("component.transcript.retry")}
            </button>
          )}
        </div>
      );
    default:
      // A state string this build has never heard of. The type system calls that
      // impossible; a host talking to a newer engine does not care what the
      // compiler believes, and an unrecognised state must not render as nothing.
      return (
        <p className="hz-subagent-transcript__state" data-testid="transcript-unavailable">
          {t("component.transcript.unavailable")}
        </p>
      );
  }
}

/**
 * Render the transcript panel.
 *
 * @param props the runs, the selection, and the three callbacks
 * @returns the overlay element
 */
export function TranscriptOverlay({
  runs,
  selectedId,
  onSelect,
  onClose,
  onRetry,
}: TranscriptOverlayProps): ReactElement {
  ensureSubagentStyles();

  const t = useT();
  const titleId = useId();
  const pickLabelId = useId();
  const selected = runs.find((run) => run.subagentId === selectedId) ?? runs[0];

  // The selected id as a plain value, read before any callback closes over it.
  // Narrowing `selected` at the top of a render does not survive into a
  // `runs.map()` callback: the compiler is right that the closure could outlive
  // the check, so the comparison is made against a value that needs no narrowing.
  // When no run matched and `runs` is empty this is `null`, and then no option is
  // marked -- which is the honest rendering, because nothing is selected.
  const selectedKey = selected?.subagentId ?? null;

  // One shell, whatever the state is. The header, the chooser and the exit are
  // drawn once so a reader never loses the way out when a run fails to load, and
  // so stepping between the five states cannot move the frame around them.
  return (
    <div className="hz-subagent-transcript" data-testid="subagent-transcript">
      <div className="hz-subagent-transcript__scrim" />
      {/* A named region rather than a dialog: nothing here traps focus or blocks
          the page behind it, so claiming dialog semantics would promise a modal
          behaviour this panel does not have. The label points at the heading, so
          the two cannot drift. */}
      <section
        className="hz-subagent-transcript__panel"
        data-testid="subagent-transcript-panel"
        aria-labelledby={titleId}
      >
        <div className="hz-subagent-transcript__header">
          <h2 className="hz-subagent-transcript__title" id={titleId}>
            {t("component.transcript.title")}
          </h2>
          <button
            type="button"
            className="hz-subagent-transcript__close"
            data-testid="transcript-close"
            onClick={onClose}
          >
            {t("component.transcript.close")}
          </button>
        </div>
        {/* No chooser for one run: a picker with a single option is a control
            that cannot change anything, and it would push the transcript down
            for no reason. */}
        {runs.length > 1 ? (
          <div
            className="hz-subagent-transcript__chooser"
            data-testid="transcript-chooser"
            role="group"
            aria-labelledby={pickLabelId}
          >
            <span className="hz-subagent-transcript__pick" id={pickLabelId}>
              {t("component.transcript.pick")}
            </span>
            {runs.map((run) => (
              <button
                key={run.subagentId}
                type="button"
                className="hz-subagent-transcript__option"
                data-testid="transcript-option"
                data-subagent-id={run.subagentId}
                aria-current={run.subagentId === selectedKey ? "true" : "false"}
                onClick={() => onSelect(run.subagentId)}
              >
                {run.label}
              </button>
            ))}
          </div>
        ) : null}
        {/* The body. A host that opened the panel before it knew which run it was
            for still gets a closable, self-explaining panel rather than a crash
            on an empty `runs` array. */}
        {selected === undefined ? (
          <p className="hz-subagent-transcript__state" data-testid="transcript-empty">
            {t("component.transcript.empty")}
          </p>
        ) : (
          <>
            {/* With one run there is no chooser to name it, so the label does. */}
            {runs.length > 1 ? null : (
              <p className="hz-subagent-transcript__label" data-testid="transcript-label">
                {selected.label}
              </p>
            )}
            <div className="hz-subagent-transcript__body" data-testid="transcript-body">
              {runBody(selected, onRetry, t)}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
