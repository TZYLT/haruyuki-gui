/**
 * The schedule vocabulary and reply codec.
 *
 * Task kinds, permission tiers, the decoded task/run shapes and the functions
 * that turn an engine payload into them. The action layer (`schedule.ts`) and
 * the flag parser (`schedule-syntax.ts`) both read this vocabulary, so a tier
 * renamed here is renamed everywhere; the decoders are pure and take no port.
 *
 * ## `next_run_at` is a read-time value, never persisted
 *
 * The engine projects `next_run_at` while answering the `schedule.list` and `schedule.get` capabilities,
 * from its registered signal sources. It is not written to the schedule file, so
 * it cannot go stale after an edit and is recomputed on the next read.
 * {@link ScheduleNextRun} therefore has a `derived` arm for those two reads and a
 * `not-in-receipt` arm for write receipts, which never carry a value.
 */

import type { EngineClientError } from "./errors.js";

/* Vocabulary --------------------------------------------------------------- */

/** The permission tiers a scheduled run may use. */
export const SCHEDULE_PERMISSION_TIERS = ["standard", "acceptEdits", "unrestricted"] as const;
export type SchedulePermissionTier = (typeof SCHEDULE_PERMISSION_TIERS)[number];

/** The task kinds a create may ask for; `dream` is engine-owned. */
export const SCHEDULE_ADD_TASK_TYPES = ["prompt", "command"] as const;
export type ScheduleAddTaskType = (typeof SCHEDULE_ADD_TASK_TYPES)[number];

/** Every task kind a reply may report. */
export const SCHEDULE_TASK_TYPES = ["prompt", "command", "dream"] as const;
export type ScheduleTaskType = (typeof SCHEDULE_TASK_TYPES)[number];

/** One task lifecycle state. */
export type ScheduleTaskStatus = "active" | "paused" | "fired" | "missed" | "cancelled";

/** The terminal outcome recorded beside the legacy run outcome. */
export type ScheduleRunOutcome = "success" | "failed" | "skipped" | "timeout" | "cancelled";

/** Where a scheduled run goes. Wire spelling differs; the view is camel case. */
export type ScheduleTarget =
  | { readonly kind: "new"; readonly hidden: boolean }
  | { readonly kind: "existing"; readonly conversationId: string };

/** The wire spelling of {@link ScheduleTarget}; sent unchanged. */
export type ScheduleTargetBody =
  | { readonly kind: "new"; readonly hidden: boolean }
  | { readonly kind: "existing"; readonly conversation_id: string };

/**
 * When the scheduler next wants a task's attention.
 *
 * `derived` is a value read from `schedule.list` or `schedule.get`; `at: null` means the
 * task has no wake (not active, or a type no signal source owns), not "now".
 * `not-in-receipt` means a write cannot answer it: read the task back.
 */
export type ScheduleNextRun =
  | { readonly state: "derived"; readonly at: string | null; readonly readVia: "list" | "get" }
  | { readonly state: "not-in-receipt" };

/** One task, decoded for a page. */
export interface ScheduleTaskView {
  readonly id: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly name: string;
  readonly description: string;
  readonly cron: string;
  readonly timezone: string;
  readonly recurring: boolean;
  readonly prompt: string;
  readonly status: ScheduleTaskStatus;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly lastFiredAt: string | null;
  readonly fireCount: number;
  readonly cancelReason: string | null;
  readonly jitterOffsetMs: number;
  readonly lastRunAt: string | null;
  readonly lastRunOutcome: string | null;
  readonly lastRunReason: string | null;
  readonly lastRunError: string | null;
  readonly lastMissedAt: string | null;
  readonly missedCount: number;
  readonly failedCount: number;
  readonly scheduledFor: string | null;
  readonly firedAt: string | null;
  readonly missedAt: string | null;
  /** `null` when the engine did not report the field (an older task record). */
  readonly type: ScheduleTaskType | null;
  readonly payload: string | null;
  readonly target: ScheduleTarget | null;
  readonly permission: SchedulePermissionTier | null;
  readonly catchUp: boolean | null;
  readonly timeoutMinutes: number | null;
  readonly waitMinutes: number | null;
  readonly pausedReason: "manual" | "auto_failures" | null;
  readonly lastOutcome: ScheduleRunOutcome | null;
  readonly lastRunReasonV2: string | null;
  readonly nextRunAt: ScheduleNextRun;
}

/** One run-log entry, decoded for a page. */
export interface ScheduleRunEntry {
  readonly ts: number;
  readonly jobId: string;
  readonly action: string;
  readonly status: "ok" | "error" | "skipped" | null;
  readonly outcome: "queued" | "missed" | "failed" | "skipped" | null;
  readonly runOutcome: ScheduleRunOutcome | null;
  readonly reason: string | null;
  readonly error: string | null;
  readonly summary: string | null;
  readonly agentId: string | null;
  readonly conversationId: string | null;
  readonly runId: string | null;
  readonly host: "long-lived" | "short-lived" | null;
  readonly durationMs: number | null;
  readonly runAtMs: number | null;
  readonly queueItemId: string | null;
  readonly scheduledFor: string | null;
  readonly firedAt: string | null;
  readonly missedCount: number | null;
}

/** One page of a task's run history, in the engine's own paging shape. */
export interface ScheduleRunPage {
  readonly entries: readonly ScheduleRunEntry[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly nextOffset: number | null;
}

/* Decode primitives (shared with the request layer) ------------------------ */

/** Narrow an unknown to a plain record without trusting its prototype. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string, or `null`. */
export function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A string (empty included) or `null`. */
export function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A nullable string field: absent and `null` both decode as `null`. */
export function readNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A finite, non-negative number, or `null`. */
export function readNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A finite, non-negative integer, or `null`. */
export function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A boolean, or `null`. */
export function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** One permission tier, or `null`. */
export function readPermission(value: unknown): SchedulePermissionTier | null {
  return value === "standard" || value === "acceptEdits" || value === "unrestricted" ? value : null;
}

/** One task kind, or `null`. */
export function readTaskType(value: unknown): ScheduleTaskType | null {
  return value === "prompt" || value === "command" || value === "dream" ? value : null;
}

/** One terminal run outcome, or `null`. */
export function readRunOutcome(value: unknown): ScheduleRunOutcome | null {
  return value === "success" ||
    value === "failed" ||
    value === "skipped" ||
    value === "timeout" ||
    value === "cancelled"
    ? value
    : null;
}

/** One task status, or `null`. */
export function readStatus(value: unknown): ScheduleTaskStatus | null {
  return value === "active" ||
    value === "paused" ||
    value === "fired" ||
    value === "missed" ||
    value === "cancelled"
    ? value
    : null;
}

/** One wire target, mapped to the page's camel-case shape. */
export function readTarget(value: unknown): ScheduleTarget | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  if (record["kind"] === "new") {
    const hidden = readBoolean(record["hidden"]);
    return hidden === null ? null : { kind: "new", hidden };
  }
  if (record["kind"] === "existing") {
    const conversationId = readString(record["conversation_id"]);
    return conversationId === null ? null : { kind: "existing", conversationId };
  }
  return null;
}

/** The receipt-side next run: the value is never taken from a write reply. */
export const NEXT_RUN_NOT_IN_RECEIPT: ScheduleNextRun = { state: "not-in-receipt" };

/**
 * Read the next-run projection of one task. A read answer is the only source.
 * `next_run_at` absent from a read is treated as `null` (no wake) because an
 * engine that does not project the field cannot distinguish the two.
 */
function readNextRun(record: Record<string, unknown>, readVia: "list" | "get"): ScheduleNextRun {
  const value = record["next_run_at"];
  return { state: "derived", at: typeof value === "string" ? value : null, readVia };
}

/* Task and run decoding ---------------------------------------------------- */

/**
 * Decode one task from a reply payload. Required fields are strict (a half-read
 * row would paint invented facts); optional fields decode as `null` so an older
 * engine's task stays usable.
 *
 * @param value one raw task object
 * @param readVia `list`/`get` for a read answer, `receipt` for a write reply
 * @returns the decoded task, or `null` when a required field is unreadable
 */
export function decodeScheduleTask(
  value: unknown,
  readVia: "list" | "get" | "receipt",
): ScheduleTaskView | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const id = readText(record["id"]);
  const agentId = readText(record["agent_id"]);
  const conversationId = readString(record["conversation_id"]);
  const name = readString(record["name"]);
  const description = readString(record["description"]);
  const cron = readText(record["cron"]);
  const timezone = readText(record["timezone"]);
  const recurring = readBoolean(record["recurring"]);
  const prompt = readString(record["prompt"]);
  const status = readStatus(record["status"]);
  const createdAt = readText(record["created_at"]);
  const fireCount = readCount(record["fire_count"]);
  const jitterOffsetMs = readNonNegative(record["jitter_offset_ms"]);
  const missedCount = readCount(record["missed_count"]);
  const failedCount = readCount(record["failed_count"]);
  if (
    id === null ||
    agentId === null ||
    conversationId === null ||
    name === null ||
    description === null ||
    cron === null ||
    timezone === null ||
    recurring === null ||
    prompt === null ||
    status === null ||
    createdAt === null ||
    fireCount === null ||
    jitterOffsetMs === null ||
    missedCount === null ||
    failedCount === null
  ) {
    return null;
  }
  const pausedReason = record["paused_reason"];
  return {
    id,
    agentId,
    conversationId,
    name,
    description,
    cron,
    timezone,
    recurring,
    prompt,
    status,
    createdAt,
    expiresAt: readNullableString(record["expires_at"]),
    lastFiredAt: readNullableString(record["last_fired_at"]),
    fireCount,
    cancelReason: readNullableString(record["cancel_reason"]),
    jitterOffsetMs,
    lastRunAt: readNullableString(record["last_run_at"]),
    lastRunOutcome: readNullableString(record["last_run_outcome"]),
    lastRunReason: readNullableString(record["last_run_reason"]),
    lastRunError: readNullableString(record["last_run_error"]),
    lastMissedAt: readNullableString(record["last_missed_at"]),
    missedCount,
    failedCount,
    scheduledFor: readNullableString(record["scheduled_for"]),
    firedAt: readNullableString(record["fired_at"]),
    missedAt: readNullableString(record["missed_at"]),
    type: readTaskType(record["type"]),
    payload: readString(record["payload"]),
    target: readTarget(record["target"]),
    permission: readPermission(record["permission"]),
    catchUp: readBoolean(record["catch_up"]),
    timeoutMinutes: readCount(record["timeout_minutes"]),
    waitMinutes: readCount(record["wait_minutes"]),
    pausedReason:
      pausedReason === "manual" || pausedReason === "auto_failures" || pausedReason === null
        ? pausedReason
        : null,
    lastOutcome: readRunOutcome(record["last_outcome_v2"]),
    lastRunReasonV2: readNullableString(record["last_run_reason_v2"]),
    nextRunAt: readVia === "receipt" ? NEXT_RUN_NOT_IN_RECEIPT : readNextRun(record, readVia),
  };
}

/** Decode one run-log entry; a missing required field makes the entry unreadable. */
function decodeRunEntry(value: unknown): ScheduleRunEntry | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const ts = readNonNegative(record["ts"]);
  const jobId = readText(record["jobId"]);
  const action = readText(record["action"]);
  if (ts === null || jobId === null || action === null) {
    return null;
  }
  const status = record["status"];
  const outcome = record["outcome"];
  const host = record["host"];
  return {
    ts,
    jobId,
    action,
    status: status === "ok" || status === "error" || status === "skipped" ? status : null,
    outcome:
      outcome === "queued" || outcome === "missed" || outcome === "failed" || outcome === "skipped"
        ? outcome
        : null,
    runOutcome: readRunOutcome(record["runOutcome"]),
    reason: readNullableString(record["reason"]),
    error: readNullableString(record["error"]),
    summary: readNullableString(record["summary"]),
    agentId: readNullableString(record["agentId"]),
    conversationId: readNullableString(record["conversationId"]),
    runId: readNullableString(record["runId"]),
    host: host === "long-lived" || host === "short-lived" ? host : null,
    durationMs: readNonNegative(record["durationMs"]),
    runAtMs: readNonNegative(record["runAtMs"]),
    queueItemId: readNullableString(record["queueItemId"]),
    scheduledFor: readNullableString(record["scheduledFor"]),
    firedAt: readNullableString(record["firedAt"]),
    missedCount: readCount(record["missedCount"]),
  };
}

/** Decode one run-log page, or `null` when its paging shape is unreadable. */
export function decodeScheduleRunPage(value: unknown): ScheduleRunPage | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const rawEntries = record["entries"];
  const total = readCount(record["total"]);
  const offset = readCount(record["offset"]);
  const limit = readCount(record["limit"]);
  const hasMore = readBoolean(record["hasMore"]);
  if (
    !Array.isArray(rawEntries) ||
    total === null ||
    offset === null ||
    limit === null ||
    hasMore === null
  ) {
    return null;
  }
  const entries: ScheduleRunEntry[] = [];
  for (const rawEntry of rawEntries) {
    const entry = decodeRunEntry(rawEntry);
    if (entry === null) {
      return null;
    }
    entries.push(entry);
  }
  return { entries, total, offset, limit, hasMore, nextOffset: readCount(record["nextOffset"]) };
}

/** Re-exported for callers that classify a decode failure by code. */
export type { EngineClientError };
