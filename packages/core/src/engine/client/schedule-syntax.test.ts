/**
 * The `/schedule add` grammar: one source of truth for flags, mutual exclusion,
 * required groups and value validation.
 *
 * The cases pin these rules, one group each:
 *
 * - **Complete lines parse.** Schedule form, task kind, target, permission,
 *   catch-up, timeout/wait, timezone, name and description all land in the draft.
 * - **Required groups are reported together.** A wizard can ask for every
 *   missing answer at once instead of walking a first-error chain.
 * - **Enums and zones are closed.** A type, permission or IANA zone outside the
 *   documented set is refused; a zone is never replaced with a fallback.
 * - **Mutual exclusion is explicit.** `--cron`/`--every`/`--at`, prompt/command,
 *   the two catch-up spellings and target spellings cannot be combined, and a
 *   repeated flag is a duplicate rather than last-one-wins.
 * - **Free text keeps a literal `--`.** `--prompt use -- here` and quoted
 *   flag-shaped words are text; a misspelled flag is still refused.
 *
 * Every fixture is a line of text; parsing is pure, so no fixture needs a server,
 * a store or a clock beyond the fixed instant passed to `--at` cases.
 */

import { describe, expect, it } from "vitest";

import {
  SCHEDULE_ADD_FLAG_NAMES,
  SCHEDULE_ADD_REQUIRED_FLAGS,
  isValidCronExpression,
  isValidScheduleTimeZone,
  parseScheduleAdd,
} from "./schedule-syntax.js";
import type {
  ScheduleAddDraft,
  ScheduleAddParseResult,
  ScheduleSyntaxError,
} from "./schedule-syntax.js";

/* ------------------------------------------------------------------------- */
/* Helpers                                                                   */
/* ------------------------------------------------------------------------- */

/** Parse one line with an optional fixed clock. */
function parse(input: string, now?: Date): ScheduleAddParseResult {
  return parseScheduleAdd(input, now === undefined ? undefined : { now });
}

/** A parsed draft, or a thrown description of the refusal. */
function draftOf(input: string, now?: Date): ScheduleAddDraft {
  const result = parse(input, now);
  if (result.kind !== "parsed") {
    throw new Error(`expected a parsed draft, got ${result.error.code}: ${result.error.message}`);
  }
  return result.draft;
}

/** The structured refusal for one line. */
function errorOf(input: string, now?: Date): ScheduleSyntaxError {
  const result = parse(input, now);
  if (result.kind !== "error") {
    throw new Error("expected a refusal, got a parsed draft");
  }
  return result.error;
}

/** The required tail every successful case needs, so each case states only what it tests. */
const COMPLETE = "--target default --permission standard --catch-up";

/** A fixed clock the `--at` cases are measured from. */
const NOW = new Date("2026-12-05T00:00:00.000Z");

/* ------------------------------------------------------------------------- */
/* Complete lines                                                            */
/* ------------------------------------------------------------------------- */

describe("a complete add line", () => {
  it("parses every flag into the draft", () => {
    const draft = draftOf(
      [
        '--cron "*/5 * * * *"',
        '--prompt "summarize the day"',
        "--target default",
        "--permission standard",
        "--catch-up",
        "--tz Asia/Shanghai",
        "--timeout 0",
        "--wait 5",
        "--name nightly",
        '--description "nightly run"',
      ].join(" "),
    );

    expect(draft).toEqual({
      schedule: { kind: "cron", cron: "*/5 * * * *" },
      recurring: true,
      type: "prompt",
      text: "summarize the day",
      target: { kind: "existing", conversationId: "default" },
      permission: "standard",
      catchUp: true,
      timeoutMinutes: 0,
      waitMinutes: 5,
      timezone: "Asia/Shanghai",
      name: "nightly",
      description: "nightly run",
      notes: [],
    });
  });

  it("derives the name and description from the body when neither is given", () => {
    const draft = draftOf(`--cron "0 9 * * *" --prompt "Summarize the day" ${COMPLETE}`);

    expect(draft.name).toBe("Prompt: Summarize the day");
    expect(draft.description).toBe("Summarize the day");
    expect(draft.timeoutMinutes).toBeNull();
    expect(draft.waitMinutes).toBeNull();
    expect(draft.timezone).toBeNull();
  });

  it("reads --command as the command kind", () => {
    const draft = draftOf(`--cron "0 9 * * *" --command compact ${COMPLETE}`);

    expect(draft.type).toBe("command");
    expect(draft.text).toBe("compact");
    expect(draft.name).toBe("Command: compact");
  });

  it("keeps --type consistent with the payload flag", () => {
    expect(draftOf(`--cron "0 9 * * *" --type command --command compact ${COMPLETE}`).type).toBe(
      "command",
    );
    expect(draftOf(`--cron "0 9 * * *" --type prompt --prompt hi ${COMPLETE}`).type).toBe("prompt");
  });
});

/* ------------------------------------------------------------------------- */
/* Schedule forms                                                            */
/* ------------------------------------------------------------------------- */

describe("the schedule form", () => {
  it("converts --every intervals with the engine's rounding rules", () => {
    expect(draftOf(`--every 5m --prompt x ${COMPLETE}`).schedule).toEqual({
      kind: "every",
      every: "5m",
      cron: "*/5 * * * *",
    });
    expect(draftOf(`--every 2h --prompt x ${COMPLETE}`).schedule).toMatchObject({
      cron: "0 */2 * * *",
    });
    expect(draftOf(`--every 1d --prompt x ${COMPLETE}`).schedule).toMatchObject({
      cron: "0 0 * * *",
    });

    const rounded = draftOf(`--every 7m --prompt x ${COMPLETE}`);
    expect(rounded.schedule).toMatchObject({ cron: "*/6 * * * *" });
    expect(rounded.notes[0]).toContain("7m rounds");
  });

  it("resolves an explicit RFC 3339 instant as a one-off", () => {
    const draft = draftOf(`--at "2026-12-06T09:00:00+08:00" --prompt x ${COMPLETE}`, NOW);

    expect(draft.recurring).toBe(false);
    expect(draft.schedule).toEqual({
      kind: "at",
      at: "2026-12-06T09:00:00+08:00",
      cron: "0 1 6 12 *",
      scheduledFor: "2026-12-06T01:00:00.000Z",
    });
  });

  it("resolves a relative --at against the caller's clock", () => {
    const draft = draftOf(`--at "in 45m" --prompt x ${COMPLETE}`, NOW);

    expect(draft.schedule).toMatchObject({ scheduledFor: "2026-12-05T00:45:00.000Z" });
  });

  it("refuses a bare clock time instead of assuming a zone", () => {
    const error = errorOf(`--at "3:00pm" --prompt x ${COMPLETE}`, NOW);
    expect(error.code).toBe("at-needs-zone");
    expect(error.flag).toBe("--at");
  });

  it("asks for a clock when a relative --at has none", () => {
    expect(errorOf(`--at "in 45m" --prompt x ${COMPLETE}`).code).toBe("clock-required");
  });

  it("refuses an --at instant that is not in the future", () => {
    expect(errorOf(`--at "2026-12-04T09:00:00+08:00" --prompt x ${COMPLETE}`, NOW).code).toBe(
      "invalid-at",
    );
  });

  it("validates a --cron expression on its own", () => {
    expect(errorOf(`--cron "60 * * * *" --prompt x ${COMPLETE}`).code).toBe("invalid-cron");
    expect(errorOf(`--cron "not cron" --prompt x ${COMPLETE}`).code).toBe("invalid-cron");
    expect(errorOf(`--cron "*/5 * * *" --prompt x ${COMPLETE}`).code).toBe("invalid-cron");
  });

  it("refuses an unrecognized --every interval", () => {
    expect(errorOf(`--every 5x --prompt x ${COMPLETE}`).code).toBe("invalid-interval");
  });
});

/* ------------------------------------------------------------------------- */
/* Required groups                                                           */
/* ------------------------------------------------------------------------- */

describe("required flags", () => {
  it("reports every missing group at once", () => {
    const error = errorOf("");

    expect(error.code).toBe("missing-flags");
    expect(error.missing).toEqual([
      "--cron|--every|--at",
      "--prompt|--command",
      "--target",
      "--permission",
      "--catch-up|--no-catch-up",
    ]);
    expect(SCHEDULE_ADD_REQUIRED_FLAGS).toEqual(error.missing);
  });

  it("requires visibility only for a new conversation", () => {
    const error = errorOf(
      `--cron "0 9 * * *" --prompt x --target new --permission standard --catch-up`,
    );
    expect(error.missing).toEqual(["--visible|--hidden"]);

    const hidden = draftOf(
      `--cron "0 9 * * *" --prompt x --target new --hidden --permission standard --catch-up`,
    );
    expect(hidden.target).toEqual({ kind: "new", hidden: true });
  });

  it("refuses visibility on an existing conversation", () => {
    const error = errorOf(
      `--cron "0 9 * * *" --prompt x --target default --visible --permission standard --catch-up`,
    );
    expect(error.code).toBe("conflicting-flags");
  });
});

/* ------------------------------------------------------------------------- */
/* Unknown flags, misspellings and duplicates                                */
/* ------------------------------------------------------------------------- */

describe("flag spelling", () => {
  it("refuses an unknown flag", () => {
    const error = errorOf(`--all --cron "0 9 * * *" --prompt x ${COMPLETE}`);
    expect(error.code).toBe("unknown-flag");
    expect(error.flag).toBe("--all");
  });

  it("refuses a misspelled flag and names the intended one", () => {
    const error = errorOf(`--cronn "0 9 * * *" --prompt x ${COMPLETE}`);
    expect(error.code).toBe("unknown-flag");
    expect(error.flag).toBe("--cronn");
    expect(error.message).toContain("--cron");
  });

  it("does not let a text value swallow a misspelled flag", () => {
    const error = errorOf(`--cron "0 9 * * *" --prompt fix --cronn "*/5 * * * *" ${COMPLETE}`);
    expect(error.code).toBe("unknown-flag");
    expect(error.flag).toBe("--cronn");
  });

  it("refuses a repeated flag instead of letting the last one win", () => {
    expect(errorOf(`--cron "0 9 * * *" --name a --name b --prompt x ${COMPLETE}`).code).toBe(
      "duplicate-flag",
    );
    expect(
      errorOf(`--cron "0 9 * * *" --prompt x --permission standard --permission standard`).code,
    ).toBe("duplicate-flag");
  });

  it("refuses mutually exclusive schedule flags", () => {
    const error = errorOf(`--cron "0 9 * * *" --every 5m --prompt x ${COMPLETE}`);
    expect(error.code).toBe("conflicting-flags");
    expect(error.flag).toBe("--every");
  });

  it("refuses mutually exclusive payload flags", () => {
    expect(errorOf(`--cron "0 9 * * *" --prompt a --command b ${COMPLETE}`).code).toBe(
      "conflicting-flags",
    );
  });

  it("refuses both catch-up spellings", () => {
    expect(
      errorOf(
        `--cron "0 9 * * *" --prompt x --target default --permission standard --catch-up --no-catch-up`,
      ).code,
    ).toBe("conflicting-flags");
  });

  it("refuses a --type that disagrees with the payload flag", () => {
    expect(errorOf(`--cron "0 9 * * *" --type prompt --command compact ${COMPLETE}`).code).toBe(
      "conflicting-flags",
    );
  });

  it("refuses a flag with no value", () => {
    const error = errorOf(`--cron --prompt x ${COMPLETE}`);
    expect(error.code).toBe("missing-value");
    expect(error.flag).toBe("--cron");
  });

  it("refuses an unterminated quote", () => {
    expect(errorOf(`--cron "0 9 * * *" --prompt "oops ${COMPLETE}`).code).toBe(
      "unterminated-quote",
    );
  });

  it("refuses bare text outside a flag", () => {
    expect(errorOf(`hello --cron "0 9 * * *" --prompt x ${COMPLETE}`).code).toBe(
      "unexpected-input",
    );
  });
});

/* ------------------------------------------------------------------------- */
/* Invalid values                                                            */
/* ------------------------------------------------------------------------- */

describe("value validation", () => {
  it("refuses an unknown task type", () => {
    const error = errorOf(`--cron "0 9 * * *" --type dream --prompt x ${COMPLETE}`);
    expect(error.code).toBe("invalid-enum");
    expect(error.flag).toBe("--type");
  });

  it("refuses a permission tier outside the three", () => {
    const error = errorOf(
      `--cron "0 9 * * *" --prompt x --target default --permission read-only --catch-up`,
    );
    expect(error.code).toBe("invalid-enum");
    expect(error.flag).toBe("--permission");
  });

  it("refuses an unknown IANA zone instead of falling back", () => {
    const error = errorOf(`--cron "0 9 * * *" --prompt x --tz Mars/Olympus ${COMPLETE}`);
    expect(error.code).toBe("invalid-timezone");
  });

  it("accepts a zone the runtime knows", () => {
    expect(draftOf(`--cron "0 9 * * *" --prompt x --tz UTC ${COMPLETE}`).timezone).toBe("UTC");
  });

  it("refuses a negative or fractional timeout", () => {
    expect(errorOf(`--cron "0 9 * * *" --prompt x --timeout -1 ${COMPLETE}`).code).toBe(
      "invalid-value",
    );
    expect(errorOf(`--cron "0 9 * * *" --prompt x --timeout 1.5 ${COMPLETE}`).code).toBe(
      "invalid-value",
    );
  });

  it("refuses an empty name or description", () => {
    expect(errorOf(`--cron "0 9 * * *" --prompt x --name "" ${COMPLETE}`).code).toBe(
      "invalid-value",
    );
    expect(errorOf(`--cron "0 9 * * *" --prompt x --description "" ${COMPLETE}`).code).toBe(
      "invalid-value",
    );
  });

  it("refuses a target that names no conversation", () => {
    expect(
      errorOf(`--cron "0 9 * * *" --prompt x --target existing: --permission standard --catch-up`)
        .code,
    ).toBe("invalid-value");
  });
});

/* ------------------------------------------------------------------------- */
/* Targets                                                                   */
/* ------------------------------------------------------------------------- */

describe("target spellings", () => {
  it("accepts default, an existing id and a bare id", () => {
    expect(
      draftOf(`--cron "0 9 * * *" --prompt x --target default --permission standard --catch-up`)
        .target,
    ).toEqual({
      kind: "existing",
      conversationId: "default",
    });
    expect(
      draftOf(
        `--cron "0 9 * * *" --prompt x --target existing:conv-9 --permission standard --catch-up`,
      ).target,
    ).toEqual({ kind: "existing", conversationId: "conv-9" });
    expect(
      draftOf(`--cron "0 9 * * *" --prompt x --target conv-9 --permission standard --catch-up`)
        .target,
    ).toEqual({ kind: "existing", conversationId: "conv-9" });
  });

  it("accepts --conversation as the same answer", () => {
    expect(
      draftOf(
        `--cron "0 9 * * *" --prompt x --conversation conv-9 --permission standard --catch-up`,
      ).target,
    ).toEqual({ kind: "existing", conversationId: "conv-9" });
  });
});

/* ------------------------------------------------------------------------- */
/* Free text                                                                 */
/* ------------------------------------------------------------------------- */

describe("free text keeps a literal --", () => {
  it("keeps an unquoted -- inside a text run", () => {
    const draft = draftOf(`--cron "0 9 * * *" --prompt use -- here ${COMPLETE}`);
    expect(draft.text).toBe("use -- here");
  });

  it("keeps a quoted flag-shaped word verbatim", () => {
    const draft = draftOf(`--cron "0 9 * * *" --prompt "diff --stat output" ${COMPLETE}`);
    expect(draft.text).toBe("diff --stat output");
  });

  it("keeps -- in a description", () => {
    const draft = draftOf(
      `--cron "0 9 * * *" --prompt x --description "left -- right" ${COMPLETE}`,
    );
    expect(draft.description).toBe("left -- right");
  });

  it("still refuses a flag-shaped misspelling after free text", () => {
    expect(errorOf(`--cron "0 9 * * *" --prompt explain --cronn ${COMPLETE}`).code).toBe(
      "unknown-flag",
    );
  });
});

/* ------------------------------------------------------------------------- */
/* Exported vocabulary                                                       */
/* ------------------------------------------------------------------------- */

describe("the exported flag vocabulary", () => {
  it("lists every grammar flag once", () => {
    expect(new Set(SCHEDULE_ADD_FLAG_NAMES).size).toBe(SCHEDULE_ADD_FLAG_NAMES.length);
    expect(SCHEDULE_ADD_FLAG_NAMES).toContain("--cron");
    expect(SCHEDULE_ADD_FLAG_NAMES).toContain("--no-catch-up");
    expect(SCHEDULE_ADD_FLAG_NAMES).toContain("--timezone");
  });

  it("validates zones with the runtime's own database", () => {
    expect(isValidScheduleTimeZone("UTC")).toBe(true);
    expect(isValidScheduleTimeZone("Asia/Shanghai")).toBe(true);
    expect(isValidScheduleTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidScheduleTimeZone("")).toBe(false);
  });

  it("validates the product cron dialect", () => {
    expect(isValidCronExpression("*/5 * * * *")).toBe(true);
    expect(isValidCronExpression("0 9 6 12 *")).toBe(true);
    expect(isValidCronExpression("60 * * * *")).toBe(false);
    expect(isValidCronExpression("MON * * * *")).toBe(false);
    expect(isValidCronExpression("*/5 * * *")).toBe(false);
    expect(isValidCronExpression("5/5 * * * *")).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* Purity                                                                    */
/* ------------------------------------------------------------------------- */

describe("refusals are pure", () => {
  it("returns the same structured error on every call and no draft", () => {
    const first = errorOf("--cronn bad");
    const second = errorOf("--cronn bad");
    expect(first).toEqual(second);
    expect(parse("--cronn bad").kind).toBe("error");
  });

  it("does not read a clock for a line without --at", () => {
    const draft = draftOf(`--cron "0 9 * * *" --prompt x ${COMPLETE}`);
    expect(draft.recurring).toBe(true);
    expect(draft.schedule).toEqual({ kind: "cron", cron: "0 9 * * *" });
  });
});
