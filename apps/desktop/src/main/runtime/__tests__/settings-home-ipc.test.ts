/**
 * The engine-home IPC behind the settings page.
 *
 * Three properties are pinned here, in the order the product depends on them:
 *
 * 1. Discovery and the native chooser never activate a directory. A pick that
 *    restarted the engine would be a confirmation the user never made, so the
 *    tests assert that the transaction's start and remember seams are untouched
 *    by both read-only channels.
 * 2. Confirmation runs the existing start-then-persist transaction. The cases
 *    drive the real `HomeSettings` with narrow fakes; the failed start and the
 *    failed save both have to end with the previous engine restored, and the
 *    reply has to say whether that restore worked.
 * 3. The payloads are decoded strictly. A relative path, a missing path or a
 *    non-object request is refused before the transaction is reached, because
 *    the renderer's payload crossed a process boundary.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { HomeObservation, HomeProbe } from "@haruyuki/core";

import {
  CHANNEL_ALLOWLIST,
  HOME_SETTINGS_CHANNELS,
  type HomeConfirmReply,
} from "../../../shared/bridge.js";
import type { RuntimeFailureKind } from "../../../shared/runtime.js";
import { HomeSettings, type HomeRestoreOutcome, type HomeStartOutcome } from "../home-settings.js";
import {
  HOME_BAD_REQUEST,
  HOME_UNTRUSTED_SENDER,
  homeConfirmReply,
  readHomeConfirmRequest,
  registerHomeSettingsIpc,
  type HomeSettingsIpcMain,
} from "../settings-home-ipc.js";
import { readRuntimeState } from "../state.js";

/** Every fixture root a case created, removed after the case ends. */
const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "haruyuki-home-ipc-"));
  roots.push(root);

  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** One registered handler, as Electron's `ipcMain` stores it. */
type Handler = (event: unknown, request?: unknown) => Promise<unknown> | unknown;

/** The sender this suite's handlers accept unless a case says otherwise. */
const TRUSTED_SENDER = { id: "trusted-window" };

/** An `ipcMain` that records handlers and invokes them the way a renderer does. */
class FakeIpc implements HomeSettingsIpcMain {
  readonly handlers = new Map<string, Handler>();

  handle(channel: string, listener: Handler): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  async invoke(
    channel: string,
    request?: unknown,
    sender: unknown = TRUSTED_SENDER,
  ): Promise<unknown> {
    const handler = this.handlers.get(channel);

    if (handler === undefined) throw new Error(`no handler for ${channel}`);

    return handler({ sender }, request);
  }
}

/** A candidate the discovery model may adopt. */
function readyObservation(): HomeObservation {
  return { entry: "directory", accessible: true, recognisable: true, claimed: false };
}

/** A probe backed by a path-to-answer table; an unlisted path is a test bug. */
function probeOf(answers: Readonly<Record<string, HomeObservation>>): HomeProbe {
  return (home) => {
    const answer = answers[home];

    if (answer === undefined) throw new Error(`the test did not describe ${home}`);

    return answer;
  };
}

/** What one test needs from the transaction, with the seams it can inspect. */
interface Harness {
  readonly ipc: FakeIpc;
  readonly service: HomeSettings;
  readonly start: ReturnType<typeof vi.fn>;
  readonly restore: ReturnType<typeof vi.fn>;
  readonly remember: ReturnType<typeof vi.fn>;
  readonly attempts: string[];
  readonly current: () => string | undefined;
}

/**
 * Build the real transaction over fake start/restore seams.
 *
 * `refused` is the one home whose trial start fails; every other home starts.
 * The reply's recovery claims are only meaningful if the restore seam recorded
 * the previous directory, so the fake answers with that record.
 */
function harnessOf(options: {
  readonly statePath: string;
  readonly defaultHome: string;
  readonly current: string;
  readonly probe: HomeProbe;
  readonly refused?: string;
  readonly closed?: () => boolean;
  readonly restoreFails?: boolean;
}): Harness {
  let explicit: string | undefined = options.current;
  const attempts: string[] = [];
  const start = vi.fn(async (home: string): Promise<HomeStartOutcome> => {
    attempts.push(home);

    return home === options.refused
      ? { ok: false, failure: { kind: "start-failed", detail: "the candidate did not start" } }
      : { ok: true };
  });
  const restore = vi.fn(async (home: string): Promise<HomeRestoreOutcome> => {
    attempts.push(home);

    return options.restoreFails === true
      ? { ok: false, detail: "the previous engine would not start" }
      : { ok: true, state: "restored" };
  });
  const remember = vi.fn((home: string | undefined) => {
    explicit = home;
  });
  const service = new HomeSettings({
    statePath: options.statePath,
    defaultHome: options.defaultHome,
    explicit: () => explicit,
    remember,
    start,
    restore,
    closed: options.closed ?? (() => false),
    probe: options.probe,
    environment: {},
    // The terminal home the model resolves is `<osHomeDir>/.haruyuki`, and the
    // fixture puts the active home one level below the standard one.
    osHomeDir: path.dirname(options.defaultHome),
    caseInsensitivePaths: false,
  });

  return {
    ipc: new FakeIpc(),
    service,
    start,
    restore,
    remember,
    attempts,
    current: () => explicit,
  };
}

/** Register the channels over one harness and a chooser the test owns. */
function register(
  harness: Harness,
  chooseDirectory: () => Promise<string | null> = async () => null,
): FakeIpc {
  registerHomeSettingsIpc({
    ipc: harness.ipc,
    homes: harness.service,
    chooseDirectory,
    isTrustedSender: (sender) => sender === TRUSTED_SENDER,
  });

  return harness.ipc;
}

/** The three paths a normal discovery case uses. */
interface Paths {
  readonly root: string;
  readonly current: string;
  readonly standard: string;
  readonly picked: string;
}

async function pathsOf(): Promise<Paths> {
  const root = await makeRoot();

  return {
    root,
    current: path.join(root, "desktop-home"),
    standard: path.join(root, ".haruyuki"),
    picked: path.join(root, "picked-home"),
  };
}

/** A probe that answers `ready` for all three standard fixture paths. */
function readyProbe(paths: Paths): HomeProbe {
  return probeOf({
    [paths.current]: readyObservation(),
    [paths.standard]: readyObservation(),
    [paths.picked]: readyObservation(),
  });
}

describe("registering the home channels", () => {
  it("refuses every verb when the sender is not this window", async () => {
    const ipc = new FakeIpc();
    const discover = vi.fn(async () => ({
      current: { path: "/h", status: "ready" as const },
      standard: null,
      picked: null,
    }));
    const adopt = vi.fn(async () => ({
      ok: false as const,
      reason: "closed" as const,
      home: "/h",
    }));
    const chooseDirectory = vi.fn(async () => null);

    registerHomeSettingsIpc({
      ipc,
      homes: { discover, adopt },
      chooseDirectory,
      isTrustedSender: (sender) => sender === TRUSTED_SENDER,
    });

    const other = { id: "other-window" };

    await expect(ipc.invoke(HOME_SETTINGS_CHANNELS.discover, undefined, other)).resolves.toEqual({
      ok: false,
      reason: "bad-request",
      detail: HOME_UNTRUSTED_SENDER,
    });
    await expect(ipc.invoke(HOME_SETTINGS_CHANNELS.pick, undefined, other)).resolves.toEqual({
      ok: false,
      canceled: false,
      detail: HOME_UNTRUSTED_SENDER,
    });
    await expect(
      ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, { path: "/h" }, other),
    ).resolves.toEqual({
      ok: false,
      reason: "bad-request",
      home: null,
      detail: HOME_UNTRUSTED_SENDER,
    });

    expect(discover).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
    expect(chooseDirectory).not.toHaveBeenCalled();
  });

  it("registers exactly the three documented channels and allowlists them", () => {
    const ipc = new FakeIpc();

    registerHomeSettingsIpc({
      ipc,
      homes: {
        discover: async () => ({
          current: { path: "/h", status: "ready" },
          standard: null,
          picked: null,
        }),
        adopt: async () => ({ ok: false, reason: "closed", home: "/h" }),
      },
      chooseDirectory: async () => null,
      isTrustedSender: (sender) => sender === TRUSTED_SENDER,
    });

    expect([...ipc.handlers.keys()]).toEqual([
      HOME_SETTINGS_CHANNELS.discover,
      HOME_SETTINGS_CHANNELS.pick,
      HOME_SETTINGS_CHANNELS.confirm,
    ]);

    for (const channel of Object.values(HOME_SETTINGS_CHANNELS)) {
      expect(CHANNEL_ALLOWLIST).toContain(channel);
    }
  });
});

describe("decoding requests", () => {
  it("requires an absolute confirmation path", () => {
    expect(readHomeConfirmRequest({ path: "D:/homes/one" })).toEqual({ path: "D:/homes/one" });
    expect(readHomeConfirmRequest(undefined)).toBeNull();
    expect(readHomeConfirmRequest({})).toBeNull();
    expect(readHomeConfirmRequest({ path: "" })).toBeNull();
    expect(readHomeConfirmRequest({ path: "relative/home" })).toBeNull();
    expect(readHomeConfirmRequest({ path: 3 })).toBeNull();
    expect(readHomeConfirmRequest("D:/homes/one")).toBeNull();
  });
});

describe("discovering without activating", () => {
  it("returns the current and standard candidates and starts nothing", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const ipc = register(harness);

    const reply = await ipc.invoke(HOME_SETTINGS_CHANNELS.discover);

    expect(reply).toMatchObject({
      ok: true,
      discovery: {
        current: { path: paths.current, status: "ready" },
        standard: { path: paths.standard, status: "ready", adoptable: true },
        picked: null,
      },
    });
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.remember).not.toHaveBeenCalled();
  });

  it("offers the natively picked directory without enabling it", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const ipc = register(harness, async () => paths.picked);

    await ipc.invoke(HOME_SETTINGS_CHANNELS.pick);

    const reply = await ipc.invoke(HOME_SETTINGS_CHANNELS.discover);

    expect(reply).toMatchObject({
      ok: true,
      discovery: {
        picked: { path: paths.picked, origin: "picked", status: "ready", adoptable: true },
      },
    });
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.remember).not.toHaveBeenCalled();
    expect(harness.current()).toBe(paths.current);
  });

  it("refuses a renderer-supplied picked directory before reading anything", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const discover = vi.spyOn(harness.service, "discover");
    const ipc = register(harness);

    await expect(
      ipc.invoke(HOME_SETTINGS_CHANNELS.discover, { pickedHome: paths.picked }),
    ).resolves.toEqual({ ok: false, reason: "bad-request", detail: HOME_BAD_REQUEST });
    expect(discover).not.toHaveBeenCalled();
  });

  it("reports a probe failure as a read failure", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: () => {
        throw new Error("the directory listing was refused");
      },
    });
    const ipc = register(harness);

    await expect(ipc.invoke(HOME_SETTINGS_CHANNELS.discover)).resolves.toEqual({
      ok: false,
      reason: "read-failed",
      detail: "the directory listing was refused",
    });
  });
});

describe("choosing a directory without activating", () => {
  it("returns the path the native chooser answered", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const chooseDirectory = vi.fn(async () => paths.picked);
    const ipc = register(harness, chooseDirectory);

    await expect(ipc.invoke(HOME_SETTINGS_CHANNELS.pick)).resolves.toEqual({
      ok: true,
      path: paths.picked,
    });
    expect(chooseDirectory).toHaveBeenCalledOnce();
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.remember).not.toHaveBeenCalled();
  });

  it("refuses a pick payload without opening the native dialog", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const chooseDirectory = vi.fn(async () => paths.picked);
    const ipc = register(harness, chooseDirectory);

    await expect(ipc.invoke(HOME_SETTINGS_CHANNELS.pick, { path: paths.picked })).resolves.toEqual({
      ok: false,
      canceled: false,
      detail: HOME_BAD_REQUEST,
    });
    expect(chooseDirectory).not.toHaveBeenCalled();
  });

  it("reports a dismissed dialog as a cancellation, not a failure", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const ipc = register(harness, async () => null);

    await expect(ipc.invoke(HOME_SETTINGS_CHANNELS.pick)).resolves.toEqual({
      ok: false,
      canceled: true,
    });
  });

  it("turns a chooser crash and a relative answer into values", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const log = vi.fn();
    registerHomeSettingsIpc({
      ipc: harness.ipc,
      homes: harness.service,
      chooseDirectory: async () => {
        throw new Error("the dialog is unavailable");
      },
      isTrustedSender: (sender) => sender === TRUSTED_SENDER,
      onLog: log,
    });

    await expect(harness.ipc.invoke(HOME_SETTINGS_CHANNELS.pick)).resolves.toEqual({
      ok: false,
      canceled: false,
      detail: "the dialog is unavailable",
    });

    registerHomeSettingsIpc({
      ipc: harness.ipc,
      homes: harness.service,
      chooseDirectory: async () => "relative/home",
      isTrustedSender: (sender) => sender === TRUSTED_SENDER,
      onLog: log,
    });

    await expect(harness.ipc.invoke(HOME_SETTINGS_CHANNELS.pick)).resolves.toMatchObject({
      ok: false,
      canceled: false,
    });
    expect(log).toHaveBeenCalledWith("runtime.home.pick", {
      detail: "the chooser returned a relative path",
    });
  });
});

describe("confirming a candidate", () => {
  it("refuses a confirmation the picker never offered", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const ipc = register(harness, async () => paths.picked);

    // The path is absolute and usable, but selecting it did not offer it.
    const picked = await ipc.invoke(HOME_SETTINGS_CHANNELS.pick);

    expect(picked).toMatchObject({ ok: true, path: paths.picked });

    const reply = await ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, { path: paths.picked });

    expect(reply).toMatchObject({
      ok: false,
      reason: "refused",
      refusal: "not-offered",
      home: paths.current,
    });
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.remember).not.toHaveBeenCalled();
  });

  it("refuses a path discovery did not offer and never starts it", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const ipc = register(harness);

    await ipc.invoke(HOME_SETTINGS_CHANNELS.discover);

    const stranger = path.join(paths.root, "stranger");

    await expect(
      ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, { path: stranger }),
    ).resolves.toMatchObject({ ok: false, reason: "refused", refusal: "not-offered" });
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("adopts an offered candidate after an explicit confirm and persists it", async () => {
    const paths = await pathsOf();
    const statePath = path.join(paths.root, "runtime-state.json");
    const harness = harnessOf({
      statePath,
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const ipc = register(harness, async () => paths.picked);

    await ipc.invoke(HOME_SETTINGS_CHANNELS.pick);
    await ipc.invoke(HOME_SETTINGS_CHANNELS.discover);

    await expect(
      ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, { path: paths.picked }),
    ).resolves.toEqual({ ok: true, home: paths.picked });

    expect(harness.attempts).toEqual([paths.picked]);
    expect(harness.remember).toHaveBeenCalledWith(paths.picked);
    expect(harness.current()).toBe(paths.picked);
    await expect(readRuntimeState(statePath)).resolves.toMatchObject({
      state: { engineHomeDir: paths.picked },
    });
  });

  it("restores the previous runtime when the candidate fails to start", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
      refused: paths.picked,
    });
    const ipc = register(harness, async () => paths.picked);

    await ipc.invoke(HOME_SETTINGS_CHANNELS.pick);
    await ipc.invoke(HOME_SETTINGS_CHANNELS.discover);

    const reply = (await ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, {
      path: paths.picked,
    })) as HomeConfirmReply;

    expect(reply).toMatchObject({
      ok: false,
      reason: "start-failed",
      home: paths.current,
      restored: "restored",
    });
    expect(reply.ok === false ? reply.detail : "").toContain("the candidate did not start");
    expect(reply.ok === false ? reply.detail : "").toContain("The previous engine was restored.");
    expect(harness.attempts).toEqual([paths.picked, paths.current]);
    expect(harness.current()).toBe(paths.current);
  });

  it("reports a failed restore instead of claiming the old home is usable", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
      refused: paths.picked,
      restoreFails: true,
    });
    const ipc = register(harness, async () => paths.picked);

    await ipc.invoke(HOME_SETTINGS_CHANNELS.pick);
    await ipc.invoke(HOME_SETTINGS_CHANNELS.discover);

    const reply = (await ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, {
      path: paths.picked,
    })) as HomeConfirmReply;

    expect(reply).toMatchObject({
      ok: false,
      reason: "start-failed",
      restored: "failed",
      restoreDetail: "the previous engine would not start",
    });
    expect(reply.ok === false ? reply.detail : "").toContain(
      "The previous engine could not be restored",
    );
  });

  it("refuses a malformed confirmation before the transaction is reached", async () => {
    const paths = await pathsOf();
    const harness = harnessOf({
      statePath: path.join(paths.root, "runtime-state.json"),
      defaultHome: paths.current,
      current: paths.current,
      probe: readyProbe(paths),
    });
    const adopt = vi.spyOn(harness.service, "adopt");
    const ipc = register(harness);

    for (const payload of [undefined, {}, { path: "" }, { path: "relative/home" }, { path: 3 }]) {
      await expect(ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, payload)).resolves.toEqual({
        ok: false,
        reason: "bad-request",
        home: null,
        detail: HOME_BAD_REQUEST,
      });
    }

    expect(adopt).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("turns a thrown transaction into a reply rather than a rejected invoke", async () => {
    const paths = await pathsOf();
    const ipc = new FakeIpc();

    registerHomeSettingsIpc({
      ipc,
      homes: {
        discover: async () => ({
          current: { path: paths.current, status: "ready" },
          standard: null,
          picked: null,
        }),
        adopt: async () => {
          throw new Error("the home transaction crashed");
        },
      },
      chooseDirectory: async () => null,
      isTrustedSender: (sender) => sender === TRUSTED_SENDER,
    });

    await expect(
      ipc.invoke(HOME_SETTINGS_CHANNELS.confirm, { path: paths.current }),
    ).resolves.toEqual({
      ok: false,
      reason: "request-failed",
      home: null,
      detail: "the home transaction crashed",
    });
  });
});

describe("mapping transaction results", () => {
  it("keeps the runtime failure kind and the restore state in the reply", () => {
    const kind: RuntimeFailureKind = "start-failed";

    expect(
      homeConfirmReply({
        ok: false,
        reason: "save-failed",
        home: "D:/previous",
        detail: "the state write was refused",
        restored: "restored",
      }),
    ).toEqual({
      ok: false,
      reason: "save-failed",
      home: "D:/previous",
      detail:
        "The chosen home started but could not be saved: the state write was refused The previous engine was restored.",
      failureKind: kind,
      restored: "restored",
    });
  });
});
