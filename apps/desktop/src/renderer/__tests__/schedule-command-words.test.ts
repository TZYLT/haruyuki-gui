/**
 * The `/schedule` line reader and the task resolution every id-or-name word
 * shares.
 *
 * The resolution cases are the engine's own rule restated against page rows: an
 * exact id, then the eight-character id the rows print, then an exact name, and
 * an ambiguous answer refused with the candidates rather than guessed.
 */

import { describe, expect, it } from "vitest";

import {
  SCHEDULE_COMMAND_PATHS,
  readScheduleCommandArguments,
  resolveScheduleTaskRef,
  scheduleShortId,
} from "../schedule-command-words.js";

/** Two rows with distinct ids and one shared name, as a listing returns them. */
const ROWS = [
  { id: "abcdef123456", name: "daily brief" },
  { id: "abcdef999999", name: "nightly" },
  { id: "fedcba000000", name: "nightly" },
] as const;

describe("readScheduleCommandArguments", () => {
  it("reads the hub and the listing's one widening flag", () => {
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.hub, "")).toEqual({
      ok: true,
      plan: { kind: "hub" },
    });
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.list, "")).toEqual({
      ok: true,
      plan: { kind: "list", allAgents: false },
    });
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.list, "--all")).toEqual({
      ok: true,
      plan: { kind: "list", allAgents: true },
    });
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.list, "--all --all")).toEqual({
      ok: false,
      reason: "usage: /schedule list [--all]",
    });
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.list, "--mine")).toEqual({
      ok: false,
      reason: "usage: /schedule list [--all]",
    });
  });

  it("reads the whole rest of the line as one task reference", () => {
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.show, "abcdef12")).toEqual({
      ok: true,
      plan: { kind: "show", ref: "abcdef12" },
    });
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.run, "daily brief")).toEqual({
      ok: true,
      plan: { kind: "run", ref: "daily brief" },
    });

    for (const path of [
      SCHEDULE_COMMAND_PATHS.show,
      SCHEDULE_COMMAND_PATHS.run,
      SCHEDULE_COMMAND_PATHS.pause,
      SCHEDULE_COMMAND_PATHS.resume,
      SCHEDULE_COMMAND_PATHS.delete,
      SCHEDULE_COMMAND_PATHS.logs,
    ]) {
      expect(readScheduleCommandArguments(path, "  "), path).toEqual({
        ok: false,
        reason: `usage: /schedule ${path.slice("schedule ".length)} <id|name>`,
      });
    }
  });

  it("forwards the create line with its quoting intact", () => {
    expect(
      readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.add, '--cron "0 9 * * *" --prompt hi'),
    ).toEqual({
      ok: true,
      plan: { kind: "add", line: '--cron "0 9 * * *" --prompt hi' },
    });

    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.add, "  ")).toEqual({
      ok: false,
      reason:
        "usage: /schedule add [--cron <expr> --prompt <text> ...] -- the create grammar needs its flags.",
    });
  });
});

describe("resolveScheduleTaskRef", () => {
  it("prefers the exact id, then the short id, then the name", () => {
    expect(resolveScheduleTaskRef(ROWS, "abcdef123456")).toEqual({
      ok: true,
      task: ROWS[0],
    });
    expect(resolveScheduleTaskRef(ROWS, "fedcba00")).toEqual({ ok: true, task: ROWS[2] });
    expect(resolveScheduleTaskRef(ROWS, "daily brief")).toEqual({ ok: true, task: ROWS[0] });
    expect(scheduleShortId("abcdef123456")).toBe("abcdef12");
    expect(scheduleShortId("short")).toBe("short");
  });

  it("refuses an ambiguous short id with the full ids", () => {
    expect(resolveScheduleTaskRef(ROWS, "abcdef99")).toEqual({ ok: true, task: ROWS[1] });

    const ambiguous = resolveScheduleTaskRef(
      [...ROWS, { id: "abcdef999000", name: "another" }],
      "abcdef99",
    );

    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) expect(ambiguous.reason).toContain("use the full id: abcdef999999");
  });

  it("refuses an ambiguous name with the candidates and never a missing task", () => {
    const ambiguous = resolveScheduleTaskRef(ROWS, "nightly");

    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) {
      expect(ambiguous.reason).toContain("matches 2 tasks");
      expect(ambiguous.reason).toContain("abcdef99, fedcba00");
    }

    expect(resolveScheduleTaskRef(ROWS, "nothing")).toEqual({
      ok: false,
      reason: "Task nothing not found",
    });
  });
});
