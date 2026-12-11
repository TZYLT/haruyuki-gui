/**
 * The conflict dialog: what it shows, what it refuses and what it calls after.
 *
 * Every dialog answer is a queued index and every process action is a recorded
 * fake, so a case asserts the contract a user relies on: the facts and the
 * consequences are on screen, a takeover needs two answers, a claim with no
 * engine process never offers to stop anything, and the caller is told when the
 * engine is gone so it can start again.
 *
 * The claim is built as the structured view (`HomeLockInspection`), which is the
 * same shape a reader gets from the lock and the same shape the core takeover
 * accepts, so no case has to write a lock directory or parse a sentence.
 */

import { describe, expect, it } from "vitest";

import type { HomeLockHolder, HomeLockInspection } from "@haruyuki/core";
import type { TakeoverResult, TakeoverSubject } from "@haruyuki/core/supervision";

import {
  createTakeoverDialog,
  holderLinesOf,
  resolveTakeoverDialogLabels,
  startRecoveryOf,
  takeoverBlockOf,
  type TakeoverDialogDeps,
  type TakeoverEvent,
  type TakeoverMessageBoxOptions,
  type TakeoverNotice,
} from "../takeover-dialog.js";

const HOME = "C:\\Users\\Example\\Haruyuki";
const STARTED_AT = Date.UTC(2026, 0, 2, 3, 4, 5);
const HEARTBEAT_AT = STARTED_AT + 30_000;

/** The claim under test; every field can be replaced per case. */
function holderOf(overrides: Partial<HomeLockHolder> = {}): HomeLockHolder {
  return {
    pid: 1200,
    hostPid: 1200,
    enginePid: 4300,
    shell: "vscode",
    startedAt: STARTED_AT,
    heartbeatAt: HEARTBEAT_AT,
    alive: false,
    stale: true,
    legacy: false,
    ...overrides,
  };
}

/** The same claim, with the engine pid absent rather than named. */
function holderWithoutEngine(overrides: Partial<HomeLockHolder> = {}): HomeLockHolder {
  const base = holderOf(overrides);

  return {
    pid: base.pid,
    hostPid: base.hostPid,
    shell: base.shell,
    startedAt: base.startedAt,
    heartbeatAt: base.heartbeatAt,
    alive: base.alive,
    stale: base.stale,
    legacy: base.legacy,
  };
}

/** The inspection of one claim, or of no claim. */
function inspectionOf(holder: HomeLockHolder | null): HomeLockInspection {
  return { home: HOME, present: holder !== null, holder, stale: holder?.stale ?? false };
}

/** A killed result, the way the core primitive reports one. */
function killedResult(enginePid: number): TakeoverResult {
  return {
    outcome: "killed",
    code: null,
    detail: `killed engine pid ${enginePid} after its identity was proven`,
    enginePid,
    decision: "confident",
    evidence: null,
  };
}

/** What one dialog run recorded. */
interface Harness {
  readonly deps: TakeoverDialogDeps;
  readonly boxes: TakeoverMessageBoxOptions[];
  readonly subjects: TakeoverSubject[];
  readonly events: TakeoverEvent[];
  readonly notices: TakeoverNotice[];
}

/** Build the dialog over queued answers and recording ports. */
function harness(
  options: {
    readonly holder?: HomeLockHolder | null;
    readonly responses?: readonly number[];
    readonly result?: TakeoverResult;
    readonly inspection?: HomeLockInspection;
  } = {},
): Harness {
  const holder = options.holder === undefined ? holderOf() : options.holder;
  const responses = [...(options.responses ?? [])];
  const boxes: TakeoverMessageBoxOptions[] = [];
  const subjects: TakeoverSubject[] = [];
  const events: TakeoverEvent[] = [];
  const notices: TakeoverNotice[] = [];

  const deps: TakeoverDialogDeps = {
    showMessageBox: async (box) => {
      boxes.push(box);

      return { response: responses.shift() ?? box.cancelId };
    },
    inspect: async () => options.inspection ?? inspectionOf(holder),
    takeOver: async (subject) => {
      subjects.push(subject);

      return options.result ?? killedResult(subject.enginePid ?? 0);
    },
    onTakenOver: (event) => {
      events.push(event);
    },
    notify: (notice) => {
      notices.push(notice);
    },
  };

  return { deps, boxes, subjects, events, notices };
}

describe("the conflict dialog's facts", () => {
  it("shows the holder's shell, both processes, the start time and the last beat", () => {
    const labels = resolveTakeoverDialogLabels();
    const lines = holderLinesOf(holderWithoutEngine(), labels).join("\n");

    expect(lines).toContain("Haruyuki for VS Code");
    expect(lines).toContain("Host process: 1200");
    expect(lines).toContain("Engine process: Not recorded");
    expect(lines).toContain(`Started: ${new Date(STARTED_AT).toISOString()}`);
    expect(lines).toContain(`Last heartbeat: ${new Date(HEARTBEAT_AT).toISOString()}`);
    expect(lines).toContain("stopped responding");
  });

  it("names the directory and the consequences of taking over in the first dialog", async () => {
    const run = harness({ responses: [2] });
    const dialog = createTakeoverDialog(run.deps);

    await dialog.show(HOME);

    expect(run.boxes).toHaveLength(1);

    const [box] = run.boxes;

    expect(box?.message).toContain(HOME);
    expect(box?.message).toContain("Haruyuki for VS Code");
    expect(box?.detail).toContain("loses its connection to the engine");
    expect(box?.detail).toContain("Unsaved input");
    expect(box?.detail).toContain("interrupted");
    expect(box?.buttons).toEqual(["Take over", "Choose another directory", "Cancel"]);
    expect(box?.defaultId).toBe(box?.cancelId);
    expect(box?.cancelId).toBe(2);
  });

  it("answers a dismissal as a cancel and stops nothing", async () => {
    const run = harness({ responses: [] });
    const dialog = createTakeoverDialog(run.deps);

    await expect(dialog.show(HOME)).resolves.toEqual({ outcome: "cancelled", home: HOME });
    expect(run.subjects).toEqual([]);
    expect(run.events).toEqual([]);
  });

  it("reports a directory nobody holds as nothing to take over", async () => {
    const run = harness({ holder: null });
    const dialog = createTakeoverDialog(run.deps);

    await expect(dialog.show(HOME)).resolves.toEqual({ outcome: "no-holder", home: HOME });
    expect(run.boxes).toEqual([]);
  });
});

describe("the second confirmation", () => {
  it("asks twice, then names the engine pid and calls back once", async () => {
    const run = harness({ responses: [0, 0] });
    const dialog = createTakeoverDialog(run.deps);

    const outcome = await dialog.show(HOME);

    expect(run.boxes).toHaveLength(2);

    const [, confirmation] = run.boxes;

    expect(confirmation?.title).toBe("Stop the other engine and take over?");
    expect(confirmation?.message).toContain("4300");
    expect(confirmation?.buttons).toEqual(["Stop the engine and take over", "Cancel"]);
    expect(confirmation?.defaultId).toBe(1);

    expect(run.subjects).toEqual([
      { hostPid: 1200, enginePid: 4300, startedAt: STARTED_AT, shell: "vscode" },
    ]);
    expect(run.events).toEqual([
      {
        home: HOME,
        enginePid: 4300,
        result: "killed",
        staleRecovery: true,
        detail: "killed engine pid 4300 after its identity was proven",
      },
    ]);
    expect(outcome).toMatchObject({ outcome: "taken-over", enginePid: 4300 });
  });

  it("stops nothing when the second answer is a cancel", async () => {
    const run = harness({ responses: [0, 1] });
    const dialog = createTakeoverDialog(run.deps);

    await expect(dialog.show(HOME)).resolves.toEqual({ outcome: "cancelled", home: HOME });
    expect(run.boxes).toHaveLength(2);
    expect(run.subjects).toEqual([]);
    expect(run.events).toEqual([]);
  });

  it("surfaces a refusal from the evidence gate as a value", async () => {
    const refused: TakeoverResult = {
      outcome: "refused",
      code: "identity-not-proven",
      detail: "refusing to kill pid 4300: the evidence does not identify it",
      enginePid: 4300,
      decision: null,
      evidence: null,
    };
    const run = harness({ responses: [0, 0], result: refused });
    const dialog = createTakeoverDialog(run.deps);

    await expect(dialog.show(HOME)).resolves.toEqual({
      outcome: "refused",
      code: "identity-not-proven",
      detail: refused.detail,
      home: HOME,
    });
    expect(run.events).toEqual([]);
  });
});

describe("the blind-stop refusals", () => {
  it("does not offer a takeover when the claim names no engine process", async () => {
    const run = harness({ holder: holderWithoutEngine(), responses: [0] });
    const dialog = createTakeoverDialog(run.deps);

    const outcome = await dialog.show(HOME);

    expect(takeoverBlockOf(holderWithoutEngine())).toBe("no-engine-pid");
    expect(run.boxes).toHaveLength(1);
    expect(run.boxes[0]?.buttons).toEqual(["Choose another directory", "Cancel"]);
    expect(run.boxes[0]?.detail).toContain("records no engine process");
    expect(run.subjects).toEqual([]);
    expect(outcome).toEqual({ outcome: "choose-directory", home: HOME });
  });

  it("does not offer a takeover when the engine pid is the host pid", async () => {
    const run = harness({ holder: holderOf({ enginePid: 1200 }), responses: [0] });
    const dialog = createTakeoverDialog(run.deps);

    await dialog.show(HOME);

    expect(takeoverBlockOf(holderOf({ enginePid: 1200 }))).toBe("engine-pid-is-host");
    expect(run.boxes[0]?.buttons).toEqual(["Choose another directory", "Cancel"]);
    expect(run.boxes[0]?.detail).toContain("host process as the engine");
    expect(run.subjects).toEqual([]);
  });

  it("treats a claim whose pid index is unusable as naming no engine", () => {
    expect(takeoverBlockOf(holderOf({ enginePid: 0 }))).toBe("no-engine-pid");
    expect(takeoverBlockOf(holderOf({ enginePid: -4 }))).toBe("no-engine-pid");
    expect(takeoverBlockOf(holderOf())).toBeNull();
  });
});

describe("the stale recovery notice", () => {
  it("distinguishes a normal start from one that reclaimed a stale claim", () => {
    expect(startRecoveryOf(inspectionOf(holderOf()))).toBe("stale-lock-reclaimed");
    expect(startRecoveryOf(inspectionOf(holderOf({ stale: false })))).toBe("normal-start");
    expect(startRecoveryOf(inspectionOf(null))).toBe("normal-start");
  });

  it("shows the notice once even when two recoveries happen", async () => {
    const run = harness({ responses: [0, 0] });
    const dialog = createTakeoverDialog(run.deps);

    await dialog.show(HOME);

    expect(dialog.noteStart(inspectionOf(holderOf()))).toBe("stale-lock-reclaimed");
    expect(run.notices).toEqual([
      {
        kind: "stale-lock-reclaimed",
        title: "Recovered a stale lock",
        detail: "The previous Haruyuki stopped responding, and its leftover claim was reclaimed.",
      },
    ]);
  });

  it("says nothing when a start found no claim or a live one", () => {
    const run = harness();
    const dialog = createTakeoverDialog(run.deps);

    expect(dialog.noteStart(inspectionOf(null))).toBe("normal-start");
    expect(dialog.noteStart(inspectionOf(holderOf({ stale: false })))).toBe("normal-start");
    expect(run.notices).toEqual([]);
  });
});
