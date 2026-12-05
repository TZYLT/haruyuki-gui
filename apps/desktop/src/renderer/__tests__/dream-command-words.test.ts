/**
 * The `/dream` line reader: the plans the seven wired words produce and the
 * sentences a refused line keeps.
 *
 * The cases are the reader alone, with no bridge and no claim, so a wrong window
 * is pinned to the word that declares it rather than to a transport answer.
 */

import { describe, expect, it } from "vitest";

import { DREAM_COMMAND_PATHS, readDreamCommandArguments } from "../dream-command-words.js";

describe("readDreamCommandArguments", () => {
  it("reads the closed words and refuses any argument they did not declare", () => {
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.status, "")).toEqual({
      ok: true,
      plan: { kind: "status" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.on, "")).toEqual({
      ok: true,
      plan: { kind: "enable" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.off, " now")).toEqual({
      ok: false,
      reason: "usage: /dream off",
    });
  });

  it("reads a run with the engine's own budget and without one", () => {
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.run, "")).toEqual({
      ok: true,
      plan: { kind: "run", budgetTokens: null },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.run, "--budget 50000")).toEqual({
      ok: true,
      plan: { kind: "run", budgetTokens: 50_000 },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.run, "--budget=75000")).toEqual({
      ok: true,
      plan: { kind: "run", budgetTokens: 75_000 },
    });
  });

  it("refuses a budget the engine's own window would refuse", () => {
    for (const line of ["--budget", "--budget 0", "--budget -5", "--budget many", "--force"]) {
      expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.run, line), line).toEqual({
        ok: false,
        reason: "usage: /dream run [--budget <tokens>]",
      });
    }

    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.run, "--budget 1 --budget 2")).toEqual({
      ok: false,
      reason: "usage: /dream run [--budget <tokens>]",
    });
  });

  it("reserves remove only in front of a note", () => {
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.note, "buy milk")).toEqual({
      ok: true,
      plan: { kind: "note-add", text: "buy milk" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.note, "do not remove this")).toEqual({
      ok: true,
      plan: { kind: "note-add", text: "do not remove this" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.note, "remove note-1")).toEqual({
      ok: true,
      plan: { kind: "note-remove", id: "note-1" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.noteRemove, "note-1")).toEqual({
      ok: true,
      plan: { kind: "note-remove", id: "note-1" },
    });
  });

  it("keeps the note queue's words apart from the note's own text", () => {
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.notes, "")).toEqual({
      ok: true,
      plan: { kind: "notes" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.notes, "clear")).toEqual({
      ok: true,
      plan: { kind: "notes-clear" },
    });
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.notes, "everything")).toEqual({
      ok: false,
      reason: "usage: /dream notes [clear]",
    });
  });

  it("refuses a missing note and an over-long one without truncating it", () => {
    expect(readDreamCommandArguments(DREAM_COMMAND_PATHS.note, "   ")).toEqual({
      ok: false,
      reason: "usage: /dream note <text>",
    });

    const long = readDreamCommandArguments(DREAM_COMMAND_PATHS.note, "x".repeat(2_001));

    expect(long.ok).toBe(false);
    if (!long.ok) {
      expect(long.reason).toContain("2001 characters");
      expect(long.reason).toContain("limit is 2000");
      expect(long.reason).toContain("Nothing was saved");
    }
  });

  it("refuses a path the section does not wire with the family's usage", () => {
    expect(readDreamCommandArguments("dream config", "")).toEqual({
      ok: false,
      reason: "usage: /dream config",
    });
  });
});
