/**
 * The schedule route's readings: a task record into the row the page draws, and
 * a write's answer into the page's receipt.
 *
 * Every function here narrows an untyped answer and never invents a value: a
 * record missing a field the row would draw is refused, not drawn with a guessed
 * default; a write receipt's task has its next run forced to "not in a receipt",
 * because the engine never projects one on a write; and a trigger's ambiguous
 * answer is an unknown outcome rather than a failure, because a repeated trigger
 * is a second run.
 *
 * The primitives are in `./schedule-page-decode.js`: this module states what each
 * reading means, not how a string is checked.
 */

import type {
  SchedulePageCreateAnswer,
  SchedulePageCreateIssue,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageReadback,
  SchedulePageResult,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";

import {
  isRecord,
  malformed,
  readBoolean,
  readCount,
  readNextRun,
  readNullableString,
  readPermission,
  readRunOutcome,
  readStatus,
  readString,
  readTarget,
  readTaskType,
  readText,
} from "./schedule-page-decode.js";

/**
 * Read the last-run projection one task record carries.
 *
 * The route forwards the data plane's decoded view, which spells these members in
 * camel case; the engine's own wire spelling is tolerated for the same reason the
 * target reader tolerates it. A record with none of the five members is a task
 * that never ran, which is `null` rather than a row of defaults: `none` is a
 * state the page states, not a value it guesses.
 *
 * @param value one task record
 * @returns the last run, or `null` when the record carried none
 */
function readLastRun(
  value: Record<string, unknown>,
): NonNullable<SchedulePageTask["lastRun"]> | null {
  const at = readNullableString(value["lastRunAt"] ?? value["last_run_at"]);
  const outcome = readRunOutcome(value["lastOutcome"] ?? value["last_outcome_v2"]);
  const legacyOutcome = readNullableString(value["lastRunOutcome"] ?? value["last_run_outcome"]);
  const reason = readNullableString(
    value["lastRunReasonV2"] ??
      value["lastRunReason"] ??
      value["last_run_reason_v2"] ??
      value["last_run_reason"],
  );
  const error = readNullableString(value["lastRunError"] ?? value["last_run_error"]);
  const failedCount = readCount(value["failedCount"] ?? value["failed_count"]);

  if (
    at === null &&
    outcome === null &&
    legacyOutcome === null &&
    reason === null &&
    error === null &&
    failedCount === null
  ) {
    return null;
  }

  return { at, outcome, legacyOutcome, reason, error, failedCount: failedCount ?? 0 };
}

/**
 * Read the editable current values one task record carries.
 *
 * A record that does not report both the description and whether it repeats
 * cannot prefill an edit form honestly, so it narrows to `null` and the form
 * starts blank instead of showing an invented value. Every other member is
 * optional in the engine's own view.
 *
 * @param value one task record
 * @returns the edit view, or `null` when the record does not report one
 */
function readEditView(
  value: Record<string, unknown>,
): NonNullable<SchedulePageTask["edit"]> | null {
  const description = readString(value["description"]);
  const recurring = readBoolean(value["recurring"]);

  if (description === null || recurring === null) return null;

  return {
    description,
    conversationId: readNullableString(value["conversationId"] ?? value["conversation_id"]),
    recurring,
    prompt: readNullableString(value["prompt"]),
    payload: readNullableString(value["payload"]),
    catchUp: readBoolean(value["catchUp"] ?? value["catch_up"]),
    timeoutMinutes: readCount(value["timeoutMinutes"] ?? value["timeout_minutes"]),
    waitMinutes: readCount(value["waitMinutes"] ?? value["wait_minutes"]),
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
    lastRun: readLastRun(value),
    edit: readEditView(value),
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
