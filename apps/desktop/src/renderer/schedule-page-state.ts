/**
 * The schedule page's desktop-side mapping layer.
 *
 * ## What this module owns
 *
 * Every pure decision between a schedule route answer and the shared page's
 * vocabulary: the pane facts folded into the page's read scope and identity, the
 * transport's failure codes classified into the page's failure branches, a task
 * record narrowed into the row shape the page draws, and the three answers the
 * page treats specially -- a write receipt, a delete receipt and a trigger
 * acknowledgement.
 *
 * ## Why the trigger answer is classified here
 *
 * The engine's `cron_trigger` answer is not a boolean success: `started: false`
 * with a `reason` is a refusal the engine chose, and a timeout, a dropped link or
 * a stale answer cannot say whether the run started. The page has two different
 * outcomes for those (`refused` versus `unknown`), so the classification lives in
 * one function, and the page never learns a run id the engine did not confirm.
 * An unreadable answer is `unknown` rather than a failure for the same reason: a
 * guessed failure would invite a second run.
 *
 * ## Why a write receipt is not trusted for `next_run_at`
 *
 * The engine projects `next_run_at` only while answering a list or a get. A
 * write receipt therefore carries no derivation, and a receipt's task -- when it
 * has one -- has its next run forced to `not-in-receipt` here. The page's
 * readback pointer names the read that does answer it, so a host can follow it
 * instead of drawing the previous value as if it were current.
 *
 * ## What this module does not do
 *
 * It holds no claim, opens no channel, reads no clock and renders nothing. The
 * transport is injected into the container; the claim is spent there when the
 * transport is built. That keeps this module testable without React or a bridge.
 */

import type {
  SchedulePageCreateAnswer,
  SchedulePageCreateIssue,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageFailureCode,
  SchedulePageNextRun,
  SchedulePagePermission,
  SchedulePageReadInput,
  SchedulePageReadback,
  SchedulePageResult,
  SchedulePageRunEntry,
  SchedulePageRunOutcome,
  SchedulePageRunPage,
  SchedulePageRunQuery,
  SchedulePageStatus,
  SchedulePageTarget,
  SchedulePageTask,
  SchedulePageTaskType,
  SchedulePageTriggerOutcome,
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
/* Decoding primitives                                                       */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the non-empty string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the string including an empty one, or `null` */
function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns the nullable string field, or `null` */
function readNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns the boolean, or `null` */
function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** The lifecycle values the engine reports. */
const STATUSES = ["active", "paused", "fired", "missed", "cancelled"] as const;

/** The task kinds a schedule record may carry. */
const TASK_TYPES = ["prompt", "command", "dream"] as const;

/** The permission tiers a scheduled run may use. */
const PERMISSIONS = ["standard", "acceptEdits", "unrestricted"] as const;

/** @param value any value @returns the status, or `null` when it is not one */
function readStatus(value: unknown): SchedulePageStatus | null {
  return STATUSES.find((status) => status === value) ?? null;
}

/** @param value any value @returns the task kind, or `null` */
function readTaskType(value: unknown): SchedulePageTaskType | null {
  return TASK_TYPES.find((type) => type === value) ?? null;
}

/** @param value any value @returns the permission tier, or `null` */
function readPermission(value: unknown): SchedulePagePermission | null {
  return PERMISSIONS.find((permission) => permission === value) ?? null;
}

/**
 * Read one destination of a run.
 *
 * The data plane spells the conversation `conversationId` in its decoded view;
 * the engine's own body spelling is tolerated because a route may forward the
 * decoded body rather than the view.
 *
 * @param value any value
 * @returns the target, `null` for "not reported", or `undefined` for a malformed one
 */
function readTarget(value: unknown): SchedulePageTarget | null | undefined {
  if (value === undefined || value === null) return null;

  const record = isRecord(value) ? value : null;
  if (record === null) return undefined;

  const kind = record["kind"];

  if (kind === "new") {
    const hidden = readBoolean(record["hidden"]);
    return hidden === null ? undefined : { kind: "new", hidden };
  }

  if (kind === "existing") {
    const conversationId =
      readText(record["conversationId"]) ?? readText(record["conversation_id"]);
    return conversationId === null ? undefined : { kind: "existing", conversationId };
  }

  return undefined;
}

/**
 * Read one record's next run.
 *
 * The only derivation the engine offers is the one it computes while answering a
 * list or a get, and it arrives either as the decoded `nextRunAt` view or as the
 * read-time `next_run_at` string. Anything else means the page holds no
 * derivation, which the page draws as "next run unknown" rather than as the last
 * time it saw.
 *
 * @param record one task record
 * @param readVia the read that produced the record
 * @returns the page's next-run value
 */
function readNextRun(
  record: Readonly<Record<string, unknown>>,
  readVia: "list" | "get",
): SchedulePageNextRun {
  const view = isRecord(record["nextRunAt"]) ? record["nextRunAt"] : null;

  if (view !== null && view["state"] === "derived") {
    const at = view["at"];
    if (at === null || typeof at === "string") {
      return { state: "derived", at, readVia };
    }
  }

  const raw = record["next_run_at"];
  if (typeof raw === "string") return { state: "derived", at: raw, readVia };
  if (raw === null) return { state: "derived", at: null, readVia };

  return { state: "not-in-receipt" };
}

/* ------------------------------------------------------------------------- */
/* Decoding the route's readings                                             */
/* ------------------------------------------------------------------------- */

/** The failure for an answer this build could not read; no value is assumed. */
function malformed<T>(part: string): SchedulePageResult<T> {
  return {
    ok: false,
    error: {
      code: "malformed-reply",
      message: `the schedule answer could not be read (${part})`,
      engineText: null,
    },
  };
}

/**
 * Read one task record into the row the page draws.
 *
 * The page's row needs the fields it lists and tolerates extra ones, which is
 * what lets a host pass the data plane's fuller view unchanged. A record missing
 * a field the row would draw is `null`, never a guessed default: a task drawn
 * with an invented status is worse than a list the page reports as unreadable.
 *
 * @param value one task record
 * @param readVia the read that produced it, for the next-run derivation
 * @returns the page's task, or `null` when the record is not one
 */
export function scheduleTaskOf(value: unknown, readVia: "list" | "get"): SchedulePageTask | null {
  if (!isRecord(value)) return null;

  const id = readText(value["id"]);
  const name = readString(value["name"]);
  const cron = readString(value["cron"]);
  const timezone = readString(value["timezone"]);
  const status = readStatus(value["status"]);

  if (id === null) return null;
  if (name === null) return null;
  if (cron === null) return null;
  if (timezone === null) return null;
  if (status === null) return null;

  const rawType = value["type"];
  const type = rawType === undefined || rawType === null ? null : readTaskType(rawType);
  if (rawType !== undefined && rawType !== null && type === null) return null;

  const target = readTarget(value["target"]);
  if (target === undefined) return null;

  const rawPermission = value["permission"];
  const permission =
    rawPermission === undefined || rawPermission === null ? null : readPermission(rawPermission);
  if (rawPermission !== undefined && rawPermission !== null && permission === null) return null;

  const rawPaused = value["pausedReason"] ?? value["paused_reason"];
  const pausedReason =
    rawPaused === undefined || rawPaused === null
      ? null
      : rawPaused === "manual" || rawPaused === "auto_failures"
        ? rawPaused
        : undefined;
  if (pausedReason === undefined) return null;

  return {
    id,
    name,
    cron,
    timezone,
    type,
    target,
    permission,
    status,
    pausedReason,
    nextRun: readNextRun(value, readVia),
  };
}

/**
 * Read a list answer into the page's rows.
 *
 * One undecodable row fails the whole read rather than being dropped: a silently
 * shorter list reads as a complete one, and the page has no "partial" sentence to
 * admit the omission with.
 *
 * @param reading the list reading
 * @returns the page's rows, or the read failure
 */
export function scheduleReadTasks(
  reading: unknown,
): SchedulePageResult<readonly SchedulePageTask[]> {
  const record = isRecord(reading) ? reading : null;
  const rawTasks = record === null ? undefined : record["tasks"];

  if (!Array.isArray(rawTasks)) return malformed("tasks");

  const tasks: SchedulePageTask[] = [];

  for (const raw of rawTasks) {
    const task = scheduleTaskOf(raw, "list");
    if (task === null) return malformed("task");
    tasks.push(task);
  }

  return { ok: true, value: tasks };
}

/**
 * Read a get answer into one row.
 *
 * @param reading the get reading
 * @returns the page's task, or the read failure
 */
export function scheduleReadTask(reading: unknown): SchedulePageResult<SchedulePageTask> {
  const record = isRecord(reading) ? reading : null;
  const task = record === null ? null : scheduleTaskOf(record["task"], "get");

  return task === null ? malformed("task") : { ok: true, value: task };
}

/**
 * Read the read-back pointer a write receipt carries.
 *
 * A receipt that names no pointer is read through the task it returned, or
 * through the claim's agent when it returned none: those are the two reads the
 * data plane itself names for the same receipts. The pointer is never invented
 * from a task the receipt did not return.
 *
 * @param value the receipt's `readback` member
 * @param task the task the receipt carried, when it carried one
 * @param fallbackAgentId the agent to list when the receipt names neither
 * @returns the page's read-back pointer
 */
function readReadback(
  value: unknown,
  task: SchedulePageTask | null,
  fallbackAgentId: string | null,
): SchedulePageReadback {
  const record = isRecord(value) ? value : null;

  if (record !== null) {
    if (record["action"] === "get") {
      const taskId = readText(record["taskId"]) ?? readText(record["task_id"]);
      if (taskId !== null) return { action: "get", taskId };
    }

    if (record["action"] === "list") {
      const agentId = record["agentId"] ?? record["agent_id"];
      if (agentId === null || typeof agentId === "string") {
        return { action: "list", agentId };
      }
    }
  }

  if (task !== null) return { action: "get", taskId: task.id };

  return { action: "list", agentId: fallbackAgentId };
}

/**
 * Read a write receipt into the page's receipt.
 *
 * The task's next run is forced to `not-in-receipt`: the engine never projects it
 * on a write, so a value a route happened to forward is not a derivation this
 * page may draw as current.
 *
 * @param reading the write reading
 * @param fallbackAgentId the agent to list when the receipt names no read
 * @returns the page's receipt, or the read failure
 */
export function scheduleWriteReceiptOf(
  reading: unknown,
  fallbackAgentId: string | null,
): SchedulePageResult<SchedulePageWriteReceipt> {
  const record = isRecord(reading) ? reading : null;
  if (record === null) return malformed("receipt");

  const rawTask = record["task"];
  const decoded = rawTask === undefined || rawTask === null ? null : scheduleTaskOf(rawTask, "get");
  if (rawTask !== undefined && rawTask !== null && decoded === null) return malformed("task");

  const rawWarning = record["warning"];
  if (rawWarning !== undefined && rawWarning !== null && typeof rawWarning !== "string") {
    return malformed("warning");
  }

  const task =
    decoded === null ? null : { ...decoded, nextRun: { state: "not-in-receipt" as const } };

  return {
    ok: true,
    value: {
      task,
      warning: rawWarning === undefined || rawWarning === null ? null : rawWarning,
      readback: readReadback(record["readback"], task, fallbackAgentId),
    },
  };
}

/**
 * Read a delete receipt.
 *
 * `found: false` is an answer, not a failure: the row the reader deleted was
 * already gone, and the page says so instead of pretending it deleted it.
 *
 * @param reading the delete reading
 * @returns the page's receipt, or the read failure
 */
export function scheduleDeleteReceiptOf(
  reading: unknown,
): SchedulePageResult<SchedulePageDeleteReceipt> {
  const record = isRecord(reading) ? reading : null;
  const found = record === null ? null : readBoolean(record["found"]);

  return found === null ? malformed("found") : { ok: true, value: { found } };
}

/**
 * Read a trigger answer into the page's outcome.
 *
 * `started: false` is the engine refusing to start the run: its `reason` is
 * relayed verbatim and no run id exists to show. `started: true` may name the
 * run the host correlated; a run id is drawn only when it is a non-empty string.
 * Everything else -- an unreadable reading, an absent acknowledgement, the data
 * plane's own `state: "unknown"` receipt -- is `unknown`, never a failure and
 * never a retried trigger.
 *
 * @param reading the trigger reading
 * @returns the page's outcome, or the refusal the engine gave
 */
export function scheduleTriggerOutcomeOf(
  reading: unknown,
): SchedulePageResult<SchedulePageTriggerOutcome> {
  const record = isRecord(reading) ? reading : null;

  if (record === null) {
    return { ok: true, value: { state: "unknown", cause: "malformed-reply" } };
  }

  const started = readBoolean(record["started"]);

  if (started === false) {
    return {
      ok: false,
      error: {
        code: "refused",
        message: "the engine refused to start the run",
        engineText:
          readNullableString(record["reason"]) ?? readNullableString(record["engineText"]),
      },
    };
  }

  if (started === true) {
    return {
      ok: true,
      value: {
        state: "started",
        runId: readText(record["runId"]) ?? readText(record["run_id"]),
      },
    };
  }

  // The data plane's receipt spells the same two outcomes as `state`; an older
  // route may forward one instead of the engine's acknowledgement.
  if (record["state"] === "started") {
    return {
      ok: true,
      value: { state: "started", runId: readText(record["runId"]) ?? readText(record["run_id"]) },
    };
  }

  return {
    ok: true,
    value: {
      state: "unknown",
      cause:
        readText(record["cause"]) ?? (record["state"] === "unknown" ? null : "malformed-reply"),
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Decoding the run history                                                  */
/* ------------------------------------------------------------------------- */

/** A finite, non-negative number, or `null`. */
function readNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A finite, non-negative integer, or `null`. */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** The terminal outcomes the engine records. */
const RUN_OUTCOMES = ["success", "failed", "skipped", "timeout", "cancelled"] as const;

/** @param value any value @returns the terminal outcome, or `null` */
function readRunOutcome(value: unknown): SchedulePageRunOutcome | null {
  return RUN_OUTCOMES.find((outcome) => outcome === value) ?? null;
}

/**
 * Read one run-log entry.
 *
 * The timestamp is required: an entry without one cannot be placed in the log,
 * and inventing "now" would reorder a history the engine wrote. Every other
 * member is display-only and decodes as `null`, so an older entry stays readable.
 *
 * @param value one raw entry
 * @returns the page's entry, or `null` when the record is not one
 */
function scheduleRunEntryOf(value: unknown): SchedulePageRunEntry | null {
  if (!isRecord(value)) return null;

  const ts = readNonNegative(value["ts"]);
  if (ts === null) return null;

  const status = value["status"];
  const outcome = value["outcome"];
  const host = value["host"];

  return {
    ts,
    status: status === "ok" || status === "error" || status === "skipped" ? status : null,
    outcome:
      outcome === "queued" || outcome === "missed" || outcome === "failed" || outcome === "skipped"
        ? outcome
        : null,
    runOutcome: readRunOutcome(value["runOutcome"] ?? value["run_outcome"]),
    reason: readNullableString(value["reason"]),
    error: readNullableString(value["error"]),
    summary: readNullableString(value["summary"]),
    runId: readText(value["runId"]) ?? readText(value["run_id"]),
    durationMs: readNonNegative(value["durationMs"] ?? value["duration_ms"]),
    host: host === "long-lived" || host === "short-lived" ? host : null,
  };
}

/**
 * Read one run-history page.
 *
 * The paging shape is strict: a page whose totals cannot be read would make the
 * page claim the log ended after one screen. The entries themselves decode
 * loosely field by field, as above.
 *
 * @param reading the runs reading
 * @returns the page's run history, or the read failure
 */
export function scheduleRunPageOf(reading: unknown): SchedulePageResult<SchedulePageRunPage> {
  const record = isRecord(reading) ? reading : null;
  if (record === null) return malformed("page");

  const rawEntries = record["entries"];
  const total = readCount(record["total"]);
  const offset = readCount(record["offset"]);
  const limit = readCount(record["limit"]);
  const hasMore = readBoolean(record["hasMore"] ?? record["has_more"]);

  if (!Array.isArray(rawEntries) || total === null || offset === null || limit === null) {
    return malformed("page");
  }
  if (hasMore === null) return malformed("hasMore");

  const entries: SchedulePageRunEntry[] = [];

  for (const raw of rawEntries) {
    const entry = scheduleRunEntryOf(raw);
    if (entry === null) return malformed("entry");
    entries.push(entry);
  }

  const nextOffset = record["nextOffset"] ?? record["next_offset"];

  return {
    ok: true,
    value: {
      entries,
      total,
      offset,
      limit,
      hasMore,
      nextOffset: typeof nextOffset === "number" ? readCount(nextOffset) : null,
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Decoding the create answer                                                */
/* ------------------------------------------------------------------------- */

/**
 * Read one structured create refusal.
 *
 * `code` and `message` are required because they are what the page draws; `flag`
 * and `missing` are optional in the grammar's own result and decode as empty.
 *
 * @param value one raw issue
 * @returns the page's issue, or `null` when it is unreadable
 */
function createIssueOf(value: unknown): SchedulePageCreateIssue | null {
  if (!isRecord(value)) return null;

  const code = readText(value["code"]);
  const message = readString(value["message"]);

  if (code === null || message === null) return null;

  const flag = value["flag"];
  const missing = value["missing"];

  if (flag !== undefined && flag !== null && typeof flag !== "string") return null;
  if (missing !== undefined && missing !== null) {
    if (!Array.isArray(missing) || missing.some((entry) => typeof entry !== "string")) return null;
  }

  return {
    code,
    message,
    flag: typeof flag === "string" ? flag : null,
    missing: Array.isArray(missing) ? (missing as readonly string[]) : [],
  };
}

/**
 * Read a create answer.
 *
 * `created` requires the write receipt the route forwarded; `invalid` requires at
 * least one readable issue, because a refusal with nothing to show would leave
 * the reader with a draft and no reason. Anything else is malformed: the page
 * must not claim a task was created from an answer it could not read.
 *
 * @param reading the create reading
 * @returns the page's create answer, or the read failure
 */
export function scheduleCreateAnswerOf(
  reading: unknown,
): SchedulePageResult<SchedulePageCreateAnswer> {
  const record = isRecord(reading) ? reading : null;
  if (record === null) return malformed("create");

  if (record["state"] === "invalid") {
    const rawIssues = record["issues"];

    if (!Array.isArray(rawIssues) || rawIssues.length === 0) return malformed("issues");

    const issues: SchedulePageCreateIssue[] = [];

    for (const raw of rawIssues) {
      const issue = createIssueOf(raw);
      if (issue === null) return malformed("issue");
      issues.push(issue);
    }

    return { ok: true, value: { state: "invalid", issues } };
  }

  if (record["state"] === "created") {
    const receipt = scheduleWriteReceiptOf(record["receipt"], null);
    if (!receipt.ok) return receipt;

    const name = readText(record["name"]) ?? receipt.value.task?.name ?? null;

    return { ok: true, value: { state: "created", receipt: receipt.value, name } };
  }

  return malformed("state");
}
