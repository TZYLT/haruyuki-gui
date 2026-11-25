/**
 * A tool call, drawn on two axes.
 *
 * The block carries one axis -- the execution state -- and the classifier carries
 * the other -- what the result's content says. The card's whole job is to keep
 * them apart on screen:
 *
 * | what happened                                      | drawing                                    |
 * | -------------------------------------------------- | ------------------------------------------ |
 * | success, nothing wrong in the content              | a folded line, neutral frame               |
 * | completed, then exited non-zero                    | folded, warning frame, exit code + error   |
 * | succeeded, but the world disagreed (write conflict) | folded, warning frame, the signal          |
 * | errored / interrupted / refused / incomplete       | expanded, danger frame, its original text  |
 * | running                                            | one row, info frame, expandable arguments  |
 * | awaiting approval                                  | one row, info frame, no toggle             |
 *
 * Three rules shape the implementation rather than the copy:
 *
 * - **A call waiting for an answer has no toggle; a running one does.** A request
 *   that has produced nothing has nothing to reveal, and its arguments are already
 *   drawn in the approval bar, so a second copy behind a toggle would be the same
 *   text twice. A call that is executing is the opposite case: the reader cannot
 *   see what it is doing, and a command that hangs would leave them with a label
 *   and no way to learn what was asked for. The arguments are on the block from the
 *   moment the engine sends it, so the toggle reveals something real.
 * - **A measurement that is absent renders nothing.** The classifier reports the
 *   duration as `present: false` because no field on the wire carries it, so the
 *   card draws no duration at all instead of a `0 ms` it would have had to
 *   invent, and it starts no timer to manufacture one.
 * - **The card invents no words for a result.** The states it names are the two
 *   the reader is waiting through, "running" and "waiting for approval". A
 *   result is described by its own content: an exit code, the sentence the tool
 *   wrote, the content-error signal. Nothing is summarised into a verdict this
 *   layer made up, and the failure reasons the classifier distinguishes are not
 *   given four sentences of their own -- the original text is the evidence.
 *
 * The card decides nothing about the result. `classifyToolCall` owns every
 * classification; this module reads `result` back as text for display only, and
 * never reads it to decide what kind of call it is looking at. It also does not
 * import the execution-state union: the only engine facts it names are the block
 * itself and the classifier's answer.
 */

import type { ToolCallBlock } from "@haruyuki/protocol";
import { useState, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureToolStyles } from "./tool-styles.js";
import {
  classifyToolCall,
  parseExitCode,
  type Measured,
  type OutcomeKind,
  type ToolOutcome,
} from "./tool-outcome.js";

/** Props of {@link ToolCallBlockView}. */
export interface ToolCallBlockViewProps {
  /** The tool call to draw. */
  readonly block: ToolCallBlock;
}

/**
 * The kind a reader's expand choice was made against.
 *
 * `pending` is not an {@link OutcomeKind}, and has to be nameable here anyway: a
 * call that is running can later become any terminal kind, and a choice made
 * while it ran must not survive that change.
 */
type ChoiceKind = OutcomeKind | "pending";

/**
 * Read a result payload back as text, for display only.
 *
 * This function decides nothing. It exists because the classifier exposes the
 * *conclusion* about a payload and not the payload's own words, and a failure has
 * to be shown in its original wording. Deliberately shape-agnostic: it collects
 * the string values of a record in the order they were written rather than
 * naming the diagnostic keys, so it cannot become a second, drifting copy of the
 * vocabulary the classifier reads.
 *
 * @param result the block's result value
 * @returns the text the payload carries, one part per line
 */
function payloadText(result: unknown): string {
  if (typeof result === "string") {
    return result;
  }

  if (result === null || result === undefined) {
    return "";
  }

  if (Array.isArray(result)) {
    return result
      .map((item) => payloadText(item))
      .filter((part) => part.length > 0)
      .join("\n");
  }

  if (typeof result === "object") {
    const parts: string[] = [];

    for (const value of Object.values(result as Record<string, unknown>)) {
      const part = payloadText(value);

      if (part.length > 0) parts.push(part);
    }

    return parts.join("\n");
  }

  return String(result);
}

/**
 * The first line of a payload that states something other than its exit status.
 *
 * The engine writes `Exit code: N` on a line of its own, and that line is already
 * drawn as the exit code itself; repeating it as "the error" would spend the one
 * line a folded row has on the number beside the number. Which lines are status
 * lines is asked of the classifier's own parser rather than matched again here,
 * so the two cannot disagree about what one looks like.
 *
 * @param text payload text
 * @returns the first informative line, or an empty string when there is none
 */
function firstContentLine(text: string): string {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();

    if (line.length === 0) continue;
    if (parseExitCode(line).present) continue;

    return line;
  }

  return "";
}

/**
 * The first line of the assembled arguments, with runs of whitespace collapsed.
 *
 * @param argumentsText raw assembled argument string
 * @returns a one-line summary, or an empty string when there is no argument text
 */
function summariseArguments(argumentsText: string): string {
  for (const line of argumentsText.split(/\r?\n/)) {
    const collapsed = line.replace(/\s+/g, " ").trim();

    if (collapsed.length > 0) {
      return collapsed;
    }
  }

  return "";
}

/**
 * Whether a terminal call shows its body before the reader touches anything.
 *
 * Only a real failure opens by itself: it is the one state whose whole point is
 * text nobody planned for, and folding it would hide the reason the turn stopped.
 * Everything else starts folded, which is the property that lets a conversation
 * with twenty calls stay scannable.
 *
 * @param outcome the classified call
 * @returns whether the body starts open
 */
function startsExpanded(outcome: ToolOutcome): boolean {
  return outcome.kind === "failed";
}

/**
 * The kind a reader's expand choice is remembered against.
 *
 * @param outcome the classified call
 * @returns the kind the choice is keyed to
 */
function kindOf(outcome: ToolOutcome): ChoiceKind {
  return outcome.kind;
}

/**
 * Render one tool call.
 *
 * @param props block props
 * @returns the tool-call element
 */
export function ToolCallBlockView({ block }: ToolCallBlockViewProps): ReactElement {
  ensureToolStyles();

  const t = useT();
  const outcome = classifyToolCall(block);
  const kind = kindOf(outcome);

  // The reader's choice, keyed to the kind it was made against: when a running
  // call finishes -- or a result replaces another -- the default for the new kind
  // applies instead of a stale fold hiding an error.
  const [choice, setChoice] = useState<{ kind: ChoiceKind; expanded: boolean } | null>(null);
  const expanded =
    choice !== null && choice.kind === kind ? choice.expanded : startsExpanded(outcome);

  const name =
    outcome.toolName !== null && outcome.toolName.trim().length > 0
      ? outcome.toolName
      : t("component.message.toolUnnamed");
  const argumentsText = typeof block.argumentsText === "string" ? block.argumentsText : "";
  const argumentSummary = summariseArguments(argumentsText);
  const resultText = payloadText(block.result);
  const contentLine = firstContentLine(resultText);

  /**
   * The label under which a measured exit code is shown.
   *
   * @param measured the classifier's reading
   * @returns the sentence, or null when the payload stated no code
   */
  function exitLabel(measured: Measured<number>): string | null {
    return measured.present ? t("component.message.toolExitCode", { code: measured.value }) : null;
  }

  const duration = outcome.duration.present
    ? t("component.message.toolDuration", { milliseconds: outcome.duration.value })
    : null;

  /**
   * The trailing part of the row: what this call is, in the width one line has.
   *
   * @returns the elements after the tool name, or null when the row has no
   *   trailing text to show
   */
  function tail(): ReactElement | null {
    switch (outcome.kind) {
      case "pending":
        return (
          <span className="hz-tool-call__state">
            {outcome.state === "running"
              ? t("component.message.toolRunning")
              : t("component.message.toolAwaitingApproval")}
          </span>
        );
      // A non-zero exit and a content error are drawn identically on purpose:
      // both mean "the tool ran and the answer is a problem", the reader has to
      // notice both, and neither is a reason to unfold. The code comes from the
      // classifier's own reading (absent for a write conflict, which stated
      // none), and the line after it is the payload's own sentence -- including
      // the path the tool named -- rather than a verdict written here.
      case "non-zero":
      case "content-error":
        return (
          <>
            {exitLabel(outcome.exitCode) === null ? null : (
              <span className="hz-tool-call__exit">{exitLabel(outcome.exitCode)}</span>
            )}
            {contentLine.length > 0 ? (
              <span className="hz-tool-call__content">{contentLine}</span>
            ) : null}
          </>
        );
      case "failed":
        return contentLine.length > 0 ? (
          <span className="hz-tool-call__content">{contentLine}</span>
        ) : null;
      case "ok":
        return (
          <span className="hz-tool-call__summary">
            {argumentSummary.length > 0 ? argumentSummary : t("component.message.toolNoArguments")}
          </span>
        );
    }
  }

  const row = (
    <>
      <span className="hz-tool-call__name">{name}</span>
      {tail()}
      {duration === null ? null : <span className="hz-tool-call__duration">{duration}</span>}
    </>
  );

  // A pending call is a row, and a *running* one is also a control.
  //
  // Why running became expandable
  //   The original rule was that a pending call has no result to hide, so a toggle
  //   would misdescribe it. That is true of a call waiting for an answer, which has
  //   produced nothing at all. It is wrong for one that is executing: the reader
  //   cannot see what it is doing, and a command that hangs leaves them with a label
  //   and no way to learn what was asked for. The arguments are on the block from the
  //   moment the engine sends the call, so there is something real to show and
  //   nothing is invented to show it.
  //
  //   Awaiting approval stays a plain row: its sentence is complete ("this is
  //   waiting for you"), the arguments are already drawn in the approval bar above
  //   the composer, and a second copy behind a toggle would be the same text twice.
  if (outcome.kind === "pending") {
    const expandable = outcome.state === "running";

    if (!expandable) {
      return (
        <div
          className="hz-tool-call"
          data-testid="message-block-tool_call"
          data-state={outcome.state}
          data-collapsible="false"
        >
          <div className="hz-tool-call__line">{row}</div>
        </div>
      );
    }

    return (
      <div
        className="hz-tool-call"
        data-testid="message-block-tool_call"
        data-state={outcome.state}
        data-collapsible="true"
      >
        <button
          type="button"
          className="hz-tool-call__toggle"
          aria-expanded={expanded}
          onClick={() => setChoice({ kind, expanded: !expanded })}
        >
          {row}
        </button>
        {expanded ? (
          <div className="hz-tool-call__body">
            <p className="hz-tool-call__label">{t("component.message.toolArguments")}</p>
            {argumentsText.length > 0 ? (
              <pre className="hz-tool-call__args">
                <code>{argumentsText}</code>
              </pre>
            ) : (
              <p className="hz-tool-call__empty">{t("component.message.toolNoArguments")}</p>
            )}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="hz-tool-call"
      data-testid="message-block-tool_call"
      data-outcome={outcome.kind}
      data-state={outcome.executionState}
      data-collapsible="true"
    >
      <button
        type="button"
        className="hz-tool-call__toggle"
        aria-expanded={expanded}
        onClick={() => setChoice({ kind, expanded: !expanded })}
      >
        {row}
      </button>
      {expanded ? (
        <div className="hz-tool-call__body">
          <p className="hz-tool-call__label">{t("component.message.toolArguments")}</p>
          {argumentsText.length > 0 ? (
            <pre className="hz-tool-call__args">
              <code>{argumentsText}</code>
            </pre>
          ) : (
            <p className="hz-tool-call__empty">{t("component.message.toolNoArguments")}</p>
          )}
          {resultText.length > 0 ? (
            <>
              <p className="hz-tool-call__label">{t("component.message.toolResult")}</p>
              <pre className="hz-tool-call__output">
                <code>{resultText}</code>
              </pre>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
