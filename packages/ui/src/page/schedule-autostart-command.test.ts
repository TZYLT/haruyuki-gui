/**
 * The `/schedule autostart` vocabulary: the words a line may carry and the
 * receipt each machine state answers with.
 *
 * The cases pin what this module decides on its own:
 *
 * - the words: exactly one of `on`, `off` and `status`, and a usage line for
 *   everything else -- a bare path is refused rather than defaulted to a write;
 * - the three honest states: `absent` is "not registered", `unknown` is
 *   "unknown" and never "not registered", and `stale` names the other launcher
 *   instead of claiming the task is gone;
 * - the two absences: an unsupported platform and a missing home are refusals
 *   carrying the host's own sentence, not invented ones;
 * - the write: success only when the read-back proves the requested state, and
 *   otherwise the host's sentence with the state the machine still holds.
 *
 * The readings are synthetic; no Task Scheduler entry is read or written.
 */

import { describe, expect, it } from "vitest";

import type { AutostartReading } from "./settings/autostart-state.js";
import {
  autostartStateText,
  autostartStatusOutcome,
  autostartWriteOutcome,
  readScheduleAutostartPlan,
  SCHEDULE_AUTOSTART_PATH,
  SCHEDULE_AUTOSTART_USAGE,
  type ScheduleAutostartOutcome,
} from "./schedule-autostart-command.js";

/** The home every synthetic reading is about. */
const HOME = "C:\\Users\\ada\\Haruyuki";

/** One reading about {@link HOME}, with every member this case needs. */
function reading(overrides: Partial<AutostartReading> = {}): AutostartReading {
  return { enabled: false, home: HOME, supported: true, state: "absent", ...overrides };
}

/** @param outcome a receipt @returns its text, failing when it is a refusal */
function textOf(outcome: ScheduleAutostartOutcome): string {
  if (outcome.kind !== "answered") throw new Error(`expected an answer, got ${outcome.kind}`);

  return outcome.text;
}

/** @param outcome a receipt @returns its refusal sentence, failing when answered */
function reasonOf(outcome: ScheduleAutostartOutcome): string {
  if (outcome.kind !== "refused") throw new Error(`expected a refusal, got ${outcome.kind}`);

  return outcome.reason;
}

describe("the autostart path", () => {
  it("names the tree's own spelling", () => {
    expect(SCHEDULE_AUTOSTART_PATH).toBe("schedule autostart");
  });
});

describe("reading the words after the path", () => {
  it("reads each of the three words", () => {
    for (const word of ["on", "off", "status"] as const) {
      expect(readScheduleAutostartPlan(word)).toEqual({ ok: true, word });
    }
  });

  it("tolerates surrounding space", () => {
    expect(readScheduleAutostartPlan("  on  ")).toEqual({ ok: true, word: "on" });
  });

  it("refuses a bare path instead of defaulting to a state change", () => {
    expect(readScheduleAutostartPlan("")).toEqual({ ok: false, reason: SCHEDULE_AUTOSTART_USAGE });
  });

  it("refuses a second word", () => {
    expect(readScheduleAutostartPlan("on now")).toEqual({
      ok: false,
      reason: SCHEDULE_AUTOSTART_USAGE,
    });
  });

  it("refuses a word the tree does not declare", () => {
    expect(readScheduleAutostartPlan("enable")).toEqual({
      ok: false,
      reason: SCHEDULE_AUTOSTART_USAGE,
    });
  });
});

describe("the status receipt", () => {
  it("says registered only for a registration the host read back", () => {
    const text = textOf(autostartStatusOutcome(reading({ enabled: true, state: "registered" })));

    expect(text).toContain("registered");
    expect(text).toContain(HOME);
    expect(text).not.toContain("unknown");
  });

  it("quotes the host's definition: action, account, period and the enabled switch", () => {
    const summary = [
      'The task action is wscript.exe "C:\\Users\\ada\\AppData\\Roaming\\Haruyuki\\autostart\\home.vbs".',
      "The task runs as DOMAIN\\Ada Lovelace (logon type InteractiveToken, run level LeastPrivilege).",
      "The trigger is TimeTrigger and repeats every PT1M for P1D.",
      "The task definition is enabled.",
    ].join(" ");
    const text = textOf(
      autostartStatusOutcome(reading({ enabled: true, state: "registered", reason: summary })),
    );

    expect(text).toContain("registered");
    // Every clause is the host's own sentence, not a second description built here.
    expect(text).toContain(summary);
  });

  it("shows a part the task payload does not state as unstated, not as a default", () => {
    const summary = [
      'The task action is wscript.exe "C:\\Users\\ada\\Haruyuki\\tick.vbs".',
      "The payload does not state which account the task runs as.",
      "The payload stores no trigger, so the task has no stored schedule.",
      "The payload does not state whether the task definition is enabled.",
    ].join(" ");
    const text = textOf(
      autostartStatusOutcome(reading({ enabled: true, state: "registered", reason: summary })),
    );

    expect(text).toContain("does not state which account");
    expect(text).toContain("stores no trigger");
    expect(text).toContain("does not state whether the task definition is enabled");
    // A value the payload omitted is never filled in with one it did not read.
    expect(text).not.toContain("The task runs as");
    expect(text).not.toContain("repeats every");
  });

  it("says not registered for an absent task", () => {
    const text = textOf(autostartStatusOutcome(reading()));

    expect(text).toContain("not registered");
    expect(text).not.toContain("unknown");
  });

  it("does not present a failed query as a missing task", () => {
    const detail =
      'The task query for "Haruyuki Schedule Tick 0123" failed with exit code 1 and the shell cannot tell whether the task exists.';
    const text = textOf(autostartStatusOutcome(reading({ state: "unknown", reason: detail })));

    expect(text).toContain("unknown");
    expect(text).not.toContain("not registered");
    // The plan's sentence is quoted, not summarised.
    expect(text).toContain(detail);
  });

  it("names the other launcher a stale task runs instead of calling it absent", () => {
    const text = textOf(
      autostartStatusOutcome(
        reading({ state: "stale", reason: "The task runs another launcher." }),
      ),
    );

    expect(text).toContain("another launcher");
    expect(text).not.toContain("found no scheduled task");
    expect(text).toContain("The task runs another launcher.");
  });

  it("answers unknown when the host stated no machine state", () => {
    const text = textOf(autostartStatusOutcome({ enabled: false, home: HOME, supported: true }));

    expect(text).toContain("unknown");
    expect(text).toContain("reported no machine state");
  });

  it("quotes the host's words on an unsupported platform", () => {
    const reason = 'Autostart is only implemented on Windows; this shell is running on "darwin".';

    expect(
      reasonOf(autostartStatusOutcome({ enabled: false, home: "", supported: false, reason })),
    ).toBe(reason);
  });

  it("quotes the host's words when no home is open", () => {
    const reason = "No engine home is open, so there is no autostart entry to read or change.";

    expect(
      reasonOf(autostartStatusOutcome({ enabled: false, home: "", supported: true, reason })),
    ).toBe(reason);
  });

  it("answers a state sentence when an absence carried no reason", () => {
    const reason = reasonOf(autostartStatusOutcome({ enabled: false, home: "", supported: true }));

    expect(reason.length).toBeGreaterThan(0);
    expect(reason).toContain("No engine home is open");
  });
});

describe("a write receipt", () => {
  it("says on only when the read-back is registered", () => {
    const text = textOf(
      autostartWriteOutcome(true, reading({ enabled: true, state: "registered" })),
    );

    expect(text).toContain("on");
    expect(text).toContain(HOME);
  });

  it("says off only when the read-back has no task", () => {
    const text = textOf(autostartWriteOutcome(false, reading()));

    expect(text).toContain("off");
    expect(text).toContain(HOME);
  });

  it("keeps the host's sentence when enabling did not land", () => {
    const detail =
      'The task could not be created (exit code 5). Nothing was registered for "C:\\Users\\ada\\Haruyuki".';
    const outcome = autostartWriteOutcome(true, reading({ state: "absent", reason: detail }));

    expect(reasonOf(outcome)).toBe(detail);
  });

  it("keeps the host's sentence when removing did not land", () => {
    const detail = "The task could not be deleted (exit code 5).";
    const outcome = autostartWriteOutcome(
      false,
      reading({ enabled: true, state: "registered", reason: detail }),
    );

    expect(reasonOf(outcome)).toBe(detail);
  });

  it("refuses a write whose query failed, without claiming the old state", () => {
    const detail = "The task query failed and the shell cannot tell whether the task exists.";
    const outcome = autostartWriteOutcome(true, reading({ state: "unknown", reason: detail }));

    expect(reasonOf(outcome)).toBe(detail);
  });

  it("does not claim a removal it could not prove", () => {
    // A stale task is not this home's registration, so "off" did not happen even
    // though no task of ours exists.
    const outcome = autostartWriteOutcome(
      false,
      reading({ state: "stale", reason: "another launcher" }),
    );

    expect(reasonOf(outcome)).toBe("another launcher");
  });

  it("names the state the machine holds when the host wrote no sentence", () => {
    const outcome = autostartWriteOutcome(true, reading({ state: "stale" }));

    expect(reasonOf(outcome)).toContain("another launcher");
    expect(reasonOf(outcome)).toContain("keeps the state it held");
  });

  it("quotes the host on an unsupported platform", () => {
    const reason = "Autostart is only implemented on Windows.";
    const outcome = autostartWriteOutcome(true, {
      enabled: false,
      home: "",
      supported: false,
      reason,
    });

    expect(reasonOf(outcome)).toBe(reason);
  });
});

describe("the state phrase", () => {
  it("names each state's own fact", () => {
    expect(autostartStateText(reading({ enabled: true, state: "registered" }))).toContain(
      "registered",
    );
    expect(autostartStateText(reading())).toContain("not registered");
    expect(autostartStateText(reading({ state: "stale" }))).toContain("another launcher");
    expect(autostartStateText(reading({ state: "unknown" }))).toContain("unknown");
  });
});
