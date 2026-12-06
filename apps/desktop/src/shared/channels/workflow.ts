/**
 * The workflow-run section's one read, as the renderer asks it and the main
 * process answers.
 *
 * ## Why the request carries a claim and no pair
 *
 * The section draws the runs of the conversation in front of the reader, and a
 * renderer can send any object on any channel. A request that named its own
 * agent and conversation would be an assertion, and the answer would be
 * attributed to whichever pane the request claimed to be. It therefore presents
 * the opaque claim the pane's own bind issued: the main process re-resolves it,
 * builds the runtime scope from the verified pair, and stamps the reading with
 * that pair. The renderer compares the stamp with the pair it is drawing, so a
 * reading that a moved pane produced is dropped instead of painted onto the
 * conversation that replaced it.
 *
 * ## Why the window travels with every reading
 *
 * The engine drops a finished run after a fixed window and states that window on
 * every reply. The reading keeps it so an empty list can be explained as "kept
 * for N minutes", which is a different fact from "nothing ever ran here".
 *
 * ## Why a failure is its own arm
 *
 * A read that failed is not an empty list. The failure arm carries a code and a
 * sentence -- the engine's own when it wrote one -- and the section never draws
 * it as "no runs": painting a refusal as an empty reading would also turn any
 * run the previous reading listed into a false "no longer listed" notice.
 *
 * ## Why the phases and the log tail are not here
 *
 * The core decoder keeps the whole engine answer, because a later surface may
 * draw an agent breakdown. The section draws status, description, start time and
 * the counters, so this crossing carries exactly those: one IPC payload per
 * reading, no more than the page can show.
 */

/** The channel the section reads on. */
export const WORKFLOW_RUNS_CHANNEL = "bridge:control.workflow.runs" as const;

/**
 * Why a reading could not be produced.
 *
 * `not-claimed` is the pane's binding being absent, stale or from another
 * window; it is a state the pane can wait out or re-claim, never an empty list.
 * The rest are the engine client's own facts under names this crossing uses.
 */
export const WORKFLOW_RUNS_FAILURE_CODES = [
  /** The presented claim is not current in this window. */
  "not-claimed",
  /** The request named no readable claim. */
  "invalid-request",
  /** The engine's answer could not be read by this build. */
  "unreadable-answer",
  /** The engine answered and refused; `engineText` is its sentence. */
  "refused",
  /** No live channel carried the request. */
  "unavailable",
  /** The engine did not answer within the command's budget. */
  "timeout",
  /** The engine does not implement the command. */
  "unsupported",
  /** Bytes arrived and did not decode. */
  "malformed-reply",
] as const;

/** One failure code a renderer branches on. */
export type WorkflowRunsFailureCode = (typeof WORKFLOW_RUNS_FAILURE_CODES)[number];

/** What the renderer sends: the pane's own claim, and nothing else. */
export interface WorkflowRunsRequest {
  /** The opaque token the pane's bind returned. */
  readonly claim: string;
}

/** One run, in the members the section draws. */
export interface WorkflowRunView {
  /** The id the Workflow tool returned, shared with the run's process entry. */
  readonly taskId: string;
  readonly name: string;
  readonly description: string;
  /** The engine's own status word, drawn verbatim and never mapped. */
  readonly status: string;
  readonly startedAtMs: number;
  /** Epoch ms, or `null` while the run is still going. */
  readonly finishedAtMs: number | null;
  readonly durationMs: number;
  readonly agentsTotal: number;
  readonly agentsDone: number;
  readonly agentsFailed: number;
  readonly agentsRunning: number;
  readonly totalTokens: number;
  /** The engine's failure sentence for this run, or `null`. */
  readonly error: string | null;
}

/**
 * One reading of this conversation's retained runs.
 *
 * `agentId` and `conversationId` are the verified pair the main process read
 * for: they are the engine's attribution, not the page's claim, and the page
 * compares them before drawing a row.
 */
export interface WorkflowRunsReadingView {
  readonly agentId: string;
  readonly conversationId: string;
  /** How long a finished run stays listed, in ms, as the engine reported it. */
  readonly retentionMs: number;
  /** `true` when the successful answer listed no run. */
  readonly empty: boolean;
  /** Oldest first, matching the registry's own order. */
  readonly runs: readonly WorkflowRunView[];
}

/** The answer: one reading, or one stated failure. */
export type WorkflowRunsReply =
  | { readonly ok: true; readonly reading: WorkflowRunsReadingView }
  | {
      readonly ok: false;
      readonly code: WorkflowRunsFailureCode;
      /** A sentence for the reader; the engine's own words when it refused. */
      readonly detail: string;
      /** The engine's untrusted sentence, when one arrived. */
      readonly engineText: string | null;
    };
