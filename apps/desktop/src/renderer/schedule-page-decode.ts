/**
 * The schedule route's answer decoding primitives.
 *
 * A route answer is untyped JSON until it is proved, and every reader in this
 * directory asks the same small questions: is this a plain record, is this
 * member text, is this value one of the engine's own statuses. They live here so
 * a value added to the vocabulary is defined once, and so the readers stay about
 * what they read rather than how a value is checked.
 *
 * `malformed` lives here for the same reason: it is the one failure an unreadable
 * answer is refused with, and every reader must refuse it the same way rather
 * than inventing a default.
 */

import type {
  SchedulePageNextRun,
  SchedulePagePermission,
  SchedulePageResult,
  SchedulePageRunOutcome,
  SchedulePageStatus,
  SchedulePageTarget,
  SchedulePageTaskType,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* Decoding primitives                                                       */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the non-empty string, or `null` */
export function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the string including an empty one, or `null` */
export function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns the nullable string field, or `null` */
export function readNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns the boolean, or `null` */
export function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** The lifecycle values the engine reports. */
const STATUSES = ["active", "paused", "fired", "missed", "cancelled"] as const;

/** The task kinds a schedule record may carry. */
const TASK_TYPES = ["prompt", "command", "dream"] as const;

/** The permission tiers a scheduled run may use. */
const PERMISSIONS = ["standard", "acceptEdits", "unrestricted"] as const;

/** @param value any value @returns the status, or `null` when it is not one */
export function readStatus(value: unknown): SchedulePageStatus | null {
  return STATUSES.find((status) => status === value) ?? null;
}

/** @param value any value @returns the task kind, or `null` */
export function readTaskType(value: unknown): SchedulePageTaskType | null {
  return TASK_TYPES.find((type) => type === value) ?? null;
}

/** @param value any value @returns the permission tier, or `null` */
export function readPermission(value: unknown): SchedulePagePermission | null {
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
export function readTarget(value: unknown): SchedulePageTarget | null | undefined {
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
export function readNextRun(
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
export function malformed<T>(part: string): SchedulePageResult<T> {
  return {
    ok: false,
    error: {
      code: "malformed-reply",
      message: `the schedule answer could not be read (${part})`,
      engineText: null,
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Decoding the run history                                                  */
/* ------------------------------------------------------------------------- */

/** A finite, non-negative number, or `null`. */
export function readNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A finite, non-negative integer, or `null`. */
export function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** The terminal outcomes the engine records. */
const RUN_OUTCOMES = ["success", "failed", "skipped", "timeout", "cancelled"] as const;

/** @param value any value @returns the terminal outcome, or `null` */
export function readRunOutcome(value: unknown): SchedulePageRunOutcome | null {
  return RUN_OUTCOMES.find((outcome) => outcome === value) ?? null;
}
