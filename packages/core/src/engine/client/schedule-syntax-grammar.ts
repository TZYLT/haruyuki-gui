/**
 * The schedule grammar's vocabulary and value validation.
 *
 * This module is the single source for the add-flag names, the required groups,
 * the structured error codes, the parsed-draft shape, and the validators for
 * cron expressions, IANA zones and the relative/absolute `--at` forms. The
 * scanner in `schedule-syntax-parse.ts` reads all of it from here, so a flag or a
 * rule added in one place cannot be missing from the other.
 *
 * Nothing here reads a clock: `resolveAt` takes the caller's instant, and the
 * timezone check asks `Intl` only whether a name exists.
 */

import type {
  ScheduleAddTaskType,
  SchedulePermissionTier,
  ScheduleTarget,
} from "./schedule-codec.js";

/* The exported vocabulary -------------------------------------------------- */

/** Every spelling the add grammar accepts, in the order help should list them. */
export const SCHEDULE_ADD_FLAG_NAMES = [
  "--cron",
  "--every",
  "--at",
  "--prompt",
  "--command",
  "--type",
  "--target",
  "--conversation",
  "--visible",
  "--hidden",
  "--permission",
  "--catch-up",
  "--no-catch-up",
  "--timeout",
  "--wait",
  "--tz",
  "--timezone",
  "--name",
  "--description",
] as const;

/** Required groups, as the wizard asks for them. */
export const SCHEDULE_ADD_REQUIRED_FLAGS = [
  "--cron|--every|--at",
  "--prompt|--command",
  "--target",
  "--permission",
  "--catch-up|--no-catch-up",
] as const;

/** Required only when the target is a new conversation. */
export const SCHEDULE_ADD_VISIBILITY_FLAGS = "--visible|--hidden" as const;

/** How a flag is consumed: a text run, one token, or nothing. */
type ValueKind = "text" | "single" | "boolean";

/** One flag's canonical slot and how to read its value. */
interface FlagSpec {
  /** Flags sharing a slot are alternatives, not repeatable. */
  readonly slot: string;
  readonly value: ValueKind;
}

export const FLAG_SPECS: ReadonlyMap<string, FlagSpec> = new Map<string, FlagSpec>([
  ["--cron", { slot: "schedule", value: "text" }],
  ["--every", { slot: "schedule", value: "single" }],
  ["--at", { slot: "schedule", value: "text" }],
  ["--prompt", { slot: "payload", value: "text" }],
  ["--command", { slot: "payload", value: "text" }],
  ["--type", { slot: "type", value: "single" }],
  ["--target", { slot: "target", value: "single" }],
  ["--conversation", { slot: "target", value: "single" }],
  ["--visible", { slot: "visibility", value: "boolean" }],
  ["--hidden", { slot: "visibility", value: "boolean" }],
  ["--permission", { slot: "permission", value: "single" }],
  ["--catch-up", { slot: "catch-up", value: "boolean" }],
  ["--no-catch-up", { slot: "catch-up", value: "boolean" }],
  ["--timeout", { slot: "timeout", value: "single" }],
  ["--wait", { slot: "wait", value: "single" }],
  ["--tz", { slot: "timezone", value: "single" }],
  ["--timezone", { slot: "timezone", value: "single" }],
  ["--name", { slot: "name", value: "text" }],
  ["--description", { slot: "description", value: "text" }],
]);

/* Errors ------------------------------------------------------------------- */

/** Every way the add grammar refuses a line. */
export type ScheduleSyntaxErrorCode =
  | "unknown-flag"
  | "missing-value"
  | "duplicate-flag"
  | "conflicting-flags"
  | "invalid-value"
  | "invalid-enum"
  | "invalid-timezone"
  | "invalid-cron"
  | "invalid-interval"
  | "invalid-at"
  | "at-needs-zone"
  | "clock-required"
  | "unterminated-quote"
  | "unexpected-input"
  | "missing-flags";

/** A structured refusal: what was wrong, which flag, and what was missing. */
export interface ScheduleSyntaxError {
  readonly code: ScheduleSyntaxErrorCode;
  /** A short English sentence for logs and fallback copy; never parsed. */
  readonly message: string;
  /** The offending flag spelling, when the failure names one. */
  readonly flag: string | null;
  /** The required groups still missing; empty unless `code` is `missing-flags`. */
  readonly missing: readonly string[];
}

/* Parse result ------------------------------------------------------------- */

/** The resolved schedule form of one add line. */
export type ScheduleAddSchedule =
  | { readonly kind: "cron"; readonly cron: string }
  | { readonly kind: "every"; readonly every: string; readonly cron: string }
  | {
      readonly kind: "at";
      readonly at: string;
      readonly cron: string;
      readonly scheduledFor: string;
    };

/** A complete add line, ready for the action layer. */
export interface ScheduleAddDraft {
  readonly schedule: ScheduleAddSchedule;
  readonly recurring: boolean;
  readonly type: ScheduleAddTaskType;
  /** The prompt or command body, as typed. */
  readonly text: string;
  readonly target: ScheduleTarget;
  readonly permission: SchedulePermissionTier;
  readonly catchUp: boolean;
  readonly timeoutMinutes: number | null;
  readonly waitMinutes: number | null;
  /** The validated IANA zone, or `null` when none was given (engine default). */
  readonly timezone: string | null;
  /** The resolved name; derived from the body when the flag was omitted. */
  readonly name: string;
  /** The resolved description; derived from the body when omitted. */
  readonly description: string;
  /** Advisory notes, such as an interval rounded to a clean cron step. */
  readonly notes: readonly string[];
}

/** What one add line produced. */
export type ScheduleAddParseResult =
  | { readonly kind: "parsed"; readonly draft: ScheduleAddDraft }
  | { readonly kind: "error"; readonly error: ScheduleSyntaxError };

/** Inputs the parser needs from the caller. */
export interface ScheduleAddParseOptions {
  /** The instant `--at "in 45m"` is measured from; required for that form. */
  readonly now?: Date;
}

/* Time-zone validation ----------------------------------------------------- */

/**
 * Whether a value is an IANA zone name this runtime knows.
 *
 * Validation is `Intl.DateTimeFormat` itself, the same database the rest of the
 * app uses: a name it throws on is refused, never replaced with a fallback. The
 * shape checks before the call only reject empty values, control characters and
 * whitespace, which no zone name carries and which would otherwise let a display
 * string masquerade as one.
 *
 * @param value the user's spelling
 * @returns whether the runtime accepts it as a zone
 */
export function isValidScheduleTimeZone(value: string): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed === "" || trimmed !== value || trimmed.length > 128) {
    return false;
  }
  if (/[\u0000-\u0020\u007F]/.test(trimmed)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/* Cron validation ---------------------------------------------------------- */

/** Allowed characters in the product cron dialect: digits, wildcards, lists, ranges. */
const CRON_CHARACTERS = /^[\d\s*,*/-]+$/;

/** The numeric bounds of the five classic fields. */
const CRON_FIELD_RANGES = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7 },
] as const;

/** Read one numeric cron part, or `null` when it is out of range or not a number. */
function cronNumber(part: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(part)) {
    return false;
  }
  const value = Number.parseInt(part, 10);
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Validate one comma-separated cron field against its range. */
function isValidCronField(field: string, min: number, max: number): boolean {
  if (field === "") {
    return false;
  }
  for (const part of field.split(",")) {
    if (part === "*") {
      continue;
    }
    const step = part.split("/");
    if (step.length > 2) {
      return false;
    }
    const base = step[0] ?? "";
    const quantum = step[1];
    if (quantum !== undefined && (!/^\d+$/.test(quantum) || Number.parseInt(quantum, 10) < 1)) {
      return false;
    }
    if (base === "*") {
      continue;
    }
    if (base.includes("-")) {
      const bounds = base.split("-");
      if (bounds.length !== 2) {
        return false;
      }
      const low = bounds[0] ?? "";
      const high = bounds[1] ?? "";
      if (!cronNumber(low, min, max) || !cronNumber(high, min, max)) {
        return false;
      }
      if (Number.parseInt(low, 10) > Number.parseInt(high, 10)) {
        return false;
      }
      continue;
    }
    // A bare `N/S` is outside the product dialect: the legacy matcher read it as
    // the single value N while cron-parser gives it step semantics.
    if (quantum !== undefined) {
      return false;
    }
    if (!cronNumber(base, min, max)) {
      return false;
    }
  }
  return true;
}

/**
 * Whether a five-field expression is syntactically acceptable.
 *
 * This is the product dialect: five classic numeric fields with `*`, lists,
 * ranges and wildcard steps. Names (`MON`), `?`, `L` and `#` are outside it. The
 * check is syntactic; the engine remains the semantic authority (e.g. "31
 * February"), and a create the engine rejects is still refused by the engine.
 *
 * @param expression the user's cron expression
 * @returns whether all five fields parse
 */
export function isValidCronExpression(expression: string): boolean {
  if (typeof expression !== "string" || !CRON_CHARACTERS.test(expression)) {
    return false;
  }
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return false;
  }
  return fields.every((field, index) => {
    const range = CRON_FIELD_RANGES[index];
    return range !== undefined && isValidCronField(field, range.min, range.max);
  });
}

/* Interval parsing (`--every`) --------------------------------------------- */

/** One parsed interval: the cron it means, and any rounding note. */
interface ParsedInterval {
  readonly cron: string;
  readonly note: string | null;
}

const INTERVAL_RE =
  /^(\d+)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|day|days?)$/i;

/** Nearest divisor helper for the engine's rounding rules. */
function nearestDivisor(value: number, divisors: readonly number[]): number {
  return divisors.reduce((previous, current) =>
    Math.abs(current - value) < Math.abs(previous - value) ? current : previous,
  );
}

/** Convert a minute count to the engine's cron, rounding when needed. */
function minuteCron(minutes: number): ParsedInterval {
  if (minutes <= 0) {
    return { cron: "*/1 * * * *", note: "rounded up to the 1-minute minimum" };
  }
  if (minutes >= 60) {
    const hours = Math.max(1, Math.round(minutes / 60));
    return { cron: `0 */${hours} * * *`, note: `${minutes}m rounds to every ${hours}h` };
  }
  if (60 % minutes === 0) {
    return { cron: `*/${minutes} * * * *`, note: null };
  }
  const closest = nearestDivisor(minutes, [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60]);
  return { cron: `*/${closest} * * * *`, note: `${minutes}m rounds to every ${closest}m` };
}

/**
 * Parse `--every 5m|2h|1d` into a cron expression, using the engine's rounding
 * rules so a value the command line accepts means the same schedule here.
 *
 * @param raw the interval as typed
 * @returns the cron and any rounding note, or `null` when it is not an interval
 */
export function parseInterval(raw: string): ParsedInterval | null {
  const match = INTERVAL_RE.exec(raw.trim());
  if (match === null) {
    return null;
  }
  const value = Number.parseInt(match[1] ?? "", 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return null;
  }
  const unit = (match[2] ?? "").toLowerCase();
  let parsed: ParsedInterval;
  if (unit.startsWith("s")) {
    parsed =
      value < 60
        ? { cron: "*/1 * * * *", note: "rounded up to the 1-minute minimum" }
        : minuteCron(Math.round(value / 60));
  } else if (unit.startsWith("m")) {
    parsed = minuteCron(value);
  } else if (unit.startsWith("h")) {
    if (value >= 24) {
      parsed = { cron: "0 0 * * *", note: `${value}h is capped at once a day` };
    } else if (24 % value === 0) {
      parsed = { cron: `0 */${value} * * *`, note: null };
    } else {
      const closest = nearestDivisor(value, [1, 2, 3, 4, 6, 8, 12, 24]);
      parsed = { cron: `0 */${closest} * * *`, note: `${value}h rounds to every ${closest}h` };
    }
  } else if (value === 1) {
    parsed = { cron: "0 0 * * *", note: null };
  } else {
    parsed = { cron: `0 0 */${value} * *`, note: null };
  }
  return isValidCronExpression(parsed.cron) ? parsed : null;
}

/* Instant parsing (`--at`) ------------------------------------------------ */

const RFC3339_WITH_ZONE_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/i;
const RELATIVE_AT_RE = /^in\s+(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)$/i;

/** Number of days in one month, leap years included. */
function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Parse one explicit RFC 3339 instant, or `null` when it is not one. */
function parseRfc3339Instant(raw: string): Date | null {
  const trimmed = raw.trim();
  const match = RFC3339_WITH_ZONE_RE.exec(trimmed);
  if (match === null) {
    return null;
  }
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  const hour = Number.parseInt(match[4] ?? "", 10);
  const minute = Number.parseInt(match[5] ?? "", 10);
  const second = Number.parseInt(match[6] ?? "", 10);
  const offsetHour = match[9] === undefined ? 0 : Number.parseInt(match[9], 10);
  const offsetMinute = match[10] === undefined ? 0 : Number.parseInt(match[10], 10);
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    return null;
  }
  const instant = new Date(trimmed);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

/**
 * A display cron for one instant. A one-off task is governed by `scheduled_for`,
 * so this expression is display-only; it is written in UTC to stay independent
 * of whichever zone the process runs in.
 */
export function cronForInstant(instant: Date): string {
  return `${instant.getUTCMinutes()} ${instant.getUTCHours()} ${instant.getUTCDate()} ${instant.getUTCMonth() + 1} *`;
}

/** One resolved relative instant, or why it cannot be resolved. */
type AtResolution =
  | { readonly ok: true; readonly instant: Date }
  | { readonly ok: false; readonly code: "invalid-at" | "at-needs-zone" | "clock-required" };

/** Resolve an `--at` value against the caller's clock. */
export function resolveAt(raw: string, now: Date | undefined): AtResolution {
  const absolute = parseRfc3339Instant(raw);
  if (absolute !== null) {
    return { ok: true, instant: absolute };
  }
  const relative = RELATIVE_AT_RE.exec(raw.trim());
  if (relative !== null) {
    if (now === undefined) {
      return { ok: false, code: "clock-required" };
    }
    const value = Number.parseInt(relative[1] ?? "", 10);
    if (!Number.isSafeInteger(value) || value <= 0) {
      return { ok: false, code: "invalid-at" };
    }
    const minutes = (relative[2] ?? "").toLowerCase().startsWith("h") ? value * 60 : value;
    return { ok: true, instant: new Date(now.getTime() + minutes * 60_000) };
  }
  // A bare clock time is refused, not interpreted in the process zone: the same
  // no-silent-fallback rule the time-zone validator follows.
  const clockLike = /^\d{1,2}:\d{2}(\s*(am|pm))?$/i.test(raw.trim());
  return { ok: false, code: clockLike ? "at-needs-zone" : "invalid-at" };
}
