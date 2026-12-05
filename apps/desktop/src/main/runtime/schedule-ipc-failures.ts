/**
 * The scheduled-task route's failure vocabulary and its two classifiers.
 *
 * Kept apart from the route and its operations so the table every side pins --
 * the renderer's transport, the page's mapping layer and the route -- lives in
 * one module, and so the code that turns an action's outcome into a refusal has
 * one home. The sentences here are English ASCII for logs; the engine's own
 * words travel beside them as `engineText` and are never parsed.
 */

/** The failure codes this route can answer with. */
export const SCHEDULE_IPC_FAILURE_CODES = [
  /** The payload is not a schedule operation with a readable claim. */
  "invalid-request",
  /** The sender is not a tracked window, or its claim is gone. */
  "not-claimed",
  /** The claim resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The engine answered that no such task exists. */
  "not-found",
  /** The engine refused; its sentence travels as `engineText`. */
  "refused",
  /** The engine does not implement the command; build and engine disagree. */
  "unsupported",
  /** The engine did not answer inside the request's budget. */
  "timeout",
  /** There was no live link to send the operation on. */
  "disconnected",
  /** The pane moved while the operation was out; the answer is not delivered. */
  "stale",
  /** The answer arrived but could not be read as its operation's reading. */
  "unreadable-answer",
  /** The action itself broke its port contract (it threw). */
  "transport-failed",
] as const;

/** One code from {@link SCHEDULE_IPC_FAILURE_CODES}. */
export type ScheduleIpcFailureCode = (typeof SCHEDULE_IPC_FAILURE_CODES)[number];

/** One refusal, with the engine's own words when it wrote any. */
export interface ScheduleIpcFailureReply {
  readonly ok: false;
  readonly code: ScheduleIpcFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's own sentence, verbatim, or `null`; shown as text, never parsed. */
  readonly engineText: string | null;
}

/** One failed action: a branch key, one sentence, and the engine's words. */
export interface ScheduleActionFailure {
  /** The data plane's failure code; the branch key. */
  readonly code: string;
  /** A short English sentence for logs and fallback copy; never parsed. */
  readonly message: string;
  /** The engine's own text when one arrived, verbatim. */
  readonly engineText?: string | null;
  /** The transport classification behind the failure, when there was one. */
  readonly clientCode?: string | null;
}

/** One refusal with an English detail and no engine text. */
export function refusal(
  code: ScheduleIpcFailureCode,
  detail: string,
  engineText: string | null = null,
): ScheduleIpcFailureReply {
  return { ok: false, code, detail, engineText };
}

/**
 * Map one failed action outcome to this route's code.
 *
 * The data plane's failure codes are the shared vocabulary; `clientCode` keeps
 * the transport classification beside them, which is what separates "no live
 * link" from "the answer could not be read". `engineText` is filled only where
 * the action's sentence is the engine's own words.
 *
 * @param error the action's failure
 * @returns the refusal
 */
export function mapFailure(error: ScheduleActionFailure): ScheduleIpcFailureReply {
  switch (error.code) {
    case "invalid-input":
      return refusal("invalid-request", error.message);
    case "not-found":
      return refusal("not-found", error.message);
    case "refused":
      return refusal(
        "refused",
        "the engine refused the schedule operation",
        error.engineText ?? null,
      );
    case "unsupported":
      return refusal("unsupported", error.message);
    case "timeout":
      return refusal("timeout", error.message);
    case "malformed-reply":
      return refusal("unreadable-answer", error.message);
    case "unavailable": {
      const clientCode = error.clientCode;

      if (
        clientCode === "NOT_CONNECTED" ||
        clientCode === "SEND_FAILED" ||
        clientCode === "AUTH_FAILED"
      ) {
        return refusal("disconnected", error.message);
      }

      return refusal("transport-failed", error.message);
    }
    default:
      // A code this route does not classify is still a failure the surface must
      // not read as an empty list: the action already wrote a sentence for it.
      return refusal("transport-failed", error.message);
  }
}

/** The refusal when the payload is not a schedule request with a claim. */
export const BAD_REQUEST_TEXT = "the request is not a schedule request with a readable claim";

/** The refusal for a sender or claim this process does not know. */
export const NOT_CLAIMED_TEXT = "the schedule request presents no current pane claim";

/** The refusal for a claim that resolves to another pair. */
export const CLAIM_MISMATCH_TEXT = "the claim does not name the conversation it was issued for";

/** The refusal for an answer that outlived its claim. */
export const STALE_TEXT = "the pane moved while the schedule operation was out";

/** The refusal for a task another agent owns. */
export const FOREIGN_TASK_TEXT =
  "the task belongs to another agent, so it is not this pane's to touch";

/** The refusal for a task the verified agent does not have. */
export const NOT_FOUND_TEXT = "the engine reported no task with that id";

/** The refusal when the pre-read of a task threw. */
export const PREREAD_FAILED_TEXT = "the schedule read failed before the task could be verified";

/** The refusal when an action threw instead of answering. */
export const OPERATION_FAILED_TEXT = "the schedule action failed before it could answer";

/** The refusal when a listing names a task of another agent. */
export const FOREIGN_LISTING_TEXT = "the schedule listing names a task of another agent";
