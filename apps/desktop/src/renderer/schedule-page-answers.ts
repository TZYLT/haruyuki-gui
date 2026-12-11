/**
 * The schedule route's longer answers: one page of the run history, and the
 * create answer.
 *
 * The run history forwards the engine's own classifications, including the
 * absent ones an older entry carries, because the page draws those as "outcome
 * unknown" and a host that filled one in would be claiming a terminal state the
 * log did not record. The create answer is not a result union: a refused line was
 * never sent, so it is drawn as the grammar's issue list rather than as a failed
 * write.
 */

import type {
  SchedulePageCreateAnswer,
  SchedulePageCreateIssue,
  SchedulePageResult,
  SchedulePageRunEntry,
  SchedulePageRunPage,
} from "@haruyuki/ui";

import {
  isRecord,
  malformed,
  readBoolean,
  readCount,
  readNonNegative,
  readNullableString,
  readRunOutcome,
  readString,
  readText,
} from "./schedule-page-decode.js";
import { scheduleWriteReceiptOf } from "./schedule-page-readings.js";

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
    // The conversation a run wrote into, and its owner: a hidden transcript is
    // read per agent, so the pair travels together and neither is filled in.
    conversationId: readNullableString(value["conversationId"] ?? value["conversation_id"]),
    agentId: readNullableString(value["agentId"] ?? value["agent_id"]),
    queueItemId: readNullableString(value["queueItemId"] ?? value["queue_item_id"]),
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
