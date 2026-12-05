/**
 * The scheduled-task route: one channel, an operation discriminator, and the
 * pane claim that decides whose tasks the operation may touch.
 *
 * ## Why one channel rather than one per operation
 *
 * Every operation shares the same two facts -- the pane's claim and which
 * operation it asks for -- and the answer's discriminator is the operation it
 * settled. A channel per verb would let a page ask on one name and be answered
 * on another, and the allowlist can only guard a name the page cannot reach;
 * one name with a closed operation list keeps that decision in one place. The
 * omissions are the separation: `list` and `get` read, the rest write, and the
 * route refuses a write whose claim does not verify before anything is sent.
 *
 * ## Why the operation list is closed here
 *
 * The route decodes the operation from this list, and a page that sent an
 * unknown spelling would otherwise be answered by whatever branch happened to
 * fall through. The list is restated by the main-process route and the two are
 * compared in the route's own test, so a name added on one side only is caught
 * before it can silently do nothing from the page.
 *
 * ## Why the claim travels inside every payload
 *
 * The main process cannot see which pane a renderer's `invoke` came from beyond
 * the sender document, and every pane of one window shares that sender. The
 * claim the pane's own bind issued is therefore the only attribution: the route
 * re-resolves it through the same ledger and registry every other domain route
 * uses and builds the agent scope from the resolved pair, never from a value the
 * page states.
 *
 * ## Why the reading is opaque
 *
 * The reply is the main-process route's own record: a `tasks` array, a `task`
 * record, a write or trigger receipt, or a delete's `found`. Decoding those
 * belongs to the data plane in the Node package and to the page's mapping
 * layer, neither of which the renderer may value-import through this file. A
 * surface that needs a field type-imports it from `@haruyuki/ui` or its page's
 * mapping module instead of re-deriving it here.
 *
 * ## Why the failure codes are restated
 *
 * The renderer may not value-import a main-process module, and the main-process
 * module may not depend on this one for its decoder. The route's test asserts
 * this table equals the route's exported table and the page mapping layer's own
 * table, so a code added in one place cannot be silently unclassified in the
 * other.
 */

/** The one channel this route answers on. */
export const SCHEDULE_RUN_CHANNEL = "bridge:control.schedule.run" as const;

/**
 * The operations the route answers, in the route's own spelling.
 *
 * `deleteAll` is part of the family even though the page never draws it: the
 * command layer clears an agent's tasks through the same route and claim.
 */
export const SCHEDULE_RUN_OPERATIONS = [
  "list",
  "get",
  "add",
  "update",
  "trigger",
  "pause",
  "resume",
  "delete",
  "deleteAll",
] as const;

/** One operation from {@link SCHEDULE_RUN_OPERATIONS}. */
export type ScheduleRunOperation = (typeof SCHEDULE_RUN_OPERATIONS)[number];

/** The claim a pane presents: the token and the pair it was issued for. */
export interface ScheduleRunClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  /** The agent whose tasks the operation may touch. */
  readonly agentId: string;
  /** The conversation the pane was bound to; the route re-checks it. */
  readonly conversationId: string;
}

/** One list request, as the route decodes it. */
export interface ScheduleListRunPayload {
  readonly operation: "list";
  /** Narrow the agent's tasks to those targeting this conversation. */
  readonly conversationId?: string;
  readonly claim: ScheduleRunClaim;
}

/** One task-addressed request, as the route decodes it. */
export interface ScheduleTaskRunPayload {
  readonly operation: "get" | "trigger" | "pause" | "resume" | "delete";
  /** The task the operation addresses; the route verifies its owner first. */
  readonly taskId: string;
  readonly claim: ScheduleRunClaim;
}

/** The clear-an-agent request, as the route decodes it. */
export interface ScheduleDeleteAllRunPayload {
  readonly operation: "deleteAll";
  readonly claim: ScheduleRunClaim;
}

/**
 * One create or update request.
 *
 * The body is built by the schedule syntax module and forwarded as sent; the
 * route decodes it field by field before the data plane sees it, so a page
 * cannot hand the action a value of the wrong type just because it was typed
 * into a form.
 */
export interface ScheduleWriteRunPayload {
  readonly operation: "add" | "update";
  readonly body: Readonly<Record<string, unknown>>;
  readonly claim: ScheduleRunClaim;
}

/** One request the route accepts. */
export type ScheduleRunPayload =
  | ScheduleListRunPayload
  | ScheduleTaskRunPayload
  | ScheduleDeleteAllRunPayload
  | ScheduleWriteRunPayload;

/** The failure codes this route answers with. */
export const SCHEDULE_RUN_FAILURE_CODES = [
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

/** One code from {@link SCHEDULE_RUN_FAILURE_CODES}. */
export type ScheduleRunFailureCode = (typeof SCHEDULE_RUN_FAILURE_CODES)[number];

/**
 * One refusal, with an English detail and the engine's own sentence when it
 * wrote one.
 *
 * `engineText` is `null` when the engine wrote nothing; it is shown as text and
 * never parsed for control flow.
 */
export interface ScheduleRunFailureReply {
  readonly ok: false;
  readonly code: ScheduleRunFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`. */
  readonly engineText: string | null;
}

/**
 * One answer.
 *
 * `operation` is the request's own discriminator, echoed so a page can prove the
 * reading belongs to the operation it asked: a write receipt can never be drawn
 * as a listing. The reading is the route's record, forwarded untouched.
 */
export type ScheduleRunReply =
  | {
      readonly ok: true;
      readonly operation: ScheduleRunOperation;
      readonly reading: Readonly<Record<string, unknown>>;
    }
  | ScheduleRunFailureReply;
