/**
 * The schedule page's desktop-side state: the pane's facts, the transport's
 * vocabulary and the way a route refusal becomes the page's failure.
 *
 * ## What this module owns
 *
 * The pure decisions about *where* an operation travels: the pane facts folded
 * into the page's read scope and identity, the transport's operation and failure
 * vocabulary, the body one edit is sent as, and the classification of a route
 * refusal into the page's failure branches. The answer readers -- what one task
 * record or one write receipt means -- are their own modules and are re-exported
 * from here, so the container imports one path.
 *
 * ## Why the pane is checked before anything is sent
 *
 * Every operation travels under the claim the pane's bind issued. A pane whose
 * home, agent or generation is not bound yet has no such claim, so the container
 * answers with a failure instead of sending a request the route would attribute
 * to whatever the pane resolves to at that moment.
 *
 * ## Why a stale answer is its own failure
 *
 * A re-bind or a re-pin can arrive while an operation is out. That answer belongs
 * to the pane the reader left, so it is classified as stale rather than painted
 * under the new pane; the page's own read generation handles what it should draw
 * instead.
 *
 * ## What this module does not do
 *
 * It holds no claim, opens no channel, reads no clock and renders nothing. The
 * transport is injected into the container; the claim is spent there when the
 * transport is built. That keeps this module testable without React or a bridge.
 */

import type {
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageFailureCode,
  SchedulePageReadInput,
  SchedulePageRunPage,
  SchedulePageRunQuery,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageUpdateInput,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The pane's facts                                                          */
/* ------------------------------------------------------------------------- */

/** Whether the pane's link toward the engine is up, and why not when it is down. */
export type SchedulePaneLink =
  { readonly status: "connected" } | { readonly status: "disconnected"; readonly reason: string };

/**
 * The pane facts one schedule container is drawn from.
 *
 * A home, an agent and a connection generation that the host cannot name yet are
 * `null`, not an empty string and not generation zero: an unbound claim is not a
 * claim issued for a placeholder. The page's read scope takes only the two ids it
 * knows how to filter on; the container keeps the generation for the identity
 * check that drops an answer belonging to a pane the reader has left.
 */
export interface SchedulePaneFacts {
  /** The home whose claim the transport was built under, or `null` before one. */
  readonly homeId: string | null;
  /** The agent whose tasks are read, or `null` when none is selected. */
  readonly agentId: string | null;
  /** The conversation the page is pinned to, when the pane is pinned to one. */
  readonly conversationId: string | null;
  /** The host's connection generation, or `null` before a link exists. */
  readonly generation: number | null;
  /** Whether the link that would carry an operation is up. */
  readonly link: SchedulePaneLink;
}

/**
 * Whether the pane names everything a schedule operation needs.
 *
 * Every operation is sent under the claim the transport was built with. A pane
 * whose home, agent or generation is not bound yet has no such claim, so the
 * container answers with a failure instead of sending a request the route would
 * attribute to whatever the pane resolves to at that moment.
 *
 * @param pane the pane facts
 * @returns whether the container may start an operation
 */
export function schedulePaneIsReadable(pane: SchedulePaneFacts): boolean {
  return (
    pane.link.status === "connected" &&
    pane.homeId !== null &&
    pane.homeId !== "" &&
    pane.agentId !== null &&
    pane.agentId !== "" &&
    pane.generation !== null
  );
}

/**
 * Fold the pane facts into the page's read scope.
 *
 * Only filters the pane actually knows are passed; an absent conversation is not
 * sent as an empty id, which the engine would read as a conversation named "".
 *
 * @param pane the pane facts
 * @returns the scope the page is told it reads under
 */
export function scheduleScopeOf(pane: SchedulePaneFacts): SchedulePageReadInput {
  return {
    ...(pane.agentId === null || pane.agentId === "" ? {} : { agentId: pane.agentId }),
    ...(pane.conversationId === null || pane.conversationId === ""
      ? {}
      : { conversationId: pane.conversationId }),
  };
}

/**
 * The pane's identity, as one comparable value.
 *
 * An answer is only applied while this key still describes the pane that asked
 * for it. The conversation is part of the identity too: a pane re-pinned to
 * another conversation must not paint the previous conversation's answer even
 * though the same agent and home still resolve.
 *
 * @param pane the pane facts
 * @returns one string that changes when any identity fact changes
 */
export function schedulePaneKeyOf(pane: SchedulePaneFacts): string {
  return JSON.stringify([
    pane.homeId,
    pane.agentId,
    pane.conversationId,
    pane.generation,
    pane.link.status,
  ]);
}

/* ------------------------------------------------------------------------- */
/* The transport vocabulary                                                  */
/* ------------------------------------------------------------------------- */

/** The operations the schedule transport carries, in the data plane's words. */
export const SCHEDULE_TRANSPORT_OPERATIONS = [
  "list",
  "get",
  "runs",
  "create",
  "add",
  "update",
  "trigger",
  "pause",
  "resume",
  "delete",
] as const;

/** One operation from {@link SCHEDULE_TRANSPORT_OPERATIONS}. */
export type ScheduleTransportOperation = (typeof SCHEDULE_TRANSPORT_OPERATIONS)[number];

/**
 * The failure codes the schedule route answers with.
 *
 * Restated here rather than imported: the renderer may not value-import the core
 * package, and the main-process route is not importable from this side either.
 * The transport's own test pins this table to the route's exported table, so a
 * code added there cannot be silently classified as unreadable here.
 */
export const SCHEDULE_TRANSPORT_FAILURE_CODES = [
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

/** One code from {@link SCHEDULE_TRANSPORT_FAILURE_CODES}. */
export type ScheduleTransportFailureCode = (typeof SCHEDULE_TRANSPORT_FAILURE_CODES)[number];

/** One refusal, with an English detail and the engine's own sentence when it wrote one. */
export interface ScheduleTransportFailure {
  readonly ok: false;
  readonly code: ScheduleTransportFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`; shown as text, never parsed. */
  readonly engineText: string | null;
}

/**
 * One answer: the operation's reading, or a classified refusal.
 *
 * The reading is forwarded as the data plane decoded it, not as raw wire JSON:
 * a task record carries the page's camel-case field names and the engine's
 * read-time `nextRunAt`. The transport proves the answer belongs to the operation
 * that was asked, so a write receipt can never be drawn as a listing.
 */
export type ScheduleTransportReply<Operation extends ScheduleTransportOperation> =
  | {
      readonly ok: true;
      readonly operation: Operation;
      readonly reading: Readonly<Record<string, unknown>>;
    }
  | ScheduleTransportFailure;

/** One create or update body, already built by the schedule syntax module. */
export type ScheduleTransportBody = Readonly<Record<string, unknown>>;

/**
 * Turn one page edit into the body the main-process route decodes.
 *
 * The route reads the members by the names the shared update input already
 * carries, so this mapping only drops what the edit left absent. An absent member
 * means "the engine keeps this value"; a member present as `undefined` would be
 * refused as a value of the wrong type.
 *
 * @param input the edit the page built
 * @returns the body to send
 */
export function scheduleUpdateBodyOf(input: SchedulePageUpdateInput): ScheduleTransportBody {
  const body: Record<string, unknown> = {};

  for (const [member, value] of Object.entries(input)) {
    if (value !== undefined) body[member] = value;
  }

  return body;
}

/**
 * The port the container injects.
 *
 * `list`, `get`, `runs`, `trigger`, `pause`, `resume` and `delete` are the page's
 * five verbs plus its two reads. `add` and `update` are on the same data plane and
 * on the same claim: the page's create surface sends a typed flag line through
 * `create`, which the host parses before it becomes an `add`, and nothing in this
 * shell edits a task.
 */
export interface SchedulePageTransport {
  /** Read the tasks the claim can see. */
  readonly list: (input?: SchedulePageReadInput) => Promise<ScheduleTransportReply<"list">>;
  /** Read one task back after a write. */
  readonly get: (taskId: string) => Promise<ScheduleTransportReply<"get">>;
  /** Read one page of a task's run history. */
  readonly runs: (
    taskId: string,
    query?: SchedulePageRunQuery,
  ) => Promise<ScheduleTransportReply<"runs">>;
  /** Create one task from a typed `/schedule add` line. */
  readonly create: (line: string) => Promise<ScheduleTransportReply<"create">>;
  /** Create one task from an already-built body. */
  readonly add: (input: ScheduleTransportBody) => Promise<ScheduleTransportReply<"add">>;
  /** Partially update one task. */
  readonly update: (input: ScheduleTransportBody) => Promise<ScheduleTransportReply<"update">>;
  /** Start one run now. */
  readonly trigger: (taskId: string) => Promise<ScheduleTransportReply<"trigger">>;
  /** Pause one task. */
  readonly pause: (taskId: string) => Promise<ScheduleTransportReply<"pause">>;
  /** Resume one task. */
  readonly resume: (taskId: string) => Promise<ScheduleTransportReply<"resume">>;
  /** Delete one task; `found` distinguishes a deletion from a stale row. */
  readonly delete: (taskId: string) => Promise<ScheduleTransportReply<"delete">>;
}

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

/** The claim was not available, so nothing was sent. */
export const SCHEDULE_CLAIM_UNAVAILABLE =
  "the pane has no schedule claim yet: its home, agent or connection is not bound" as const;

/** The pane moved while an operation was out, so the answer is not delivered. */
export const SCHEDULE_STALE_MOVED = "the pane moved before the schedule answer arrived" as const;

/**
 * The page's failure branch for one route code.
 *
 * The route's vocabulary is wider than the page's, so the classes are stated
 * once, here. An unclassified code is `unavailable` rather than `refused`: it
 * means this surface could not deliver or use the answer, not that the engine
 * chose to say no.
 *
 * @param code one route failure code, or a code this module invented
 * @returns the page's failure branch
 */
export function scheduleFailureCodeOf(code: string): SchedulePageFailureCode {
  switch (code) {
    case "invalid-request":
      return "invalid-input";
    case "not-found":
      return "not-found";
    case "refused":
      return "refused";
    case "unsupported":
      return "unsupported";
    case "timeout":
      return "timeout";
    case "unreadable-answer":
      return "malformed-reply";
    default:
      return "unavailable";
  }
}

/**
 * Turn one classified refusal into the page's failure.
 *
 * The engine's own sentence is relayed untouched when the route carried one. The
 * general English detail becomes the page's fallback message; the page shows the
 * engine's sentence in preference to it.
 *
 * @param failure the route's refusal
 * @returns the page's failure
 */
export function scheduleFailureOf(failure: ScheduleTransportFailure): SchedulePageFailure {
  return {
    code: scheduleFailureCodeOf(failure.code),
    message: failure.detail,
    engineText: failure.engineText,
  };
}

/**
 * The failure for a pane that has no claim to send under.
 *
 * @returns the page's failure
 */
export function scheduleClaimFailure(): SchedulePageFailure {
  return { code: "unavailable", message: SCHEDULE_CLAIM_UNAVAILABLE, engineText: null };
}

/**
 * The failure for an answer that arrived after the pane moved.
 *
 * @returns the page's failure
 */
export function scheduleStaleFailure(): SchedulePageFailure {
  return { code: "unavailable", message: SCHEDULE_STALE_MOVED, engineText: null };
}

/**
 * Whether a trigger refused this way leaves the run's outcome unknown.
 *
 * A refusal with a branch key (the engine said no, or the command is unknown) is
 * a failure. A timeout, a dropped link, a stale answer or an unreadable one
 * cannot exclude a run that started as the client stopped hearing answers, so the
 * page must show `unknown` and point at the run history instead.
 *
 * @param failure the transport's refusal
 * @returns the cause the page records, or `null` when this is a real failure
 */
export function scheduleTriggerUnknownCauseOf(failure: ScheduleTransportFailure): string | null {
  switch (failure.code) {
    case "timeout":
    case "disconnected":
    case "stale":
    case "unreadable-answer":
    case "transport-failed":
      return failure.code;
    default:
      return null;
  }
}

/* ------------------------------------------------------------------------- */
/* The readings this module hands the container                              */
/* ------------------------------------------------------------------------- */

/**
 * The answer readers live in their own modules, because "what one route answer
 * means" is a different concern from "which pane sent it and how a refusal is
 * classified". They are re-exported here so the container and its tests import
 * one path -- the surface this layer owns -- rather than knowing how the readers
 * are filed.
 */
export {
  scheduleDeleteReceiptOf,
  scheduleReadTask,
  scheduleReadTasks,
  scheduleTaskOf,
  scheduleTriggerOutcomeOf,
  scheduleWriteReceiptOf,
} from "./schedule-page-readings.js";
export { scheduleCreateAnswerOf, scheduleRunPageOf } from "./schedule-page-answers.js";
