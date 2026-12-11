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
import {
  decideHomeTakeover,
  type ProcessEvidence,
  type TakeoverResult,
  type TakeoverSubject,
} from "@haruyuki/core/supervision";
import { createTranslator } from "@haruyuki/ui/i18n/core";

import {
  TAKEOVER_DIALOG_COPY_EN,
  TAKEOVER_DIALOG_LABEL_KEYS,
  createTakeoverDialog,
  holderLinesOf,
  resolveTakeoverDialogLabels,
  startRecoveryOf,
  takeoverBlockOf,
  takeoverSubjectOf,
  type TakeoverDialogCopyKey,
  type TakeoverDialogDeps,
  type TakeoverDialogTranslate,
  type TakeoverEvent,
  type TakeoverMessageBoxOptions,
  type TakeoverNotice,
} from "../takeover-dialog.js";

const HOME = "C:\\Users\\Example\\Haruyuki";
const STARTED_AT = Date.UTC(2026, 0, 2, 3, 4, 5);
const HEARTBEAT_AT = STARTED_AT + 30_000;

/**
 * The two catalogues the dialog's takeover sentences come from.
 *
 * The assertions read the catalogue rather than pasting its English, so a
 * sentence that moves or is reworded fails here only when the dialog stopped
 * using the key -- not when a translator improved the wording.
 */
const EN = createTranslator("en");
const ZH = createTranslator("zh-CN");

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
    /** The catalogue binding; absent means the module's English defaults. */
    readonly translate?: TakeoverDialogTranslate;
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
    ...(options.translate === undefined ? {} : { translate: options.translate }),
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
    expect(box?.detail).toContain(EN("error.runtimeHomeTakeOverImpact"));
    expect(box?.buttons).toEqual([
      EN("error.runtimeHomeTakeOver"),
      EN("error.runtimeHomeChooseOther"),
      EN("error.runtimeHomeTakeOverCancel"),
    ]);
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

describe("the dialog's English fallbacks", () => {
  it("say exactly what the English catalogue says", () => {
    // The dialog is handed a translator in production; without one it draws these
    // defaults. Pinning them to the catalogue is what keeps that fallback from
    // becoming a second, slowly diverging copy of the sentences.
    for (const key of Object.keys(TAKEOVER_DIALOG_COPY_EN) as TakeoverDialogCopyKey[]) {
      expect(TAKEOVER_DIALOG_COPY_EN[key], key).toBe(EN(key));
    }
  });

  it("pins every label default to its shell-wide catalogue entry", () => {
    const labels = resolveTakeoverDialogLabels();

    expect(labels.title).toBe(EN(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.title"]));
    expect(labels.shell).toBe(EN(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.holder.shell"]));
    expect(labels.notRecorded).toBe(EN(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.notRecorded"]));
    expect(labels.shellNames.vscode).toBe(
      EN(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.shell.vscode"]),
    );
    // The one label that carries a value still interpolates it in the fallback.
    expect(labels.confirm.message(4300)).toBe(
      EN(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.confirm.message"], { enginePid: 4300 }),
    );
  });
});

describe("the dialog in a Chinese window", () => {
  it("asks and confirms in Chinese through the catalogue binding", async () => {
    const run = harness({ responses: [0, 0], translate: ZH });
    const dialog = createTakeoverDialog(run.deps);

    await dialog.show(HOME);

    expect(run.boxes).toHaveLength(2);

    const [first, confirmation] = run.boxes;

    expect(first?.buttons).toEqual([
      ZH("error.runtimeHomeTakeOver"),
      ZH("error.runtimeHomeChooseOther"),
      ZH("error.runtimeHomeTakeOverCancel"),
    ]);
    expect(first?.detail).toContain(ZH("error.runtimeHomeTakeOverImpact"));
    expect(confirmation?.title).toBe(ZH("error.runtimeHomeTakeOverTitle"));
    expect(confirmation?.buttons).toEqual([
      ZH("error.runtimeHomeTakeOverConfirm"),
      ZH("error.runtimeHomeTakeOverCancel"),
    ]);

    // The dialog's own vocabulary speaks the window's language too: the labels
    // and shell names come from the shell-wide `common.takeover.*` entries.
    expect(first?.title).toBe(ZH(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.title"]));
    expect(first?.message).toContain(
      ZH(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.holder.hostPid"]),
    );
    expect(first?.message).toContain(ZH(TAKEOVER_DIALOG_LABEL_KEYS["home.takeover.shell.vscode"]));
    expect(confirmation?.message).toContain("4300");

    // "Agent" is the English catalogue's word, never 代理.
    expect(JSON.stringify(run.boxes)).not.toContain("代理");
  });

  it("names a blind stop in Chinese", async () => {
    const run = harness({
      holder: holderWithoutEngine(),
      responses: [0],
      translate: ZH,
    });
    const dialog = createTakeoverDialog(run.deps);

    await dialog.show(HOME);

    expect(run.boxes[0]?.detail).toContain(ZH("error.runtimeHomeTakeOverNoEngine"));
    expect(run.boxes[0]?.buttons).toEqual([
      ZH("error.runtimeHomeChooseOther"),
      ZH("error.runtimeHomeTakeOverCancel"),
    ]);
  });
});

describe("the second confirmation", () => {
  it("asks twice, then names the engine pid and calls back once", async () => {
    const run = harness({ responses: [0, 0] });
    const dialog = createTakeoverDialog(run.deps);

    const outcome = await dialog.show(HOME);

    expect(run.boxes).toHaveLength(2);

    const [, confirmation] = run.boxes;

    expect(confirmation?.title).toBe(EN("error.runtimeHomeTakeOverTitle"));
    expect(confirmation?.message).toContain("4300");
    expect(confirmation?.buttons).toEqual([
      EN("error.runtimeHomeTakeOverConfirm"),
      EN("error.runtimeHomeTakeOverCancel"),
    ]);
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
    expect(run.boxes[0]?.buttons).toEqual([
      EN("error.runtimeHomeChooseOther"),
      EN("error.runtimeHomeTakeOverCancel"),
    ]);
    expect(run.boxes[0]?.detail).toContain(EN("error.runtimeHomeTakeOverNoEngine"));
    expect(run.subjects).toEqual([]);
    expect(outcome).toEqual({ outcome: "choose-directory", home: HOME });
  });

  it("does not offer a takeover when the engine pid is the host pid", async () => {
    const run = harness({ holder: holderOf({ enginePid: 1200 }), responses: [0] });
    const dialog = createTakeoverDialog(run.deps);

    await dialog.show(HOME);

    expect(takeoverBlockOf(holderOf({ enginePid: 1200 }))).toBe("engine-pid-is-host");
    expect(run.boxes[0]?.buttons).toEqual([
      EN("error.runtimeHomeChooseOther"),
      EN("error.runtimeHomeTakeOverCancel"),
    ]);
    expect(run.boxes[0]?.detail).toContain(EN("error.runtimeHomeTakeOverEngineIsHost"));
    expect(run.subjects).toEqual([]);
  });

  it("treats a claim whose pid index is unusable as naming no engine", () => {
    expect(takeoverBlockOf(holderOf({ enginePid: 0 }))).toBe("no-engine-pid");
    expect(takeoverBlockOf(holderOf({ enginePid: -4 }))).toBe("no-engine-pid");
    expect(takeoverBlockOf(holderOf())).toBeNull();
  });
});

describe("the takeover subject's engine identity", () => {
  const ENGINE_IMAGE = "C:\\Program Files\\Haruyuki\\engine\\node.exe";

  it("carries the recorded image and spawn instant into the evidence gate", () => {
    const subject = takeoverSubjectOf(
      holderOf({ engineExePath: ENGINE_IMAGE, engineStartedAt: STARTED_AT + 500 }),
    );

    expect(subject).not.toBeNull();
    expect(subject?.engineExePath).toBe(ENGINE_IMAGE);
    expect(subject?.engineStartedAt).toBe(STARTED_AT + 500);
  });

  it("leaves both absent for a claim written before the identity was recorded", async () => {
    const subject = takeoverSubjectOf(holderOf());

    expect(subject).not.toBeNull();
    if (subject === null) return;

    expect(subject.engineExePath).toBeUndefined();
    expect(subject.engineStartedAt).toBeUndefined();

    // Evidence that matches the pid, the image the operating system reports and
    // the creation time is still not enough: with no recorded image there is no
    // fact to compare it with, so the core refuses rather than killing.
    const evidence: ProcessEvidence = {
      pid: 4300,
      alive: true,
      imagePath: ENGINE_IMAGE,
      createdAt: new Date(STARTED_AT).toISOString(),
      runToken: null,
      tokenFileExists: true,
      portListening: false,
      matched: false,
      reason: "",
    };
    const decision = await decideHomeTakeover(subject, {
      collect: () => Promise.resolve(evidence),
    });

    expect(decision.action).toBe("refuse");
    if (decision.action !== "refuse") return;

    expect(decision.code).toBe("identity-not-proven");
  });

  it("answers null when the claim names no engine at all", () => {
    expect(takeoverSubjectOf(holderWithoutEngine())).toBeNull();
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
        title: EN("error.runtimeHomeStaleRecovered"),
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
