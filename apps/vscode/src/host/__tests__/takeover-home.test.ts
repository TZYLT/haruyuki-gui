/**
 * The conflict question, the refused stop, the lost-connection state and the
 * recovery notice.
 *
 * Every question and every stop is a port here, so each case asserts what the
 * flow decided: which facts it put on screen, that a stop needs two answers, that
 * a claim with no engine process never reaches one, that the caller is told after
 * the engine is gone, and that a window taken over by another shell reads as a
 * lost connection rather than a crash.
 *
 * The claim is the structured view the lock returns, so no case writes a lock
 * directory or parses a sentence.
 */

import { describe, expect, it } from "vitest";

import type { HomeLockHolder, HomeLockInspection } from "@haruyuki/core";
import type { TakeoverResult, TakeoverSubject } from "@haruyuki/core/supervision";

import {
  createHomeTakeoverFlow,
  HOME_TAKEOVER_EN,
  startRecoveryOf,
  takeoverBlockOf,
  takeoverFieldsOf,
  takeoverPromptOf,
  takeoverSubjectOf,
  takenOverPromptOf,
  type HomeTakeoverFlowDeps,
  type HomeTakeoverPrompt,
  type HomeTakeoverChoice,
  type HomeTakeoverConfirmation,
  type HomeTakeoverTranslate,
  type StaleRecoveryNotice,
} from "../takeover-home.js";

const HOME = "/Users/example/Haruyuki";
const STARTED_AT = Date.UTC(2026, 0, 2, 3, 4, 5);
const HEARTBEAT_AT = STARTED_AT + 30_000;

/**
 * A translator that answers only the keys a case names.
 *
 * The shared catalogue's keys are the ones a locale lands, so a case overrides
 * exactly the sentence it asserts and leaves every other key to the module's
 * English default -- which is also how a locale that carries half the keys
 * behaves.
 *
 * @param overrides the sentences this case translates
 * @returns the translator the flow takes
 */
function translateFrom(overrides: Partial<Record<string, string>>): HomeTakeoverTranslate {
  return (key) => overrides[key];
}

/** The claim under test; every field can be replaced per case. */
function holderOf(overrides: Partial<HomeLockHolder> = {}): HomeLockHolder {
  return {
    pid: 1200,
    hostPid: 1200,
    enginePid: 4300,
    shell: "desktop",
    startedAt: STARTED_AT,
    heartbeatAt: HEARTBEAT_AT,
    alive: false,
    stale: true,
    legacy: false,
    ...overrides,
  };
}

/** The same claim with the engine pid absent rather than named. */
function holderWithoutEngine(): HomeLockHolder {
  const base = holderOf();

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

/** What one flow run recorded. */
interface Harness {
  readonly deps: HomeTakeoverFlowDeps;
  readonly prompts: HomeTakeoverPrompt[];
  readonly confirmations: HomeTakeoverConfirmation[];
  readonly subjects: TakeoverSubject[];
  readonly events: { readonly home: string; readonly enginePid: number | null }[];
  readonly notices: StaleRecoveryNotice[];
}

/** Build the flow over queued answers and recording ports. */
function harness(
  options: {
    readonly holder?: HomeLockHolder | null;
    readonly answers?: readonly HomeTakeoverChoice[];
    readonly confirmations?: readonly boolean[];
    readonly result?: TakeoverResult;
    readonly inspection?: HomeLockInspection;
  } = {},
): Harness {
  const holder = options.holder === undefined ? holderOf() : options.holder;
  const answers = [...(options.answers ?? [])];
  const confirmations = [...(options.confirmations ?? [])];
  const prompts: HomeTakeoverPrompt[] = [];
  const askedConfirmations: HomeTakeoverConfirmation[] = [];
  const subjects: TakeoverSubject[] = [];
  const events: { home: string; enginePid: number | null }[] = [];
  const notices: StaleRecoveryNotice[] = [];

  const deps: HomeTakeoverFlowDeps = {
    inspect: async () => options.inspection ?? inspectionOf(holder),
    ask: async (prompt) => {
      prompts.push(prompt);

      return answers.shift() ?? "cancel";
    },
    confirm: async (confirmation) => {
      askedConfirmations.push(confirmation);

      return confirmations.shift() ?? false;
    },
    takeOver: async (subject) => {
      subjects.push(subject);

      return options.result ?? killedResult(subject.enginePid ?? 0);
    },
    afterTakeOver: (event) => {
      events.push({ home: event.home, enginePid: event.enginePid });
    },
    notify: (notice) => {
      notices.push(notice);
    },
  };

  return { deps, prompts, confirmations: askedConfirmations, subjects, events, notices };
}

describe("the conflict question", () => {
  it("shows the holder's shell, both processes, the start time and the last beat", () => {
    const fields = takeoverFieldsOf(holderOf());
    const byLabel = new Map(fields.map((field) => [field.label, field.value]));

    expect(byLabel.get("Shell")).toBe("Haruyuki for desktop");
    expect(byLabel.get("Host process")).toBe("1200");
    expect(byLabel.get("Engine process")).toBe("4300");
    expect(byLabel.get("Started")).toBe(new Date(STARTED_AT).toISOString());
    expect(byLabel.get("Last heartbeat")).toBe(new Date(HEARTBEAT_AT).toISOString());
  });

  it("reports a missing engine process as not recorded", () => {
    const fields = takeoverFieldsOf(holderWithoutEngine());
    const engine = fields.find((field) => field.label === "Engine process");

    expect(engine?.value).toBe("Not recorded");
  });

  it("puts the facts, the impact and the three answers in the question", () => {
    const prompt = takeoverPromptOf(inspectionOf(holderOf()));

    expect(prompt).not.toBeNull();
    expect(prompt?.title).toBe("This engine directory is in use");
    expect(prompt?.detail).toContain("Host process: 1200");
    expect(prompt?.detail).toContain("Engine process: 4300");
    expect(prompt?.detail).toContain("stopped responding");
    expect(prompt?.detail).toContain("disconnects the other Haruyuki");
    expect(prompt?.detail).toContain("interrupts any answer or tool run");
    expect(prompt?.takeOverEnabled).toBe(true);
    expect(prompt?.buttons).toEqual({
      takeOver: "Take over",
      choose: "Choose another directory",
      cancel: "Cancel",
    });
  });

  it("has no question when nobody holds the home", () => {
    expect(takeoverPromptOf(inspectionOf(null))).toBeNull();
  });
});

describe("the takeover subject", () => {
  it("carries the engine image path and start the claim records", () => {
    const subject = takeoverSubjectOf(
      holderOf({
        engineExePath: "C:\\Users\\example\\Haruyuki\\haruyuki.exe",
        engineStartedAt: STARTED_AT + 1_500,
      }),
    );

    expect(subject).toEqual({
      hostPid: 1200,
      enginePid: 4300,
      startedAt: STARTED_AT,
      shell: "desktop",
      engineExePath: "C:\\Users\\example\\Haruyuki\\haruyuki.exe",
      engineStartedAt: STARTED_AT + 1_500,
    });
  });

  it("leaves both facts absent when the claim does not record them", () => {
    // The installed core may not publish them yet; a subject that invented a
    // path would answer a question the evidence gate never asked.
    const subject = takeoverSubjectOf(holderOf());

    expect(subject).toEqual({
      hostPid: 1200,
      enginePid: 4300,
      startedAt: STARTED_AT,
      shell: "desktop",
    });
    expect(subject).not.toHaveProperty("engineExePath");
    expect(subject).not.toHaveProperty("engineStartedAt");
  });

  it("drops an unreadable identity instead of forwarding it", () => {
    const subject = takeoverSubjectOf(
      holderOf({ engineExePath: "   ", engineStartedAt: Number.NaN }),
    );

    expect(subject).not.toHaveProperty("engineExePath");
    expect(subject).not.toHaveProperty("engineStartedAt");
  });

  it("reaches the stop with the recorded identity", async () => {
    const run = harness({
      holder: holderOf({ engineExePath: "/opt/haruyuki/engine.js", engineStartedAt: STARTED_AT }),
      answers: ["take-over"],
      confirmations: [true],
    });
    const flow = createHomeTakeoverFlow(run.deps);

    await flow.request(HOME);

    expect(run.subjects[0]?.engineExePath).toBe("/opt/haruyuki/engine.js");
    expect(run.subjects[0]?.engineStartedAt).toBe(STARTED_AT);
  });

  it("asks nothing about a claim that names no engine, identity or not", () => {
    const claimed = holderWithoutEngine();

    expect(takeoverSubjectOf({ ...claimed, engineExePath: "/opt/engine.js" })).toBeNull();
  });
});

describe("the takeover flow", () => {
  it("asks twice and calls back only after the second answer", async () => {
    const run = harness({ answers: ["take-over"], confirmations: [true] });
    const flow = createHomeTakeoverFlow(run.deps);

    const outcome = await flow.request(HOME);

    expect(run.prompts).toHaveLength(1);
    expect(run.confirmations).toHaveLength(1);
    expect(run.confirmations[0]?.enginePid).toBe(4300);
    expect(run.confirmations[0]?.detail).toContain("4300");
    expect(run.subjects).toEqual([
      { hostPid: 1200, enginePid: 4300, startedAt: STARTED_AT, shell: "desktop" },
    ]);
    expect(run.events).toEqual([{ home: HOME, enginePid: 4300 }]);
    expect(outcome).toMatchObject({ outcome: "taken-over", enginePid: 4300, staleRecovery: true });
  });

  it("stops nothing when the second question is refused", async () => {
    const run = harness({ answers: ["take-over"], confirmations: [false] });
    const flow = createHomeTakeoverFlow(run.deps);

    await expect(flow.request(HOME)).resolves.toEqual({ outcome: "cancelled", home: HOME });
    expect(run.subjects).toEqual([]);
    expect(run.events).toEqual([]);
  });

  it("stops nothing when the reader cancels the first question", async () => {
    const run = harness({ answers: ["cancel"] });
    const flow = createHomeTakeoverFlow(run.deps);

    await expect(flow.request(HOME)).resolves.toEqual({ outcome: "cancelled", home: HOME });
    expect(run.confirmations).toEqual([]);
    expect(run.subjects).toEqual([]);
  });

  it("answers the directory choice without asking a confirmation", async () => {
    const run = harness({ answers: ["choose-directory"] });
    const flow = createHomeTakeoverFlow(run.deps);

    await expect(flow.request(HOME)).resolves.toEqual({
      outcome: "choose-directory",
      home: HOME,
    });
    expect(run.confirmations).toEqual([]);
  });

  it("answers a directory nobody holds as nothing to take over", async () => {
    const run = harness({ holder: null });
    const flow = createHomeTakeoverFlow(run.deps);

    await expect(flow.request(HOME)).resolves.toEqual({ outcome: "no-holder", home: HOME });
    expect(run.prompts).toEqual([]);
  });

  it("surfaces an evidence refusal as a value", async () => {
    const refused: TakeoverResult = {
      outcome: "refused",
      code: "identity-not-proven",
      detail: "refusing to kill pid 4300: the evidence does not identify it",
      enginePid: 4300,
      decision: null,
      evidence: null,
    };
    const run = harness({ answers: ["take-over"], confirmations: [true], result: refused });
    const flow = createHomeTakeoverFlow(run.deps);

    // The core's prose is the log's; the reader reads the sentence for the
    // reason, which is the catalogue's key for this refusal.
    await expect(flow.request(HOME)).resolves.toEqual({
      outcome: "refused",
      code: "identity-not-proven",
      detail: HOME_TAKEOVER_EN["error.runtimeHomeTakeOverIdentity"],
      home: HOME,
    });
    expect(run.events).toEqual([]);
  });
});

describe("the blind-stop refusals", () => {
  it("withholds the takeover when the claim names no engine process", async () => {
    const run = harness({ holder: holderWithoutEngine(), answers: ["take-over"] });
    const flow = createHomeTakeoverFlow(run.deps);

    const outcome = await flow.request(HOME);

    expect(takeoverBlockOf(holderWithoutEngine())).toBe("no-engine-pid");
    expect(run.prompts[0]?.takeOverEnabled).toBe(false);
    expect(run.prompts[0]?.detail).toContain("records no engine process");
    expect(run.confirmations).toEqual([]);
    expect(run.subjects).toEqual([]);
    expect(outcome).toEqual({
      outcome: "unavailable",
      code: "no-engine-pid",
      detail: HOME_TAKEOVER_EN["error.runtimeHomeTakeOverNoEngine"],
      home: HOME,
    });
  });

  it("withholds the takeover when the engine pid is the host pid", async () => {
    const run = harness({ holder: holderOf({ enginePid: 1200 }), answers: ["take-over"] });
    const flow = createHomeTakeoverFlow(run.deps);

    await flow.request(HOME);

    expect(takeoverBlockOf(holderOf({ enginePid: 1200 }))).toBe("engine-pid-is-host");
    expect(run.prompts[0]?.takeOverEnabled).toBe(false);
    expect(run.prompts[0]?.detail).toContain("host process as the engine");
    expect(run.confirmations).toEqual([]);
    expect(run.subjects).toEqual([]);
  });
});

describe("the taken-over state", () => {
  it("is a lost connection with the new holder's facts and two answers", () => {
    const prompt = takenOverPromptOf({
      wasServing: true,
      ownHostPid: 999,
      inspection: inspectionOf(holderOf({ shell: "vscode", stale: false })),
    });

    expect(prompt).not.toBeNull();
    expect(prompt?.title).toBe("Another Haruyuki took over this directory");
    expect(prompt?.detail).toContain("no longer connected to the engine");
    expect(prompt?.actions.reconnect).toBe("Reconnect");
    expect(prompt?.actions.choose).toBe("Choose another directory");
    expect(prompt?.fields.map((field) => field.value)).toContain("Haruyuki for VS Code");
  });

  it("is nothing when this window still owns the claim or was not serving", () => {
    expect(
      takenOverPromptOf({
        wasServing: true,
        ownHostPid: 1200,
        inspection: inspectionOf(holderOf()),
      }),
    ).toBeNull();

    expect(
      takenOverPromptOf({
        wasServing: false,
        ownHostPid: 999,
        inspection: inspectionOf(holderOf()),
      }),
    ).toBeNull();

    expect(
      takenOverPromptOf({
        wasServing: true,
        ownHostPid: 999,
        inspection: inspectionOf(null),
      }),
    ).toBeNull();
  });
});

describe("the stale recovery notice", () => {
  it("distinguishes a normal start from one that reclaimed a stale claim", () => {
    expect(startRecoveryOf(inspectionOf(holderOf()))).toBe("stale-lock-reclaimed");
    expect(startRecoveryOf(inspectionOf(holderOf({ stale: false })))).toBe("normal-start");
    expect(startRecoveryOf(inspectionOf(null))).toBe("normal-start");
  });

  it("shows the notice once per session", async () => {
    const run = harness({ answers: ["take-over"], confirmations: [true] });
    const flow = createHomeTakeoverFlow(run.deps);

    await flow.request(HOME);

    expect(flow.noteStart(inspectionOf(holderOf()))).toBe("stale-lock-reclaimed");
    expect(flow.noteStart(inspectionOf(holderOf()))).toBe("stale-lock-reclaimed");
    expect(run.notices).toEqual([
      {
        kind: "stale-lock-reclaimed",
        title: "Recovered a stale lock",
        detail: "The previous Haruyuki stopped responding, and its leftover claim was reclaimed.",
      },
    ]);
  });

  it("says nothing for a normal start", () => {
    const run = harness();
    const flow = createHomeTakeoverFlow(run.deps);

    expect(flow.noteStart(inspectionOf(null))).toBe("normal-start");
    expect(flow.noteStart(inspectionOf(holderOf({ stale: false })))).toBe("normal-start");
    expect(run.notices).toEqual([]);
  });
});

describe("reading the lost home", () => {
  it("reports the disconnected state when the claim names another host", async () => {
    const run = harness({ holder: holderOf({ shell: "vscode", hostPid: 999, stale: false }) });
    const flow = createHomeTakeoverFlow(run.deps);

    const prompt = await flow.describeTakenOver({ wasServing: true, ownHostPid: 1200, home: HOME });

    expect(prompt).not.toBeNull();
    expect(prompt?.title).toBe(HOME_TAKEOVER_EN["error.runtimeHomeTakenOver"]);
    // The facts name the holder that replaced this window, not this window.
    expect(prompt?.fields.map((field) => field.value)).toContain("999");
  });

  it("answers nothing when this window still owns the claim or was not serving", async () => {
    const run = harness({ holder: holderOf({ hostPid: 1200, stale: false }) });
    const flow = createHomeTakeoverFlow(run.deps);

    await expect(
      flow.describeTakenOver({ wasServing: true, ownHostPid: 1200, home: HOME }),
    ).resolves.toBeNull();
    await expect(
      flow.describeTakenOver({ wasServing: false, ownHostPid: 999, home: HOME }),
    ).resolves.toBeNull();
  });

  it("answers nothing when the claim cannot be read, and says why in the log", async () => {
    const codes: string[] = [];
    const run = harness();
    const deps: HomeTakeoverFlowDeps = {
      ...run.deps,
      inspect: async () => {
        throw new Error("the lock directory could not be opened");
      },
      log: (code) => {
        codes.push(code);
      },
    };

    await expect(
      createHomeTakeoverFlow(deps).describeTakenOver({
        wasServing: true,
        ownHostPid: 999,
        home: HOME,
      }),
    ).resolves.toBeNull();
    expect(codes).toEqual(["HOME_TAKEOVER_INSPECT_FAILED"]);
  });

  it("resolves the disconnected copy through the injected translator", async () => {
    const run = harness({ holder: holderOf({ shell: "vscode", hostPid: 999, stale: false }) });
    const deps: HomeTakeoverFlowDeps = {
      ...run.deps,
      translate: translateFrom({
        "error.runtimeHomeTakenOver": "另一个窗口接管了这个目录",
        "error.runtimeHomeTakenOverDetail": "本窗口已断开与引擎的连接。",
        "error.runtimeHomeReconnect": "重新连接",
      }),
    };

    const prompt = await createHomeTakeoverFlow(deps).describeTakenOver({
      wasServing: true,
      ownHostPid: 1200,
      home: HOME,
    });

    expect(prompt?.title).toBe("另一个窗口接管了这个目录");
    expect(prompt?.detail).toBe("本窗口已断开与引擎的连接。");
    expect(prompt?.actions.reconnect).toBe("重新连接");
    // A key the translator does not resolve keeps the module's English default.
    expect(prompt?.actions.choose).toBe(HOME_TAKEOVER_EN["error.runtimeHomeChooseOther"]);
  });

  it("draws a shared catalogue key for the question's buttons and impact", () => {
    const prompt = takeoverPromptOf(
      inspectionOf(holderOf()),
      translateFrom({
        "error.runtimeHomeTakeOver": "接管引擎目录",
        "error.runtimeHomeTakeOverImpact": "接管会中断另一个窗口正在进行的回答。",
        "error.runtimeHomeChooseOther": "选择别的目录",
        "error.runtimeHomeTakeOverCancel": "不了",
      }),
    );

    expect(prompt?.buttons.takeOver).toBe("接管引擎目录");
    expect(prompt?.impact).toBe("接管会中断另一个窗口正在进行的回答。");
    expect(prompt?.detail).toContain("接管会中断另一个窗口正在进行的回答。");
    expect(prompt?.buttons.choose).toBe("选择别的目录");
    expect(prompt?.buttons.cancel).toBe("不了");
    // The holder labels are this module's own keys, so they stay English.
    expect(prompt?.fields[0]?.label).toBe(HOME_TAKEOVER_EN["host.takeover.field.shell"]);
  });

  it("draws the shared key for a withheld takeover's reason", () => {
    const prompt = takeoverPromptOf(
      inspectionOf(holderWithoutEngine()),
      translateFrom({ "error.runtimeHomeTakeOverNoEngine": "没有可以停止的引擎进程。" }),
    );

    expect(prompt?.blockedReason).toBe("没有可以停止的引擎进程。");
    expect(prompt?.detail).toContain("没有可以停止的引擎进程。");
  });

  it("shows the shared key's sentence in the second question", async () => {
    const run = harness({ answers: ["take-over"], confirmations: [false] });
    const deps: HomeTakeoverFlowDeps = {
      ...run.deps,
      translate: translateFrom({
        "error.runtimeHomeTakeOverTitle": "要停掉另一个引擎吗？",
        "error.runtimeHomeTakeOverConfirm": "停止并接管",
        "error.runtimeHomeTakeOverCancel": "取消",
      }),
    };

    await createHomeTakeoverFlow(deps).request(HOME);

    expect(run.confirmations[0]?.title).toBe("要停掉另一个引擎吗？");
    expect(run.confirmations[0]?.accept).toBe("停止并接管");
    expect(run.confirmations[0]?.cancel).toBe("取消");
    // The confirmation's own two sentences are this module's keys.
    expect(run.confirmations[0]?.detail).toContain(
      HOME_TAKEOVER_EN["host.takeover.confirm.message"].replace("{enginePid}", "4300"),
    );
  });

  it("names a failed stop with the shared key and logs the core's prose", async () => {
    const failed: TakeoverResult = {
      outcome: "kill-failed",
      code: "kill-failed",
      detail: "terminate 4300 failed: EPERM",
      enginePid: 4300,
      decision: null,
      evidence: null,
    };
    const codes: string[] = [];
    const run = harness({ answers: ["take-over"], confirmations: [true], result: failed });
    const deps: HomeTakeoverFlowDeps = {
      ...run.deps,
      log: (code) => {
        codes.push(code);
      },
      translate: translateFrom({ "error.runtimeHomeTakeOverKillFailed": "没能停止引擎进程。" }),
    };

    await expect(createHomeTakeoverFlow(deps).request(HOME)).resolves.toEqual({
      outcome: "kill-failed",
      detail: "没能停止引擎进程。",
      home: HOME,
    });
    expect(codes).toEqual(["HOME_TAKEOVER_REFUSED"]);
  });
});
