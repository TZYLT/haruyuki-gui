/**
 * The footer strip that names the workflow runs this conversation has run.
 *
 * ## What it draws, and what it refuses to draw
 *
 * One row per retained workflow run the engine listed for this conversation: the
 * engine's own description of the run, its own status word -- a terminal one
 * included, because the registry keeps a finished run for the window it reports
 * -- and the counters it reported. Nothing else. In particular:
 *
 * - **no invented outcome.** The status word is the engine's, drawn verbatim. A
 *   run that disappears from a later reading is drawn as *no longer listed*,
 *   with the sentence that says the page cannot say why it left, beside the
 *   window the read carried -- never a number this page assumed;
 * - **no blank that reads as "no runs".** A reading with no run draws a line
 *   saying the engine lists nothing and naming the window it was told; a failed
 *   read draws the sentence the read layer stated, which is the engine's own
 *   when it refused. Neither is ever drawn as the other;
 * - **no control.** Starting, stopping and deleting a run are not built and have
 *   no command on this side of the wire, so the strip carries no button, no link
 *   and nothing focusable. A read-only fact with a pressable affordance is the
 *   defect this surface exists to avoid;
 * - **no other conversation's runs.** The reading carries the pair the engine
 *   verified; a reading about another pair is dropped before it is drawn, and the
 *   memory of what was listed is reset when the pair changes. Two panes showing
 *   two conversations therefore never trade rows.
 *
 * ## Why the disappearance is remembered here
 *
 * The fact "a run is gone" only exists in the difference between two readings,
 * and the page is the only place that holds both. The memory is keyed by the
 * conversation pair (see {@link rememberWorkflowRuns}) so it can never leak
 * across one: a pair change starts it over, a reading about another pair leaves
 * it untouched, and the strip draws none of it while the host has no reading to
 * rest the claim on.
 *
 * ## Why the section draws nothing only when the host has no answer
 *
 * An absent reading with no failure sentence means the host has not answered yet,
 * and the strip draws nothing rather than claiming anything. An empty reading is
 * an answer and draws its own line; a failed read is an answer too and draws the
 * sentence the read layer carried. The two facts that look alike on screen --
 * "nothing ran in the window" and "the read failed" -- must never look alike in
 * the page's words, which is why neither is allowed to be a blank.
 */

import { useEffect, useRef, type CSSProperties, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import {
  hasWorkflowRunNews,
  rememberWorkflowRuns,
  selectConversationWorkflowRuns,
  type ConversationWorkflowRun,
  type WorkflowRunsReading,
  type WorkflowRunsScope,
} from "./conversation-workflow-runs.js";
import {
  resolveWorkflowRunsCopy,
  workflowRunsEmptySentence,
  workflowRunsRetentionSentence,
  type WorkflowRunsCopy,
  type WorkflowRunsCopyOverrides,
} from "./conversation-workflow-runs-copy.js";

/** The strip's column: a quiet block in the footer, never a panel. */
const SECTION_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-1)",
  color: "var(--ui-color-neutral-2)",
  fontSize: "var(--ui-font-size-1)",
  lineHeight: "var(--ui-font-lineHeight-2)",
};

/** The heading is the strip's first line and stays quieter than its rows. */
const HEADING_STYLE: CSSProperties = {
  margin: "var(--ui-space-0)",
  fontWeight: "var(--ui-font-weight-medium)",
};

/** One run is a label plus what the engine reported about it. */
const LIST_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-0)",
  margin: "var(--ui-space-0)",
  paddingInlineStart: "var(--ui-space-3)",
};

/** A run's description is the row's readable part. */
const DESCRIPTION_STYLE: CSSProperties = {
  color: "var(--ui-color-neutral-3)",
};

/** The engine's status word, drawn as the engine spelled it. */
const STATUS_STYLE: CSSProperties = {
  color: "var(--ui-color-neutral-2)",
  fontVariant: "small-caps",
};

/** A paragraph in the strip: no margins, so the footer keeps its rhythm. */
const LINE_STYLE: CSSProperties = {
  margin: "var(--ui-space-0)",
};

/** Props of {@link ConversationWorkflowRuns}. */
export interface ConversationWorkflowRunsProps {
  /**
   * The reading the host made for this conversation, or nothing when it has none.
   *
   * Absent is not empty: "the host has no answer yet" draws nothing, while "the
   * engine listed no run" is a reading with an empty array, which is what makes a
   * previous listing's disappearance observable and is drawn as the engine's
   * empty window.
   */
  readonly reading?: WorkflowRunsReading | null;
  /**
   * The sentence a failed read stated, or nothing when the read did not fail.
   *
   * The read layer keeps the engine's own words when it refused and its own
   * classified sentence otherwise; the strip draws that sentence as it arrived
   * and never converts the failure into an empty reading. Null and undefined both
   * mean "no failure to report".
   */
  readonly failure?: string | null;
  /** The pair this page instance draws, as the page's params name it. */
  readonly conversation?: WorkflowRunsScope | null;
  /** A host's replacement sentences; unsupplied keys keep the catalogue's copy. */
  readonly copy?: WorkflowRunsCopyOverrides;
}

/**
 * Draw one run's counters.
 *
 * @param run the run whose counters are drawn
 * @param copy the sheet to read the labels from
 * @returns the counters line, or the sentence saying none were reported
 */
function runCounters(run: ConversationWorkflowRun, copy: WorkflowRunsCopy): ReactElement {
  if (run.progress === null) {
    return (
      <span data-testid="conversation-workflow-run-progress" data-reported="no-progress">
        {copy["page.conversation.workflowRunsNoProgress"]}
      </span>
    );
  }

  const { agentsDone, agentsFailed, agentsRunning, agentsTotal, totalTokens } = run.progress;

  return (
    <span data-testid="conversation-workflow-run-progress" data-reported="counters">
      <span data-testid="conversation-workflow-run-agents">
        {copy["page.conversation.workflowRunsAgents"]}{" "}
        <span data-count-part="done">
          {copy["page.conversation.workflowRunsDone"]} {String(agentsDone)}
        </span>
        {" · "}
        <span data-count-part="running">
          {copy["page.conversation.workflowRunsRunning"]} {String(agentsRunning)}
        </span>
        {" · "}
        <span data-count-part="failed">
          {copy["page.conversation.workflowRunsFailed"]} {String(agentsFailed)}
        </span>
        {" · "}
        <span data-count-part="scheduled">
          {copy["page.conversation.workflowRunsScheduled"]} {String(agentsTotal)}
        </span>
      </span>
      <span data-testid="conversation-workflow-run-tokens">
        {copy["page.conversation.workflowRunsTokens"]} {String(totalTokens)}
      </span>
    </span>
  );
}

/**
 * Draw the workflow runs of one conversation.
 *
 * @param props the reading, the failure sentence, the pair and the copy the host
 *   supplies
 * @returns the strip, or `null` when the host has no answer to draw
 */
export function ConversationWorkflowRuns(
  props: ConversationWorkflowRunsProps,
): ReactElement | null {
  const conversation = props.conversation ?? null;
  const t = useT();
  const view = selectConversationWorkflowRuns(props.reading, conversation);
  const previous = useRef<ReturnType<typeof rememberWorkflowRuns> | null>(null);
  const memory = rememberWorkflowRuns(previous.current, conversation, view);

  // The previous reading is written after the render that read it, which is what
  // makes the fold above a fold of the *last* reading rather than of itself.
  useEffect(() => {
    previous.current = memory;
  }, [memory]);

  const copy = resolveWorkflowRunsCopy(t, props.copy);
  const reading = view.kind === "listed" ? view.reading : null;
  const runs = view.kind === "listed" ? view.runs : [];

  // A failure is drawn only when there is no reading of this conversation's own:
  // a sentence about a read that failed must not sit under rows it did not
  // produce. Blank counts as no sentence, so a host that lost the text still gets
  // no invented one.
  const failureText = typeof props.failure === "string" ? props.failure.trim() : "";
  const failureLine = reading === null && failureText !== "" ? failureText : null;

  // An empty reading is a fact, not silence. It is drawn only when the strip has
  // nothing else to say -- a vanished run already explains the absence, and the
  // window is named there.
  const emptyLine =
    reading !== null && runs.length === 0 && memory.vanished.length === 0
      ? workflowRunsEmptySentence(t, copy, reading.retentionMs)
      : null;

  if (!hasWorkflowRunNews(view, memory) && emptyLine === null && failureLine === null) {
    return null;
  }

  // The window is the engine's report from this reading. A reading that carried
  // none leaves the sentence out rather than assuming a value.
  const retentionLine =
    memory.vanished.length === 0
      ? null
      : workflowRunsRetentionSentence(t, reading?.retentionMs ?? null);

  const state = failureLine !== null ? "failed" : emptyLine !== null ? "empty" : "listed";

  return (
    <section
      aria-label={copy["page.conversation.workflowRunsTitle"]}
      data-testid="conversation-workflow-runs"
      data-state={state}
      data-agent-id={reading?.agentId ?? null}
      data-conversation-id={reading?.conversationId ?? null}
      data-home={reading?.home ?? null}
      data-generation={reading?.generation ?? null}
      style={SECTION_STYLE}
    >
      <p style={HEADING_STYLE}>{copy["page.conversation.workflowRunsTitle"]}</p>
      {failureLine === null ? null : (
        <p data-testid="conversation-workflow-runs-failure" style={LINE_STYLE}>
          {failureLine}
        </p>
      )}
      {emptyLine === null ? null : (
        <p data-testid="conversation-workflow-runs-empty" style={LINE_STYLE}>
          {emptyLine}
        </p>
      )}
      {runs.length === 0 ? null : (
        <ul style={LIST_STYLE}>
          {runs.map((run) => (
            <li
              data-testid="conversation-workflow-run"
              data-process-id={run.processId}
              data-status={run.status}
              key={run.processId}
            >
              <span style={DESCRIPTION_STYLE}>{run.description}</span>{" "}
              <span style={STATUS_STYLE}>{run.status}</span>
              <br />
              {runCounters(run, copy)}
            </li>
          ))}
        </ul>
      )}
      {memory.vanished.length === 0 ? null : (
        <div data-testid="conversation-workflow-runs-vanished">
          <p style={HEADING_STYLE}>{copy["page.conversation.workflowRunsVanishedHeading"]}</p>
          <ul style={LIST_STYLE}>
            {memory.vanished.map((run) => (
              <li data-process-id={run.processId} key={run.processId}>
                {run.description}
              </li>
            ))}
          </ul>
          <p style={LINE_STYLE}>{copy["page.conversation.workflowRunsVanishedBody"]}</p>
          {retentionLine === null ? null : (
            <p data-testid="conversation-workflow-runs-retention" style={LINE_STYLE}>
              {retentionLine}
            </p>
          )}
        </div>
      )}
      {reading === null ? null : (
        <p data-testid="conversation-workflow-runs-attribution" style={LINE_STYLE}>
          <span data-part="agent">
            {copy["page.conversation.workflowRunsScopeAgent"]} {reading.agentId}
          </span>
          {" · "}
          <span data-part="conversation">
            {copy["page.conversation.workflowRunsScopeConversation"]} {reading.conversationId}
          </span>
          {typeof reading.home === "string" && reading.home !== "" ? (
            <>
              {" · "}
              <span data-part="home">
                {copy["page.conversation.workflowRunsScopeHome"]} {reading.home}
              </span>
            </>
          ) : null}
          {typeof reading.generation === "number" && Number.isFinite(reading.generation) ? (
            <>
              {" · "}
              <span data-part="connection">
                {copy["page.conversation.workflowRunsScopeConnection"]} {String(reading.generation)}
              </span>
            </>
          ) : null}
        </p>
      )}
    </section>
  );
}
