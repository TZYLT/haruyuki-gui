/**
 * The schedule page's panel state: the frames this document speaks and the one
 * reader that turns an answer into the page's own vocabulary.
 *
 * ## Why this module is separate from the transport
 *
 * The transport next door owns the channel and the pending calls; this module owns
 * what a frame means. Keeping the two apart is what makes the reader testable
 * without a DOM and the transport testable without a thousand-line fixture, and it
 * is the same split the desktop renderer uses between its page state and its
 * transport.
 *
 * ## Why a frame is narrowed rather than cast
 *
 * An answer crosses a message boundary, so its shape is data rather than a type.
 * Every value is checked against the page's own contract here, next to the sentence
 * it becomes when it cannot be read: a task that carries an unknown status, a run
 * page without its paging fields, or a receipt without a read-back pointer is a
 * frame this document cannot draw, so it becomes a failure instead of half a row.
 * That check is also what keeps an invented "done" out of the page: a run entry
 * whose status is `null` stays `null` and is drawn as unknown.
 *
 * ## What it does not do
 *
 * It holds no subscription, mints no request id and decides nothing about when a
 * call is stale. It turns one raw message into one value or one `null`.
 */

import type {
  SchedulePageCreateAnswer,
  SchedulePageCreateIssue,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageNextRun,
  SchedulePagePauseReason,
  SchedulePagePermission,
  SchedulePageReadback,
  SchedulePageResult,
  SchedulePageRunEntry,
  SchedulePageRunOpenOutcome,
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
/* The frames this document speaks                                           */
/* ------------------------------------------------------------------------- */

/** Webview to host: one port call, by action. */
const REQUEST_KIND = "schedule.page.request";

/** Host to webview: one request's answer. */
const ANSWER_KIND = "schedule.page.answer";

/** Host to webview: a create's answer. */
const CREATED_KIND = "schedule.page.created";

/** Host to webview: the pair every later answer is read under, or none. */
const BINDING_KIND = "schedule.page.binding";

/** Every action this document may ask for. */
const ACTIONS = [
  "list",
  "get",
  "runs",
  "create",
  "update",
  "trigger",
  "pause",
  "resume",
  "delete",
  "openRun",
] as const;

/** One action from {@link ACTIONS}. */
export type Action = (typeof ACTIONS)[number];

/** The one pair an answer was produced under. */
interface BindingStamp {
  readonly agentId: string;
  readonly conversationId: string;
}

/** Webview to host: one port call. */
export interface SchedulePageRequestMessage {
  readonly kind: typeof REQUEST_KIND;
  readonly requestId: string;
  readonly action: Action;
  readonly taskId?: string;
  readonly line?: string;
  /** The partial patch an update submits; the host validates every member. */
  readonly input?: Readonly<Record<string, unknown>>;
  readonly query?: SchedulePageRunQuery;
  /** The conversation a recorded run wrote into, for an open of that run. */
  readonly conversationId?: string;
  /** The agent the record attributes, when it stated one. */
  readonly agentId?: string | null;
  /** The engine's run id, when the record carries one. */
  readonly runId?: string | null;
}

/** Every message this document posts. */
export type SchedulePageOutboundMessage = SchedulePageRequestMessage;

/* ------------------------------------------------------------------------- */
/* Reading one answer                                                        */
/* ------------------------------------------------------------------------- */

/** The sentence for a frame this document could not read as its answer. */
export const UNREADABLE: SchedulePageFailure = {
  code: "malformed-reply",
  message: "the host's schedule answer could not be read",
  engineText: null,
};

/** The sentence for a call the host's conversation moved away from. */
export const STALE: SchedulePageFailure = {
  code: "unavailable",
  message: "the conversation this page reads changed before the answer arrived",
  engineText: null,
};

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the string (empty included) or `null` */
function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns the boolean, or `null` when it is not one */
function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** @param value any value @returns the finite number, or `null` */
function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param value any value @returns the non-negative whole number, or `null` */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** @param value any value @returns whether it is one of a closed list */
function oneOf<Value extends string>(value: unknown, allowed: readonly Value[]): Value | null {
  return typeof value === "string" ? (allowed.find((item) => item === value) ?? null) : null;
}

/** The task kinds a record may report. */
const TASK_TYPES: readonly SchedulePageTaskType[] = ["prompt", "command", "dream"];

/** The permission tiers a record may report. */
const PERMISSIONS: readonly SchedulePagePermission[] = ["standard", "acceptEdits", "unrestricted"];

/** The lifecycle states a record may report. */
const STATUSES: readonly SchedulePageStatus[] = [
  "active",
  "paused",
  "fired",
  "missed",
  "cancelled",
];

/** The pause reasons a record may report. */
const PAUSE_REASONS: readonly SchedulePagePauseReason[] = ["manual", "auto_failures"];

/** The run outcomes a record may report. */
const RUN_OUTCOMES: readonly SchedulePageRunOutcome[] = [
  "success",
  "failed",
  "skipped",
  "timeout",
  "cancelled",
];

/** The seven branch keys a failure may name. */
const FAILURE_CODES: readonly SchedulePageFailure["code"][] = [
  "invalid-input",
  "not-found",
  "refused",
  "unsupported",
  "unavailable",
  "timeout",
  "malformed-reply",
];

/**
 * Read one failure arm.
 *
 * @param value anything a frame carried
 * @returns the failure, or `null` when it is not one the page can draw
 */
function readFailure(value: unknown): SchedulePageFailure | null {
  const record = readRecord(value);

  if (record === null) return null;

  const code = oneOf(record["code"], FAILURE_CODES);
  const message = readText(record["message"]);
  const engineText = record["engineText"];

  if (code === null || message === null) return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { code, message, engineText };
}

/**
 * Read one result union: its failure arm is validated here, its value arm is the
 * caller's to narrow.
 *
 * @param value anything a frame carried
 * @returns the result, or `null` when it is not one
 */
function readResult(value: unknown): SchedulePageResult<unknown> | null {
  const record = readRecord(value);

  if (record === null || typeof record["ok"] !== "boolean") return null;

  if (record["ok"]) return { ok: true, value: record["value"] };

  const failure = readFailure(record["error"]);

  return failure === null ? null : { ok: false, error: failure };
}

/**
 * Read one read-time next-run projection.
 *
 * @param value anything a frame carried
 * @returns the projection, or `null` when it is not one
 */
function readNextRun(value: unknown): SchedulePageNextRun | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["state"] === "not-in-receipt") return { state: "not-in-receipt" };
  if (record["state"] !== "derived") return null;

  const at = record["at"];
  const readVia = oneOf(record["readVia"], ["list", "get"] as const);

  if (readVia === null) return null;
  if (at !== null && typeof at !== "string") return null;

  return { state: "derived", at, readVia };
}

/**
 * Read one run target, where `undefined` means the member was unreadable.
 *
 * @param value anything a frame carried
 * @returns the target, or `undefined` when it is not one
 */
function readTarget(value: unknown): SchedulePageTarget | null | undefined {
  if (value === null) return null;

  const record = readRecord(value);

  if (record === null) return undefined;

  if (record["kind"] === "new") {
    const hidden = readBoolean(record["hidden"]);

    return hidden === null ? undefined : { kind: "new", hidden };
  }

  if (record["kind"] === "existing") {
    const conversationId = readText(record["conversationId"]);

    return conversationId === null ? undefined : { kind: "existing", conversationId };
  }

  return undefined;
}

/**
 * Read the last-run projection one row carries.
 *
 * `null` is a task that never ran, which the row draws as "no last run recorded";
 * `undefined` is an unreadable projection, which fails the row rather than being
 * drawn as a run that did not happen. An outcome of either spelling is forwarded
 * as the host narrowed it, and never re-derived here.
 *
 * @param value anything a frame carried
 * @returns the projection, `null` for "no run", or `undefined` when unreadable
 */
function readLastRun(value: unknown): SchedulePageTask["lastRun"] | undefined {
  if (value === null || value === undefined) return null;

  const record = readRecord(value);

  if (record === null) return undefined;

  const at = record["at"] === null ? null : readString(record["at"]);
  const outcome = record["outcome"] === null ? null : oneOf(record["outcome"], RUN_OUTCOMES);
  const legacyOutcome =
    record["legacyOutcome"] === null ? null : readString(record["legacyOutcome"]);
  const reason = record["reason"] === null ? null : readString(record["reason"]);
  const error = record["error"] === null ? null : readString(record["error"]);
  const failedCount = record["failedCount"] === undefined ? 0 : readCount(record["failedCount"]);

  if (at === null && record["at"] !== null) return undefined;
  if (outcome === null && record["outcome"] !== null) return undefined;
  if (legacyOutcome === null && record["legacyOutcome"] !== null) return undefined;
  if (reason === null && record["reason"] !== null) return undefined;
  if (error === null && record["error"] !== null) return undefined;
  if (failedCount === null) return undefined;

  return { at, outcome, legacyOutcome, reason, error, failedCount };
}

/**
 * Read the editable current values one row carries.
 *
 * A projection missing its description or its recurrence cannot prefill a form
 * honestly, so it reads as `null` and the form starts blank instead of showing an
 * invented value.
 *
 * @param value anything a frame carried
 * @returns the edit view, or `null` when the row carried none
 */
function readEditView(value: unknown): SchedulePageTask["edit"] {
  if (value === null || value === undefined) return null;

  const record = readRecord(value);

  if (record === null) return null;

  const description = readString(record["description"]);
  const recurring = readBoolean(record["recurring"]);

  if (description === null || recurring === null) return null;

  return {
    description,
    conversationId: readString(record["conversationId"]),
    recurring,
    prompt: readString(record["prompt"]),
    payload: readString(record["payload"]),
    catchUp: readBoolean(record["catchUp"]),
    timeoutMinutes: readCount(record["timeoutMinutes"]),
    waitMinutes: readCount(record["waitMinutes"]),
  };
}

/**
 * Read one task row.
 *
 * @param value anything a frame carried
 * @returns the row, or `null` when any member is unreadable
 */
export function readTask(value: unknown): SchedulePageTask | null {
  const record = readRecord(value);

  if (record === null) return null;

  const id = readText(record["id"]);
  const name = readString(record["name"]);
  const cron = readString(record["cron"]);
  const timezone = readString(record["timezone"]);
  const status = oneOf(record["status"], STATUSES);
  const type = record["type"] === null ? null : oneOf(record["type"], TASK_TYPES);
  const permission =
    record["permission"] === null ? null : oneOf(record["permission"], PERMISSIONS);
  const pausedReason =
    record["pausedReason"] === null ? null : oneOf(record["pausedReason"], PAUSE_REASONS);
  const target = readTarget(record["target"]);
  const nextRun = readNextRun(record["nextRun"]);
  const lastRun = readLastRun(record["lastRun"]);
  const edit = readEditView(record["edit"]);

  if (id === null || name === null || cron === null || timezone === null) return null;
  if (status === null) return null;
  if (type === null && record["type"] !== null) return null;
  if (permission === null && record["permission"] !== null) return null;
  if (pausedReason === null && record["pausedReason"] !== null) return null;
  if (target === undefined || nextRun === null || lastRun === undefined) return null;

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
    nextRun,
    lastRun,
    edit,
  };
}

/**
 * Read one run-log entry.
 *
 * @param value anything a frame carried
 * @returns the entry, or `null` when any member is unreadable
 */
function readRunEntry(value: unknown): SchedulePageRunEntry | null {
  const record = readRecord(value);

  if (record === null) return null;

  const ts = readNumber(record["ts"]);
  const status =
    record["status"] === null ? null : oneOf(record["status"], ["ok", "error", "skipped"] as const);
  const outcome =
    record["outcome"] === null
      ? null
      : oneOf(record["outcome"], ["queued", "missed", "failed", "skipped"] as const);
  const runOutcome =
    record["runOutcome"] === null ? null : oneOf(record["runOutcome"], RUN_OUTCOMES);
  const runId = record["runId"] === null ? null : readText(record["runId"]);
  const duration = record["durationMs"] === null ? null : readNumber(record["durationMs"]);
  const host =
    record["host"] === null ? null : oneOf(record["host"], ["long-lived", "short-lived"] as const);

  if (ts === null) return null;
  if (status === null && record["status"] !== null) return null;
  if (outcome === null && record["outcome"] !== null) return null;
  if (runOutcome === null && record["runOutcome"] !== null) return null;
  if (runId === null && record["runId"] !== null) return null;
  if (duration === null && record["durationMs"] !== null) return null;
  if (host === null && record["host"] !== null) return null;

  return {
    ts,
    status,
    outcome,
    runOutcome,
    reason: readString(record["reason"]) ?? null,
    error: readString(record["error"]) ?? null,
    summary: readString(record["summary"]) ?? null,
    runId,
    durationMs: duration,
    host,
    // The run's destination and its owner, kept as the frame spells them; a
    // hidden transcript is read per agent, so the pair is never filled in.
    conversationId: readString(record["conversationId"]) ?? readString(record["conversation_id"]),
    agentId: readString(record["agentId"]) ?? readString(record["agent_id"]),
    queueItemId: readString(record["queueItemId"]) ?? readString(record["queue_item_id"]),
  };
}

/**
 * Read one run-history page.
 *
 * @param value anything a frame carried
 * @returns the page, or `null` when any member is unreadable
 */
export function readRunPage(value: unknown): SchedulePageRunPage | null {
  const record = readRecord(value);

  if (record === null) return null;

  const entries = record["entries"];
  const total = readNumber(record["total"]);
  const offset = readNumber(record["offset"]);
  const limit = readNumber(record["limit"]);
  const hasMore = readBoolean(record["hasMore"]);
  const nextOffset = record["nextOffset"] === null ? null : readNumber(record["nextOffset"]);

  if (!Array.isArray(entries) || total === null || offset === null || limit === null) return null;
  if (hasMore === null || (nextOffset === null && record["nextOffset"] !== null)) return null;

  const rows: SchedulePageRunEntry[] = [];

  for (const entry of entries) {
    const row = readRunEntry(entry);

    if (row === null) return null;

    rows.push(row);
  }

  return { entries: rows, total, offset, limit, hasMore, nextOffset };
}

/**
 * Read one read-back pointer.
 *
 * @param value anything a frame carried
 * @returns the pointer, or `null` when it is not one
 */
function readReadback(value: unknown): SchedulePageReadback | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["action"] === "get") {
    const taskId = readText(record["taskId"]);

    return taskId === null ? null : { action: "get", taskId };
  }

  if (record["action"] === "list") {
    const agentId = record["agentId"];

    if (agentId !== null && typeof agentId !== "string") return null;

    return { action: "list", agentId };
  }

  return null;
}

/**
 * Read one write receipt.
 *
 * @param value anything a frame carried
 * @returns the receipt, or `null` when it is not one
 */
export function readWriteReceipt(value: unknown): SchedulePageWriteReceipt | null {
  const record = readRecord(value);

  if (record === null) return null;

  const task = record["task"] === null ? null : readTask(record["task"]);
  const warning = record["warning"];
  const readback = readReadback(record["readback"]);

  if (task === null && record["task"] !== null) return null;
  if (warning !== null && typeof warning !== "string") return null;
  if (readback === null) return null;

  return { task, warning, readback };
}

/**
 * Read one delete receipt.
 *
 * `found` is the whole answer: the engine distinguishes "deleted" from "was not
 * there", and a page that assumed either would remove a row it was never told
 * about.
 *
 * @param value anything a frame carried
 * @returns the receipt, or `null` when it is not one
 */
export function readDeleteReceipt(value: unknown): SchedulePageDeleteReceipt | null {
  const record = readRecord(value);

  if (record === null) return null;

  const found = readBoolean(record["found"]);

  return found === null ? null : { found };
}

/**
 * Read one trigger outcome.
 *
 * @param value anything a frame carried
 * @returns the outcome, or `null` when it is not one
 */
export function readTriggerOutcome(value: unknown): SchedulePageTriggerOutcome | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["state"] === "started") {
    const runId = record["runId"];

    if (runId !== null && typeof runId !== "string") return null;

    return { state: "started", runId };
  }

  if (record["state"] !== "unknown") return null;

  const cause = record["cause"];

  if (cause !== null && typeof cause !== "string") return null;

  return { state: "unknown", cause };
}

/**
 * Read one run-open outcome.
 *
 * Only an opened record is an outcome: `readOnly` says which of the two
 * destinations the host reached, and a frame that omits it is not one the page
 * can draw -- a run drawn as "opened" when the host never said where is worse
 * than a failure.
 *
 * @param value anything a frame carried
 * @returns the outcome, or `null` when it is not one
 */
export function readRunOpenOutcome(value: unknown): SchedulePageRunOpenOutcome | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["state"] !== "opened") return null;

  const readOnly = readBoolean(record["readOnly"]);

  return readOnly === null ? null : { state: "opened", readOnly };
}

/**
 * Read one create issue.
 *
 * @param value anything a frame carried
 * @returns the issue, or `null` when it is not one
 */
function readCreateIssue(value: unknown): SchedulePageCreateIssue | null {
  const record = readRecord(value);

  if (record === null) return null;

  const code = readText(record["code"]);
  const message = readString(record["message"]);
  const flag = record["flag"];
  const missing = record["missing"];

  if (code === null || message === null) return null;
  if (flag !== null && typeof flag !== "string") return null;
  if (!Array.isArray(missing) || missing.some((item) => typeof item !== "string")) return null;

  return { code, message, flag, missing: missing as string[] };
}

/**
 * Read one create answer.
 *
 * @param value anything a frame carried
 * @returns the answer, or `null` when it is not one
 */
export function readCreateAnswer(value: unknown): SchedulePageCreateAnswer | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["state"] === "created") {
    const receipt = readWriteReceipt(record["receipt"]);
    const name = record["name"];

    if (receipt === null) return null;
    if (name !== null && typeof name !== "string") return null;

    return { state: "created", receipt, name };
  }

  if (record["state"] === "invalid") {
    const issues = record["issues"];

    if (!Array.isArray(issues)) return null;

    const parsed: SchedulePageCreateIssue[] = [];

    for (const issue of issues) {
      const row = readCreateIssue(issue);

      if (row === null) return null;

      parsed.push(row);
    }

    return { state: "invalid", issues: parsed };
  }

  if (record["state"] !== "failed") return null;

  const failure = readFailure(record["failure"]);

  return failure === null ? null : { state: "failed", failure };
}

/** One decoded inbound message. */
type Inbound =
  | {
      readonly kind: "binding";
      readonly stamp: BindingStamp | null;
      readonly reason: string | null;
    }
  | {
      readonly kind: "answer";
      readonly requestId: string;
      readonly stamp: BindingStamp | null;
      readonly result: SchedulePageResult<unknown>;
    }
  | {
      readonly kind: "created";
      readonly requestId: string;
      readonly stamp: BindingStamp | null;
      readonly answer: SchedulePageCreateAnswer;
    };

/**
 * Read one binding stamp, where `undefined` means the stamp was unreadable.
 *
 * `null` is a real stamp: the host held no pair when it answered. A member that
 * is present but unusable is a broken frame, which the caller turns into an
 * unreadable message rather than a stamp from a conversation nobody named.
 *
 * @param value anything a frame carried
 * @returns the stamp, `null` for none, or `undefined` when it is unreadable
 */
function readStamp(value: unknown): BindingStamp | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;

  const record = readRecord(value);

  if (record === null) return undefined;

  const agentId = readText(record["agentId"]);
  const conversationId = readText(record["conversationId"]);

  return agentId === null || conversationId === null ? undefined : { agentId, conversationId };
}

/**
 * Narrow one window message to an answer this page may apply.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the message, or `null` when it is not one of this page's
 */
export function readSchedulePageAnswer(raw: unknown): Inbound | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const kind = record["kind"];

  if (kind === BINDING_KIND) {
    const stamp = readStamp(record["binding"]);

    if (stamp === undefined) return null;

    if (stamp === null) {
      const reason = record["reason"];

      return {
        kind: "binding",
        stamp: null,
        reason: typeof reason === "string" ? reason : null,
      };
    }

    return { kind: "binding", stamp, reason: null };
  }

  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  const stamp = readStamp(record["binding"]);

  if (stamp === undefined) return null;

  if (kind === ANSWER_KIND) {
    const result = readResult(record["result"]);

    return result === null ? null : { kind: "answer", requestId, stamp, result };
  }

  if (kind === CREATED_KIND) {
    const answer = readCreateAnswer(record["answer"]);

    return answer === null ? null : { kind: "created", requestId, stamp, answer };
  }

  return null;
}
