/**
 * The conversation panel's workflow-run channel.
 *
 * ## What this module answers
 *
 * The webview cannot read the engine: it is a browser context, and the engine
 * client is a Node module. A conversation document therefore asks its host, by
 * message, for the retained workflow runs of the conversation it shows, and this
 * module answers from the host's confirmed binding.
 *
 * ## Why the request names no pair
 *
 * A document is not trusted to name its own conversation: it was opened by this
 * host, and the pair it shows is the one the feed resolved. The request carries a
 * request id and nothing else; the pair and the generation it is read under come
 * from the host's own binding, captured at the moment the request arrived. A
 * document that asked for another conversation would get this document's answer,
 * and a document that asked after the binding moved would get an answer stamped
 * with the new pair -- which the page compares with the pair it draws.
 *
 * ## Why a late answer is dropped
 *
 * A read outlives the facts it started from. The panel can be re-bound to another
 * conversation, the engine can be replaced, and the document can be disposed
 * while the read is in flight. The channel therefore captures the pairing and the
 * generation at request time and compares both after the read: an answer produced
 * for a fact that is gone is logged and not posted. The page would drop it on the
 * pair stamp anyway; dropping it here keeps a stale answer off the wire entirely.
 *
 * ## Why a failure is its own answer
 *
 * An empty list is a window -- the engine's registry holds no run for this pair
 * right now -- and the page draws it as such, so a run it listed before and does
 * not list now is reported as gone. A failed read says nothing about the list, so
 * it travels as a refusal with its sentence. The two never collapse into one.
 *
 * ## Why the message kind has a twin
 *
 * The panel side of this family lives in `webview/conversation-workflow-runs.tsx`
 * and the shell has no shared module for it yet, so the two constants below are
 * spelled in both files. They are pinned by tests on both sides; a change has to
 * land in both, and the pair of tests is what makes a half-change fail.
 */

import type {
  WorkflowExecutionsOutcomeLike,
  WorkflowExecutionsReadingLike,
  WorkflowRunsScope,
  WorkflowRunsReadPort,
} from "./workflow-runs-read.js";

/** Document to host: read the runs of the conversation this document shows. */
export const CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND = "conversation.workflow-runs.request";

/** Host to document: the reading, or the failure that replaced it. */
export const CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND = "conversation.workflow-runs.answer";

/** Why a reading could not be produced; the page branches on this value. */
export const WORKFLOW_RUNS_FAILURE_CODES = [
  /** The host has no confirmed conversation to read for. */
  "not-claimed",
  /** The request carried no usable id. */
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

/** One failure code the page branches on. */
export type WorkflowRunsFailureCode = (typeof WORKFLOW_RUNS_FAILURE_CODES)[number];

/** One run, in the members the section draws. */
export interface WorkflowRunView {
  readonly taskId: string;
  readonly name: string;
  readonly description: string;
  readonly status: string;
  readonly startedAtMs: number;
  readonly finishedAtMs: number | null;
  readonly durationMs: number;
  readonly agentsTotal: number;
  readonly agentsDone: number;
  readonly agentsFailed: number;
  readonly agentsRunning: number;
  readonly totalTokens: number;
  readonly error: string | null;
}

/** One reading of this conversation's retained runs, stamped with its pair. */
export interface WorkflowRunsReadingView {
  readonly agentId: string;
  readonly conversationId: string;
  /** How long a finished run stays listed, in ms, as the engine reported it. */
  readonly retentionMs: number;
  /** `true` when the successful answer listed no run. */
  readonly empty: boolean;
  readonly runs: readonly WorkflowRunView[];
}

/** One answer this family posts into the document. */
export type WorkflowRunsAnswer =
  | {
      readonly kind: typeof CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND;
      readonly requestId: string;
      readonly ok: true;
      readonly reading: WorkflowRunsReadingView;
    }
  | {
      readonly kind: typeof CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND;
      readonly requestId: string;
      readonly ok: false;
      readonly code: WorkflowRunsFailureCode;
      readonly detail: string;
      readonly engineText: string | null;
    };

/** What the channel needs from the link around it. */
export interface WorkflowRunsChannelOptions {
  /**
   * The conversation this panel is showing, as the host confirmed it.
   *
   * Read at answer time, not cached: a re-bind between the request and its
   * answer is exactly the case a stale reading must not survive.
   */
  readonly binding: () => { readonly agentId: string; readonly conversationId: string } | null;
  /** The engine activation this link belongs to; a move invalidates answers. */
  readonly generation: () => number;
  /** The shared read, composed over this host's command route. */
  readonly read: WorkflowRunsReadPort;
  /** Post one message into the document. */
  readonly post: (message: WorkflowRunsAnswer) => void;
  /** Diagnostic sink: codes and counts, never run text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The channel one panel document holds. */
export interface WorkflowRunsChannel {
  /** Take one message from the document; every other family is ignored. */
  receive(raw: unknown): void;
  /** Stop answering. Idempotent; an answer in flight is dropped. */
  dispose(): void;
}

/** Longest request id this channel echoes. */
const MAX_REQUEST_ID_CHARS = 128;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The request id one message names, or `null` when it is not this family's.
 *
 * @param raw one message from the document
 * @returns the id, or `null`
 */
function requestIdOf(raw: unknown): string | null {
  if (!isRecord(raw)) return null;
  if (raw["kind"] !== CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND) return null;

  const requestId = raw["requestId"];

  return typeof requestId === "string" &&
    requestId !== "" &&
    requestId.length <= MAX_REQUEST_ID_CHARS
    ? requestId
    : null;
}

/**
 * Classify one core failure into a code the page understands.
 *
 * @param code the failure's branch key
 * @returns the page's code
 */
function failureCodeOf(code: string): WorkflowRunsFailureCode {
  switch (code) {
    case "invalid-request":
      return "invalid-request";
    case "unreadable-answer":
      return "unreadable-answer";
    case "refused":
    case "REJECTED":
      return "refused";
    case "TIMEOUT":
      return "timeout";
    case "UNKNOWN_COMMAND":
      return "unsupported";
    case "MALFORMED_RESPONSE":
      return "malformed-reply";
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "AUTH_FAILED":
      return "unavailable";
    default:
      return "unavailable";
  }
}

/**
 * One run, projected onto the members the section draws.
 *
 * @param run the decoded run
 * @returns the view, or `null` when a member is not one this crossing can carry
 */
function runViewOf(run: unknown): WorkflowRunView | null {
  if (!isRecord(run)) return null;

  const taskId = run["taskId"];
  const name = run["name"];
  const description = run["description"];
  const status = run["status"];
  const startedAtMs = run["startedAtMs"];
  const finishedAtMs = run["finishedAtMs"] ?? null;
  const durationMs = run["durationMs"];
  const agentsTotal = run["agentsTotal"];
  const agentsDone = run["agentsDone"];
  const agentsFailed = run["agentsFailed"];
  const agentsRunning = run["agentsRunning"];
  const totalTokens = run["totalTokens"];
  const error = run["error"] ?? null;

  const counters = [agentsTotal, agentsDone, agentsFailed, agentsRunning, totalTokens];
  const amounts = [startedAtMs, durationMs];

  if (typeof taskId !== "string" || taskId === "") return null;
  if (typeof name !== "string" || typeof description !== "string") return null;
  if (typeof status !== "string" || status === "") return null;
  if (amounts.some((amount) => typeof amount !== "number" || !Number.isFinite(amount))) {
    return null;
  }
  if (counters.some((count) => typeof count !== "number" || !Number.isFinite(count))) {
    return null;
  }
  if (
    finishedAtMs !== null &&
    (typeof finishedAtMs !== "number" || !Number.isFinite(finishedAtMs))
  ) {
    return null;
  }
  if (error !== null && typeof error !== "string") return null;

  return {
    taskId,
    name,
    description,
    status,
    startedAtMs: startedAtMs as number,
    finishedAtMs: finishedAtMs as number | null,
    durationMs: durationMs as number,
    agentsTotal: agentsTotal as number,
    agentsDone: agentsDone as number,
    agentsFailed: agentsFailed as number,
    agentsRunning: agentsRunning as number,
    totalTokens: totalTokens as number,
    error: error as string | null,
  };
}

/**
 * Project one reading onto the crossing's view, stamped with its pair.
 *
 * @param pair the pair the read was scoped by
 * @param reading the core reading
 * @returns the view, or `null` when a run cannot be carried whole
 */
function readingViewOf(
  pair: WorkflowRunsScope,
  reading: WorkflowExecutionsReadingLike,
): WorkflowRunsReadingView | null {
  if (typeof reading.retentionMs !== "number" || !Number.isFinite(reading.retentionMs)) {
    return null;
  }

  if (!Array.isArray(reading.runs)) return null;

  const runs: WorkflowRunView[] = [];

  for (const run of reading.runs) {
    const view = runViewOf(run);

    if (view === null) return null;

    runs.push(view);
  }

  return {
    agentId: pair.agentId,
    conversationId: pair.conversationId,
    retentionMs: reading.retentionMs,
    empty: runs.length === 0,
    runs,
  };
}

/** The sentence a read that could not be completed is reported with. */
const READ_FAILED_TEXT = "The workflow runs could not be read.";

/** The sentence a document with no confirmed conversation is told. */
const NOT_CLAIMED_TEXT = "This panel has no confirmed conversation to read for yet.";

/**
 * Build the channel for one panel document.
 *
 * @param options the host's binding, generation, read and post
 * @returns the channel the link hands messages to
 */
export function createWorkflowRunsChannel(
  options: WorkflowRunsChannelOptions,
): WorkflowRunsChannel {
  const log = options.log ?? ((): void => undefined);
  let disposed = false;

  /**
   * Answer one request, if the facts it started from are still current.
   *
   * @param requestId the document's correlation id
   */
  async function answer(requestId: string): Promise<void> {
    const binding = options.binding();

    if (binding === null) {
      log("WORKFLOW_RUNS_NOT_BOUND");
      options.post(failureAnswer(requestId, "not-claimed", NOT_CLAIMED_TEXT, null));

      return;
    }

    const pair: WorkflowRunsScope = {
      agentId: binding.agentId,
      conversationId: binding.conversationId,
    };
    const generation = options.generation();

    let outcome: WorkflowExecutionsOutcomeLike;

    try {
      outcome = await options.read.read(pair);
    } catch {
      // The shared read promises a value rather than a throw; a port that breaks
      // that promise still answers, so the page does not wait forever.
      if (isCurrent(pair, generation)) {
        options.post(failureAnswer(requestId, "unavailable", READ_FAILED_TEXT, null));
      }

      return;
    }

    if (!isCurrent(pair, generation)) {
      // The panel moved while the read was in flight. The answer is true about
      // the pair it was asked for and false about the one on screen now.
      log("WORKFLOW_RUNS_STALE", { runs: outcome.ok ? outcome.value.runs.length : 0 });

      return;
    }

    if (!outcome.ok) {
      log("WORKFLOW_RUNS_FAILED", { code: outcome.failure.code });
      options.post(
        failureAnswer(
          requestId,
          failureCodeOf(outcome.failure.code),
          outcome.failure.message,
          outcome.failure.engineText,
        ),
      );

      return;
    }

    const reading = readingViewOf(pair, outcome.value);

    if (reading === null) {
      log("WORKFLOW_RUNS_UNREADABLE");

      options.post(failureAnswer(requestId, "unreadable-answer", READ_FAILED_TEXT, null));

      return;
    }

    log("WORKFLOW_RUNS_READ", { runs: reading.runs.length, empty: reading.empty });

    options.post({
      kind: CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND,
      requestId,
      ok: true,
      reading,
    });
  }

  /**
   * Whether the facts one answer started from are still the live ones.
   *
   * @param pair the pair the read was scoped by
   * @param generation the activation it began in
   * @returns whether the answer may still be posted
   */
  function isCurrent(pair: WorkflowRunsScope, generation: number): boolean {
    if (disposed) return false;
    if (options.generation() !== generation) return false;

    const binding = options.binding();

    return (
      binding !== null &&
      binding.agentId === pair.agentId &&
      binding.conversationId === pair.conversationId
    );
  }

  return {
    receive(raw) {
      if (disposed) return;

      const reading = requestIdOf(raw);

      if (reading === null) {
        // A message of another family is not this module's to interpret, and a
        // request of this family with no usable id has nobody to answer.
        if (isRecord(raw) && raw["kind"] === CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND) {
          log("WORKFLOW_RUNS_REQUEST_REFUSED");
        }

        return;
      }

      void answer(reading);
    },

    dispose() {
      disposed = true;
    },
  };
}

/**
 * One failure answer.
 *
 * @param requestId the document's correlation id
 * @param code why there is no reading
 * @param detail a sentence for the reader
 * @param engineText the engine's own words, when it wrote any
 * @returns the frame to post
 */
function failureAnswer(
  requestId: string,
  code: WorkflowRunsFailureCode,
  detail: string,
  engineText: string | null,
): WorkflowRunsAnswer {
  return {
    kind: CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND,
    requestId,
    ok: false,
    code,
    detail,
    engineText,
  };
}
