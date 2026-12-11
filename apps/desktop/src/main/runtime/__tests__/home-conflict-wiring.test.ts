/**
 * The conflict half of the main process: holder facts, the native question and
 * the page's two answers.
 *
 * Every decision table here is driven through injected ports, because the
 * question under test is never "does Electron show a dialog". A scripted message
 * box, a scripted claim reader and a scripted takeover let the cases state the
 * rule: which claim names a process a takeover may stop, which refusal becomes a
 * takeover of this window's lost home, and what a confirmed answer does to the
 * engine.
 */

import path from "node:path";

import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";

import type { HomeLockHolder, HomeLockInspection } from "@haruyuki/core";
import type { TakeoverResult, TakeoverSubject } from "@haruyuki/core/supervision";
import { createTranslator, type Locale } from "@haruyuki/ui/i18n/core";

import { RUNTIME_HOME_ACTION_CHANNEL } from "../../../shared/runtime-channels.js";
import type { RuntimeFailure, RuntimeHomeHolder } from "../../../shared/runtime.js";
import { servedHomeClaim } from "../../crash/takeover-claim.js";
import { chooseLocale } from "../../i18n.js";
import type { HomeStartOutcome } from "../home-settings.js";
import {
  createHomeConflictWiring,
  registerHomeConflictIpc,
  runtimeHolderOf,
  runtimeHolderOfInspection,
  type HomeConflictDeps,
  type HomeConflictIpcMain,
} from "../home-conflict-wiring.js";
import type { TakeoverMessageBoxOptions } from "../../supervision/takeover-dialog.js";

vi.mock("electron", () => ({ dialog: { showMessageBox: vi.fn() } }));

const HOME = "C:/Users/x/AppData/Roaming/Haruyuki/engine-home";
const OTHER_HOME = "D:/other-home";
const STARTED_AT = Date.UTC(2026, 0, 2, 3, 4, 5);
const HEARTBEAT_AT = STARTED_AT + 30_000;
const OWN_HOST_PID = 999;

/** The catalogues the native copy comes from, so the words are read where they live. */
const EN = createTranslator("en");
const ZH = createTranslator("zh-CN");

/** A claim's holder; every field can be replaced per case. */
function holderOf(overrides: Partial<HomeLockHolder> = {}): HomeLockHolder {
  return {
    pid: 1200,
    hostPid: 1200,
    enginePid: 4300,
    shell: "vscode",
    startedAt: STARTED_AT,
    heartbeatAt: HEARTBEAT_AT,
    alive: true,
    stale: false,
    legacy: false,
    ...overrides,
  };
}

/** A readable claim naming one holder. */
function claimOf(holder: HomeLockHolder, stale = false): HomeLockInspection {
  return { home: HOME, present: true, holder, stale };
}

/** The same holder, with no engine recorded at all. */
function holderWithoutEngine(
  overrides: Partial<Omit<HomeLockHolder, "enginePid">> = {},
): HomeLockHolder {
  return {
    pid: 1200,
    hostPid: 1200,
    shell: "vscode",
    startedAt: STARTED_AT,
    heartbeatAt: HEARTBEAT_AT,
    alive: true,
    stale: false,
    legacy: false,
    ...overrides,
  };
}

/** A home nobody holds. */
function absentClaim(): HomeLockInspection {
  return { home: HOME, present: false, holder: null, stale: false };
}

/** A takeover result of one shape. */
function takeoverOf(outcome: TakeoverResult["outcome"]): TakeoverResult {
  return {
    outcome,
    code:
      outcome === "refused"
        ? "identity-not-proven"
        : outcome === "kill-failed"
          ? "kill-failed"
          : null,
    detail: `the takeover was ${outcome}`,
    enginePid: 4300,
    decision: null,
    evidence: null,
  };
}

interface Harness {
  readonly deps: HomeConflictDeps;
  /** Every native message box, in the order it was shown. */
  readonly boxes: TakeoverMessageBoxOptions[];
  /** The responses the scripted message box gives, in order. */
  readonly answers: number[];
  /** Every directory the shell was asked to start again in. */
  readonly restarts: string[];
  /** Every subject a takeover was asked to act on. */
  readonly subjects: TakeoverSubject[];
  readonly logs: { readonly event: string; readonly detail?: Record<string, unknown> }[];
  /** How many times the replacement-directory picker was opened. */
  readonly chosen: () => number;
}

/**
 * Build the wiring over scripted ports.
 *
 * @param options the claim reads, the takeover results and the restart outcome
 * @returns the wiring and the records a case asserts on
 */
function harnessOf(options: {
  readonly claims: readonly HomeLockInspection[];
  readonly results?: readonly TakeoverResult[];
  readonly restart?: HomeStartOutcome;
  /** The native copy's locale; `null` omits it so the launch locale applies. */
  readonly locale?: Locale | null;
}): Harness {
  const boxes: TakeoverMessageBoxOptions[] = [];
  const answers: number[] = [];
  const restarts: string[] = [];
  const subjects: TakeoverSubject[] = [];
  const logs: { event: string; detail?: Record<string, unknown> }[] = [];
  const claims = [...options.claims];
  const results = [...(options.results ?? [takeoverOf("killed")])];
  let chosen = 0;

  const deps: HomeConflictDeps = {
    window: { webContents: {} } as unknown as BrowserWindow,
    log: (event, detail) => logs.push({ event, ...(detail === undefined ? {} : { detail }) }),
    ownHostPid: OWN_HOST_PID,
    restart: async (home) => {
      restarts.push(home);

      return options.restart ?? { ok: true };
    },
    currentHome: () => HOME,
    choose: async () => {
      chosen += 1;
    },
    inspect: async () => claims.shift() ?? absentClaim(),
    takeOver: async (subject) => {
      subjects.push(subject);

      return results.shift() ?? takeoverOf("killed");
    },
    showMessageBox: async (given) => {
      boxes.push(given);

      return { response: answers.shift() ?? given.cancelId };
    },
    // Explicit, so a case's words never depend on the launch-locale module state
    // another test in this worker may have set; `locale: null` asks for that
    // state on purpose.
    ...(options.locale === null ? {} : { locale: options.locale ?? "en" }),
  };

  return {
    deps,
    boxes,
    answers,
    restarts,
    subjects,
    logs,
    chosen: () => chosen,
  };
}

/** Build the wiring, then return the handle beside its records. */
function wiringOf(harness: Harness) {
  return createHomeConflictWiring(harness.deps);
}

/** A refusal as the controller publishes it. */
function failureOf(overrides: Partial<RuntimeFailure> = {}): RuntimeFailure {
  return {
    kind: "home-in-use",
    detail: "another process holds this engine home",
    homeDir: HOME,
    ...overrides,
  };
}

describe("the holder facts on the wire", () => {
  it("carries both processes, the instants and the three verdicts", () => {
    const wire: RuntimeHomeHolder = runtimeHolderOf(holderOf());

    expect(wire).toEqual({
      pid: 1200,
      shell: "vscode",
      hostPid: 1200,
      enginePid: 4300,
      startedAt: STARTED_AT,
      heartbeatAt: HEARTBEAT_AT,
      alive: true,
      stale: false,
      legacy: false,
    });
  });

  it("carries the engine identity a takeover compares, when the claim recorded it", () => {
    const wire = runtimeHolderOf(
      holderOf({
        engineExePath: "C:\\apps\\engine\\node.exe",
        engineStartedAt: STARTED_AT + 500,
      }),
    );

    expect(wire.engineExePath).toBe("C:\\apps\\engine\\node.exe");
    expect(wire.engineStartedAt).toBe(STARTED_AT + 500);
  });

  it("names no engine as null rather than leaving the field out", () => {
    const wire = runtimeHolderOf(holderWithoutEngine({ legacy: true }));

    expect(wire.enginePid).toBeNull();
    expect(wire.legacy).toBe(true);
    expect(wire.shell).toBe("vscode");
  });

  it("reports no holder for a home nobody claimed", () => {
    expect(runtimeHolderOfInspection(absentClaim())).toBeUndefined();
  });
});

describe("a start and the claim it found", () => {
  it("attaches the holder the pre-start read found", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);

    const failure = wiring.enrich(failureOf());

    expect(failure.kind).toBe("home-in-use");
    expect(failure.holder).toEqual(runtimeHolderOf(holderOf()));
  });

  it("attaches no holder to a failure about another directory", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);

    expect(wiring.enrich(failureOf({ homeDir: OTHER_HOME })).holder).toBeUndefined();
  });

  it("reports the recovery the start made, and the home it started in", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf({ stale: true }), true)] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);
    wiring.noteStart(HOME);

    const start = harness.logs.find((line) => line.event === "supervision.home.start");
    expect(start?.detail).toMatchObject({ home: HOME, recovery: "stale-lock-reclaimed" });
    // The stale notice is shown once per session, however many starts reclaim one.
    wiring.noteStart(HOME);
    expect(harness.logs.filter((line) => line.event === "supervision.home.notice")).toHaveLength(1);
  });

  it("reports a normal start when the claim it read was live or absent", async () => {
    const harness = harnessOf({ claims: [absentClaim()] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);
    wiring.noteStart(HOME);

    const start = harness.logs.find((line) => line.event === "supervision.home.start");
    expect(start?.detail).toMatchObject({ recovery: "normal-start", present: false });
  });

  it("hands the crash path the claim on the home it started serving", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf()), claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    wiring.noteStart(HOME);

    const source = servedHomeClaim();

    expect(source).not.toBeNull();
    if (source === null) return;

    const claim = await source();

    expect(claim?.home).toBe(HOME);
    expect(claim?.inspection.holder?.hostPid).toBe(1200);
  });
});

describe("a home this window lost", () => {
  it("names a takeover of that home by another host as taken over", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);
    wiring.noteStart(HOME);

    expect(wiring.enrich(failureOf()).kind).toBe("home-taken-over");
  });

  it("keeps a refusal about the same home a refusal when the claim is this window's own", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf({ hostPid: OWN_HOST_PID }))] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);
    wiring.noteStart(HOME);

    expect(wiring.enrich(failureOf()).kind).toBe("home-in-use");
  });

  it("keeps a refusal a refusal when this window was never serving a home", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);

    expect(wiring.enrich(failureOf()).kind).toBe("home-in-use");
  });

  it("reports one takeover only: the next refusal is about a home this window no longer serves", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    await wiring.inspectBeforeStart(HOME);
    wiring.noteStart(HOME);
    expect(wiring.enrich(failureOf()).kind).toBe("home-taken-over");

    await wiring.inspectBeforeStart(HOME);
    expect(wiring.enrich(failureOf()).kind).toBe("home-in-use");
  });
});

describe("the native question a refusal raises", () => {
  it("asks nothing for a failure that is not a held home", () => {
    const harness = harnessOf({ claims: [] });
    const wiring = wiringOf(harness);

    wiring.announce({ kind: "start-failed", detail: "the engine exited" });

    expect(harness.boxes).toEqual([]);
  });

  it("asks nothing when the failure names no directory", () => {
    const harness = harnessOf({ claims: [] });
    const wiring = wiringOf(harness);

    wiring.announce({ kind: "home-in-use", detail: "held" });

    expect(harness.boxes).toEqual([]);
  });

  it("states the holder, stops nothing on cancel, and stops nothing on a first refusal", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    // Cancel: the scripted answers are the dialog's own cancel id.
    wiring.announce(failureOf());
    await vi.waitFor(() => expect(harness.boxes).toHaveLength(1));
    await vi.waitFor(() =>
      expect(harness.logs.some((line) => line.event === "supervision.home.conflict")).toBe(true),
    );

    expect(harness.boxes[0]?.message).toContain("1200");
    expect(harness.boxes[0]?.message).toContain("4300");
    expect(harness.subjects).toEqual([]);
    expect(harness.restarts).toEqual([]);
  });

  it("requires both answers before the engine is stopped", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    // The first dialog's take-over button, then the confirmation's accept.
    harness.answers.push(0, 0);
    wiring.announce(failureOf());

    await vi.waitFor(() => expect(harness.restarts).toEqual([HOME]));
    expect(harness.boxes).toHaveLength(2);
    expect(harness.boxes[1]?.message).toContain("4300");
    expect(harness.subjects).toHaveLength(1);
  });

  it("opens the replacement picker when that is the answer", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())] });
    const wiring = wiringOf(harness);

    // The "choose another directory" button is the second one offered.
    harness.answers.push(1);
    wiring.announce(failureOf());

    await vi.waitFor(() => expect(harness.chosen()).toBe(1));
    expect(harness.subjects).toEqual([]);
  });

  it("offers no takeover when the claim records no engine to stop", async () => {
    const harness = harnessOf({ claims: [claimOf(holderWithoutEngine())] });
    const wiring = wiringOf(harness);

    wiring.announce(failureOf());
    await vi.waitFor(() => expect(harness.boxes).toHaveLength(1));

    expect(harness.boxes[0]?.buttons).toEqual(["Choose another directory", "Cancel"]);
    expect(harness.boxes[0]?.detail).toContain(EN("error.runtimeHomeTakeOverNoEngine"));
  });
});

describe("a takeover the page confirmed", () => {
  it("stops the recorded engine and starts this window's engine in that home", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())], results: [takeoverOf("killed")] });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "take-over", home: HOME })).resolves.toEqual({
      ok: true,
      outcome: "killed",
    });
    expect(harness.subjects).toEqual([
      { hostPid: 1200, enginePid: 4300, startedAt: STARTED_AT, shell: "vscode" },
    ]);
    // A directory the page names is resolved before it is started in, so the
    // shell never starts in a spelling its own path rules do not agree with.
    expect(harness.restarts).toEqual([path.resolve(HOME)]);
  });

  it("reports an engine that was already gone as a successful takeover", async () => {
    const harness = harnessOf({
      claims: [claimOf(holderOf())],
      results: [takeoverOf("already-gone")],
    });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "take-over" })).resolves.toEqual({
      ok: true,
      outcome: "already-gone",
    });
    expect(harness.restarts).toEqual([HOME]);
  });

  it("refuses a claim that names no engine without examining a process", async () => {
    const harness = harnessOf({ claims: [claimOf(holderWithoutEngine())] });
    const wiring = wiringOf(harness);

    const answer = await wiring.homeAction({ action: "take-over" });

    expect(answer).toEqual({
      ok: false,
      code: "no-engine-pid",
      detail: EN("error.runtimeHomeTakeOverNoEngine"),
    });
    expect(harness.subjects).toEqual([]);
    expect(harness.restarts).toEqual([]);
  });

  it("refuses a claim whose engine is the host", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf({ enginePid: 1200 }))] });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "engine-pid-is-host",
    });
    expect(harness.subjects).toEqual([]);
  });

  it("answers with the reason a claim cannot be stopped", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())], results: [takeoverOf("refused")] });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "take-over" })).resolves.toEqual({
      ok: false,
      code: "identity-not-proven",
      detail: EN("error.runtimeHomeTakeOverIdentity"),
    });
    expect(harness.restarts).toEqual([]);
  });

  it("answers a kill the operating system rejected as a failure", async () => {
    const harness = harnessOf({
      claims: [claimOf(holderOf())],
      results: [takeoverOf("kill-failed")],
    });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "kill-failed",
    });
    expect(harness.restarts).toEqual([]);
  });

  it("answers a takeover whose restart failed with the catalogue sentence", async () => {
    const harness = harnessOf({
      claims: [claimOf(holderOf())],
      restart: { ok: false, failure: { kind: "start-failed", detail: "the engine exited" } },
    });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "take-over" })).resolves.toEqual({
      ok: false,
      code: "start-failed",
      detail: EN("error.runtimeHomeTakeOverStartFailed"),
    });
  });

  it("answers a home nobody holds any more", async () => {
    const harness = harnessOf({ claims: [absentClaim()] });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "no-holder",
    });
    expect(harness.restarts).toEqual([]);
  });
});

describe("the refusals in a Chinese window", () => {
  it("names every reason to refuse in Chinese", async () => {
    const noEngine = wiringOf(
      harnessOf({ claims: [claimOf(holderWithoutEngine())], locale: "zh-CN" }),
    );

    await expect(noEngine.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "no-engine-pid",
      detail: ZH("error.runtimeHomeTakeOverNoEngine"),
    });

    const hostIsEngine = wiringOf(
      harnessOf({ claims: [claimOf(holderOf({ enginePid: 1200 }))], locale: "zh-CN" }),
    );

    await expect(hostIsEngine.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "engine-pid-is-host",
      detail: ZH("error.runtimeHomeTakeOverEngineIsHost"),
    });

    const refused = wiringOf(
      harnessOf({
        claims: [claimOf(holderOf())],
        results: [takeoverOf("refused")],
        locale: "zh-CN",
      }),
    );

    await expect(refused.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "identity-not-proven",
      detail: ZH("error.runtimeHomeTakeOverIdentity"),
    });

    const killFailed = wiringOf(
      harnessOf({
        claims: [claimOf(holderOf())],
        results: [takeoverOf("kill-failed")],
        locale: "zh-CN",
      }),
    );

    await expect(killFailed.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "kill-failed",
      detail: ZH("error.runtimeHomeTakeOverKillFailed"),
    });

    const startFailed = wiringOf(
      harnessOf({
        claims: [claimOf(holderOf())],
        restart: { ok: false, failure: { kind: "start-failed", detail: "the engine exited" } },
        locale: "zh-CN",
      }),
    );

    await expect(startFailed.homeAction({ action: "take-over" })).resolves.toMatchObject({
      ok: false,
      code: "start-failed",
      detail: ZH("error.runtimeHomeTakeOverStartFailed"),
    });
  });

  it("asks the native confirmation in Chinese", async () => {
    const harness = harnessOf({ claims: [claimOf(holderOf())], locale: "zh-CN" });
    const wiring = wiringOf(harness);

    harness.answers.push(0, 0);
    wiring.announce(failureOf());

    await vi.waitFor(() => expect(harness.restarts).toEqual([HOME]));

    expect(harness.boxes).toHaveLength(2);
    expect(harness.boxes[0]?.buttons).toEqual([
      ZH("error.runtimeHomeTakeOver"),
      ZH("error.runtimeHomeChooseOther"),
      ZH("error.runtimeHomeTakeOverCancel"),
    ]);
    expect(harness.boxes[1]?.title).toBe(ZH("error.runtimeHomeTakeOverTitle"));
    expect(harness.boxes[1]?.buttons).toEqual([
      ZH("error.runtimeHomeTakeOverConfirm"),
      ZH("error.runtimeHomeTakeOverCancel"),
    ]);
  });
});

describe("a reconnect", () => {
  it("starts this window's engine in the home it names", async () => {
    const harness = harnessOf({ claims: [] });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "reconnect", home: HOME })).resolves.toEqual({
      ok: true,
      outcome: "restarted",
    });
    expect(harness.restarts).toEqual([path.resolve(HOME)]);
  });

  it("falls back to the directory this runtime would use", async () => {
    const harness = harnessOf({ claims: [] });
    const wiring = wiringOf(harness);

    await wiring.homeAction({ action: "reconnect", home: "not-absolute" });

    expect(harness.restarts).toEqual([HOME]);
  });

  it("answers the start's reason when the directory is still refused", async () => {
    const harness = harnessOf({
      claims: [],
      restart: { ok: false, failure: { kind: "home-in-use", detail: "another window holds it" } },
    });
    const wiring = wiringOf(harness);

    await expect(wiring.homeAction({ action: "reconnect" })).resolves.toEqual({
      ok: false,
      code: "start-failed",
      detail: "another window holds it",
    });
  });
});

describe("the conflict channel", () => {
  it("registers one handler and refuses a request it cannot read", async () => {
    const handlers = new Map<string, (event: unknown, request?: unknown) => Promise<unknown>>();
    const ipc: HomeConflictIpcMain = {
      handle: (channel, listener) => {
        handlers.set(channel, listener as (event: unknown, request?: unknown) => Promise<unknown>);
      },
    };
    const harness = harnessOf({ claims: [] });
    const wiring = wiringOf(harness);

    registerHomeConflictIpc(ipc, wiring);

    const handler = handlers.get(RUNTIME_HOME_ACTION_CHANNEL);
    expect(handler).toBeDefined();

    await expect(handler?.(null, {})).resolves.toEqual({
      ok: false,
      code: "no-home",
      detail: expect.stringContaining("no action"),
    });
  });

  it("answers a readable request through the host", async () => {
    const handlers = new Map<string, (event: unknown, request?: unknown) => Promise<unknown>>();
    const ipc: HomeConflictIpcMain = {
      handle: (channel, listener) => {
        handlers.set(channel, listener as (event: unknown, request?: unknown) => Promise<unknown>);
      },
    };
    const harness = harnessOf({ claims: [] });
    const wiring = wiringOf(harness);

    registerHomeConflictIpc(ipc, wiring);

    await expect(
      handlers.get(RUNTIME_HOME_ACTION_CHANNEL)?.(null, { action: "reconnect", home: HOME }),
    ).resolves.toEqual({ ok: true, outcome: "restarted" });
    expect(harness.restarts).toEqual([path.resolve(HOME)]);
  });
});

describe("the launch locale", () => {
  it("is what the native copy speaks when the wiring was handed no locale", async () => {
    // Production does not thread a locale through the controller; the launch
    // decision is recorded where it is made, and the wiring reads it. Nothing
    // else in this file may depend on that state, so the case owns it and puts
    // it back.
    chooseLocale("zh-CN", "en-US");

    try {
      const harness = harnessOf({ claims: [claimOf(holderWithoutEngine())], locale: null });
      const wiring = wiringOf(harness);

      await expect(wiring.homeAction({ action: "take-over" })).resolves.toMatchObject({
        ok: false,
        code: "no-engine-pid",
        detail: ZH("error.runtimeHomeTakeOverNoEngine"),
      });
    } finally {
      chooseLocale(null, "en-US");
    }
  });
});
