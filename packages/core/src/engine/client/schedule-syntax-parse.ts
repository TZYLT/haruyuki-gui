/**
 * The `/schedule add` scanner: one line in, one draft or one structured refusal.
 *
 * The flag table, required groups and value validators all come from
 * `schedule-syntax-grammar.ts`; this module only walks the line. Scanning honours
 * quotes, keeps a literal `--` in free text, and stops a text value at the next
 * flag-shaped token, so a misspelled flag is refused instead of swallowed.
 *
 * The parser is pure: it takes the caller's clock for `--at "in 45m"` and has no
 * other input, so an invalid line has no effect beyond the returned error.
 */

import { SCHEDULE_ADD_TASK_TYPES, SCHEDULE_PERMISSION_TIERS } from "./schedule-codec.js";
import type {
  ScheduleAddTaskType,
  SchedulePermissionTier,
  ScheduleTarget,
} from "./schedule-codec.js";
import {
  FLAG_SPECS,
  SCHEDULE_ADD_FLAG_NAMES,
  SCHEDULE_ADD_VISIBILITY_FLAGS,
  cronForInstant,
  isValidCronExpression,
  isValidScheduleTimeZone,
  parseInterval,
  resolveAt,
} from "./schedule-syntax-grammar.js";
import type {
  ScheduleAddDraft,
  ScheduleAddParseOptions,
  ScheduleAddParseResult,
  ScheduleAddSchedule,
  ScheduleSyntaxErrorCode,
} from "./schedule-syntax-grammar.js";

/* Tokenizing --------------------------------------------------------------- */

/** One whitespace-separated token; `quoted` means at least one part was quoted. */
interface Token {
  readonly text: string;
  readonly quoted: boolean;
}

/** A flag-shaped token: `--` plus a name. The bare `--` is deliberately not one. */
const FLAG_SHAPED = /^--[A-Za-z][A-Za-z0-9-]*$/;

/**
 * Split one add line into tokens, honouring single and double quotes.
 *
 * Quotes are grouping only: their characters are removed and their contents
 * kept verbatim, so `--prompt "use -- here"` is one text token containing the
 * literal `--`. A token is marked quoted if any of its characters came from a
 * quoted run, which is what keeps a quoted `--force` from ending a text value.
 */
function tokenize(input: string): Token[] | { readonly error: "unterminated-quote" } {
  const tokens: Token[] = [];
  let text = "";
  let quotedRun = false;
  let inQuote: '"' | "'" | null = null;
  const flush = (): void => {
    if (text !== "" || quotedRun) {
      tokens.push({ text, quoted: quotedRun });
      text = "";
      quotedRun = false;
    }
  };
  for (const character of input) {
    if (inQuote !== null) {
      if (character === inQuote) {
        inQuote = null;
      } else {
        text += character;
      }
      quotedRun = true;
      continue;
    }
    if (character === '"' || character === "'") {
      inQuote = character;
      quotedRun = true;
      continue;
    }
    if (/\s/.test(character)) {
      flush();
      continue;
    }
    text += character;
  }
  if (inQuote !== null) {
    return { error: "unterminated-quote" };
  }
  flush();
  return tokens;
}

/* Parsing ------------------------------------------------------------------ */

/** Levenshtein distance, for a nearby-spelling suggestion on an unknown flag. */
function editDistance(left: string, right: string): number {
  const rows = left.length + 1;
  const columns = right.length + 1;
  const grid: number[][] = Array.from({ length: rows }, (_, row) =>
    Array.from({ length: columns }, (_, column) => (row === 0 ? column : column === 0 ? row : 0)),
  );
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const substitution =
        (grid[row - 1]?.[column - 1] ?? 0) + (left[row - 1] === right[column - 1] ? 0 : 1);
      const insertion = (grid[row - 1]?.[column] ?? 0) + 1;
      const deletion = (grid[row]?.[column - 1] ?? 0) + 1;
      const current = grid[row];
      if (current !== undefined) {
        current[column] = Math.min(substitution, insertion, deletion);
      }
    }
  }
  return grid[left.length]?.[right.length] ?? 0;
}

/** The closest known flag within two edits, or `null`. */
function suggestedFlag(flag: string): string | null {
  let best: string | null = null;
  let bestDistance = 3;
  for (const known of SCHEDULE_ADD_FLAG_NAMES) {
    const distance = editDistance(flag, known);
    if (distance < bestDistance) {
      best = known;
      bestDistance = distance;
    }
  }
  return best;
}

/** One structured error. */
function refused(
  code: ScheduleSyntaxErrorCode,
  message: string,
  flag: string | null = null,
  missing: readonly string[] = [],
): ScheduleAddParseResult {
  return { kind: "error", error: { code, message, flag, missing } };
}

/** Whether a token can be a flag: flag-shaped and unquoted. */
function isFlagToken(token: Token): boolean {
  return !token.quoted && FLAG_SHAPED.test(token.text);
}

/** What one parsed line collected before it is validated. */
interface Collected {
  scheduleFlag: string | null;
  scheduleValue: string | null;
  payloadFlag: string | null;
  payloadValue: string | null;
  typeValue: string | null;
  targetValue: string | null;
  conversationValue: string | null;
  visibility: "visible" | "hidden" | null;
  permissionValue: string | null;
  catchUp: boolean | null;
  timeoutValue: string | null;
  waitValue: string | null;
  timezoneValue: string | null;
  nameValue: string | null;
  descriptionValue: string | null;
  notes: string[];
}

/** Read a text run: every token until the next flag-shaped one. */
function readTextRun(
  tokens: readonly Token[],
  start: number,
): { value: string; next: number } | null {
  const first = tokens[start];
  if (first === undefined || isFlagToken(first)) {
    return null;
  }
  const words: string[] = [first.text];
  let index = start + 1;
  for (;;) {
    const token = tokens[index];
    if (token === undefined || isFlagToken(token)) {
      break;
    }
    words.push(token.text);
    index += 1;
  }
  return { value: words.join(" "), next: index };
}

/** Read exactly one value token. */
function readSingle(
  tokens: readonly Token[],
  start: number,
): { value: string; next: number } | null {
  const token = tokens[start];
  if (token === undefined || isFlagToken(token) || token.text === "--") {
    return null;
  }
  return { value: token.text, next: start + 1 };
}

/** Validate one enum flag value. */
function readEnum<T extends string>(value: string, allowed: readonly T[]): T | null {
  return allowed.includes(value as T) ? (value as T) : null;
}

/** Read an optional non-negative whole number of minutes (`0` is meaningful). */
function readMinutes(value: string): number | null {
  if (!/^\d+$/.test(value)) {
    return null;
  }
  const minutes = Number.parseInt(value, 10);
  return Number.isSafeInteger(minutes) ? minutes : null;
}

/** Resolve a target flag pair into the page's target shape. */
function resolveTarget(
  target: string | null,
  conversation: string | null,
  visibility: "visible" | "hidden" | null,
): ScheduleTarget | null {
  const raw = target ?? conversation;
  if (raw === null || raw.trim() === "") {
    return null;
  }
  if (target === "new") {
    return { kind: "new", hidden: visibility === "hidden" };
  }
  if (target === "default") {
    return { kind: "existing", conversationId: "default" };
  }
  if (target !== null && target.startsWith("existing:")) {
    const id = target.slice("existing:".length).trim();
    return id === "" ? null : { kind: "existing", conversationId: id };
  }
  return { kind: "existing", conversationId: raw };
}

/** Derive the default name the engine's command line would have used. */
function defaultName(type: ScheduleAddTaskType, text: string): string {
  return `${type === "command" ? "Command" : "Prompt"}: ${text.slice(0, 32)}`;
}

/** Derive the default description the engine's command line would have used. */
function defaultDescription(text: string): string {
  return text.slice(0, 80);
}

/**
 * Parse and validate one `/schedule add` line.
 *
 * The input is the text after `add`. The result is either a complete
 * {@link ScheduleAddDraft} or one structured error; nothing is sent, written or
 * defaulted silently. A missing required group is reported with every missing
 * answer in `missing`.
 *
 * @param input the add line, flags only
 * @param options the clock `--at "in 45m"` is measured from
 * @returns the draft or the refusal
 */
export function parseScheduleAdd(
  input: string,
  options?: ScheduleAddParseOptions,
): ScheduleAddParseResult {
  const tokenized = tokenize(input);
  if ("error" in tokenized) {
    return refused("unterminated-quote", "a quoted value is missing its closing quote");
  }

  const collected: Collected = {
    scheduleFlag: null,
    scheduleValue: null,
    payloadFlag: null,
    payloadValue: null,
    typeValue: null,
    targetValue: null,
    conversationValue: null,
    visibility: null,
    permissionValue: null,
    catchUp: null,
    timeoutValue: null,
    waitValue: null,
    timezoneValue: null,
    nameValue: null,
    descriptionValue: null,
    notes: [],
  };
  const seenFlags = new Map<string, string>();

  let index = 0;
  while (index < tokenized.length) {
    const token = tokenized[index];
    if (token === undefined) {
      break;
    }
    if (!isFlagToken(token)) {
      return refused(
        "unexpected-input",
        `unexpected text "${token.text}"; an add line is flags only`,
      );
    }
    const flag = token.text;
    const spec = FLAG_SPECS.get(flag);
    if (spec === undefined) {
      const suggestion = suggestedFlag(flag);
      return refused(
        "unknown-flag",
        suggestion === null
          ? `unknown option ${flag}`
          : `unknown option ${flag}; did you mean ${suggestion}?`,
        flag,
      );
    }
    const previous = seenFlags.get(spec.slot);
    if (previous !== undefined) {
      return refused(
        previous === flag ? "duplicate-flag" : "conflicting-flags",
        previous === flag
          ? `${flag} was given twice`
          : `${previous} and ${flag} cannot be combined`,
        flag,
      );
    }
    seenFlags.set(spec.slot, flag);

    if (spec.value === "boolean") {
      const value =
        flag === "--visible"
          ? "visible"
          : flag === "--hidden"
            ? "hidden"
            : flag === "--catch-up"
              ? "true"
              : "false";
      if (spec.slot === "visibility") {
        collected.visibility = value === "hidden" ? "hidden" : "visible";
      } else if (spec.slot === "catch-up") {
        collected.catchUp = value === "true";
      }
      index += 1;
      continue;
    }

    const read =
      spec.value === "text" ? readTextRun(tokenized, index + 1) : readSingle(tokenized, index + 1);
    if (read === null) {
      return refused("missing-value", `${flag} needs a value`, flag);
    }
    index = read.next;

    switch (flag) {
      case "--cron":
      case "--every":
      case "--at":
        collected.scheduleFlag = flag;
        collected.scheduleValue = read.value;
        break;
      case "--prompt":
      case "--command":
        collected.payloadFlag = flag;
        collected.payloadValue = read.value;
        break;
      case "--type":
        collected.typeValue = read.value;
        break;
      case "--target":
        collected.targetValue = read.value;
        break;
      case "--conversation":
        collected.conversationValue = read.value;
        break;
      case "--permission":
        collected.permissionValue = read.value;
        break;
      case "--timeout":
        collected.timeoutValue = read.value;
        break;
      case "--wait":
        collected.waitValue = read.value;
        break;
      case "--tz":
      case "--timezone":
        collected.timezoneValue = read.value;
        break;
      case "--name":
        collected.nameValue = read.value;
        break;
      case "--description":
        collected.descriptionValue = read.value;
        break;
      default:
        return refused("unknown-flag", `unknown option ${flag}`, flag);
    }
  }

  // Payload: the flag implies the kind, and an explicit --type must agree.
  let type: ScheduleAddTaskType = "prompt";
  if (collected.payloadFlag === "--command") {
    type = "command";
  } else if (collected.payloadFlag === null) {
    type = "prompt";
  }
  if (collected.typeValue !== null) {
    const declared = readEnum(collected.typeValue, SCHEDULE_ADD_TASK_TYPES);
    if (declared === null) {
      return refused("invalid-enum", "--type accepts only prompt or command", "--type");
    }
    if (collected.payloadFlag !== null && declared !== type) {
      return refused(
        "conflicting-flags",
        `--type ${declared} disagrees with ${collected.payloadFlag ?? ""}`,
        "--type",
      );
    }
    type = declared;
  }
  const text = collected.payloadValue;
  if (text !== null && text.trim() === "") {
    return refused(
      "invalid-value",
      `${collected.payloadFlag ?? "--prompt"} needs a non-empty body`,
      collected.payloadFlag,
    );
  }

  // Schedule: exactly one of --cron/--every/--at, each validated on its own.
  let schedule: ScheduleAddSchedule | null = null;
  if (collected.scheduleFlag !== null && collected.scheduleValue !== null) {
    const raw = collected.scheduleValue.trim();
    if (collected.scheduleFlag === "--cron") {
      if (!isValidCronExpression(raw)) {
        return refused("invalid-cron", "--cron needs five classic numeric fields", "--cron");
      }
      schedule = { kind: "cron", cron: raw };
    } else if (collected.scheduleFlag === "--every") {
      const interval = parseInterval(raw);
      if (interval === null) {
        return refused(
          "invalid-interval",
          `unrecognized interval "${raw}"; try 5m, 2h, 1d`,
          "--every",
        );
      }
      if (interval.note !== null) {
        collected.notes.push(interval.note);
      }
      schedule = { kind: "every", every: raw, cron: interval.cron };
    } else {
      const resolution = resolveAt(raw, options?.now);
      if (!resolution.ok) {
        if (resolution.code === "clock-required") {
          return refused(
            "clock-required",
            "--at needs a caller clock for a relative value",
            "--at",
          );
        }
        if (resolution.code === "at-needs-zone") {
          return refused(
            "at-needs-zone",
            '--at needs an explicit zone: use an RFC 3339 instant such as "2026-12-06T09:00:00+08:00"',
            "--at",
          );
        }
        return refused(
          "invalid-at",
          `unrecognized time "${raw}"; try "in 45m" or an RFC 3339 instant`,
          "--at",
        );
      }
      const now = options?.now;
      if (now !== undefined && resolution.instant.getTime() <= now.getTime()) {
        return refused("invalid-at", "--at names an instant that is not in the future", "--at");
      }
      schedule = {
        kind: "at",
        at: raw,
        cron: cronForInstant(resolution.instant),
        scheduledFor: resolution.instant.toISOString(),
      };
    }
  }

  // Target: --target and --conversation share one answer.
  const target = resolveTarget(
    collected.targetValue,
    collected.conversationValue,
    collected.visibility,
  );
  if (target === null && (collected.targetValue !== null || collected.conversationValue !== null)) {
    return refused("invalid-value", "--target names no usable conversation", "--target");
  }
  if (target !== null && target.kind === "existing" && collected.visibility !== null) {
    return refused(
      "conflicting-flags",
      "--visible and --hidden apply only to a new conversation",
      collected.visibility === "hidden" ? "--hidden" : "--visible",
    );
  }

  const permission = collected.permissionValue;
  const parsedPermission =
    permission === null ? null : readEnum(permission, SCHEDULE_PERMISSION_TIERS);
  if (permission !== null && parsedPermission === null) {
    return refused(
      "invalid-enum",
      "--permission accepts only standard, acceptEdits or unrestricted",
      "--permission",
    );
  }

  const timeoutMinutes =
    collected.timeoutValue === null ? null : readMinutes(collected.timeoutValue);
  if (timeoutMinutes === null && collected.timeoutValue !== null) {
    return refused(
      "invalid-value",
      "--timeout needs 0 or a positive whole number of minutes",
      "--timeout",
    );
  }
  const waitMinutes = collected.waitValue === null ? null : readMinutes(collected.waitValue);
  if (waitMinutes === null && collected.waitValue !== null) {
    return refused(
      "invalid-value",
      "--wait needs 0 or a positive whole number of minutes",
      "--wait",
    );
  }

  let timezone: string | null = null;
  if (collected.timezoneValue !== null) {
    if (!isValidScheduleTimeZone(collected.timezoneValue)) {
      return refused(
        "invalid-timezone",
        `"${collected.timezoneValue}" is not an IANA time zone this runtime knows`,
        null,
      );
    }
    timezone = collected.timezoneValue;
  }

  if (collected.nameValue !== null && collected.nameValue.trim() === "") {
    return refused("invalid-value", "--name needs a non-empty name", "--name");
  }
  if (collected.descriptionValue !== null && collected.descriptionValue.trim() === "") {
    return refused("invalid-value", "--description needs a non-empty description", "--description");
  }

  // Required groups are reported together so a wizard can ask once.
  const missing: string[] = [];
  if (schedule === null) {
    missing.push("--cron|--every|--at");
  }
  if (text === null) {
    missing.push("--prompt|--command");
  }
  if (target === null) {
    missing.push("--target");
  } else if (target.kind === "new" && collected.visibility === null) {
    missing.push(SCHEDULE_ADD_VISIBILITY_FLAGS);
  }
  if (parsedPermission === null) {
    missing.push("--permission");
  }
  if (collected.catchUp === null) {
    missing.push("--catch-up|--no-catch-up");
  }
  if (missing.length > 0) {
    return refused("missing-flags", `missing required flags: ${missing.join(", ")}`, null, missing);
  }

  const recurring = schedule?.kind !== "at";
  const body = text ?? "";
  return {
    kind: "parsed",
    draft: {
      schedule: schedule as ScheduleAddSchedule,
      recurring,
      type,
      text: body,
      target: target as ScheduleTarget,
      permission: parsedPermission as SchedulePermissionTier,
      catchUp: collected.catchUp as boolean,
      timeoutMinutes,
      waitMinutes,
      timezone,
      name: collected.nameValue ?? defaultName(type, body),
      description: collected.descriptionValue ?? defaultDescription(body),
      notes: collected.notes,
    },
  };
}
