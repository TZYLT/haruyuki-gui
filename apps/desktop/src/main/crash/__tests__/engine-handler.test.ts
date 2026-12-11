/**
 * The engine-crash path: a takeover is not a crash.
 *
 * An engine that reached ready and then ended has two possible stories. These
 * cases pin the one this route added: when the claim on the served home names
 * another host, the window is shown the conflict page instead of the crash route,
 * and when it names this host -- or cannot be read -- the crash page is drawn as
 * before.
 */

import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";

import type { HomeLockHolder, HomeLockInspection } from "@haruyuki/core";

import type { CrashRecord } from "../records.js";
import { createEngineCrashHandler } from "../engine-handler.js";
import {
  claimNamesAnotherHost,
  installServedHomeClaim,
  takenOverVerdictOf,
  type ServedHomeClaim,
} from "../takeover-claim.js";

const HOME = "C:\\Users\\Example\\Haruyuki";
const OWN_PID = 1200;
const OTHER_PID = 4400;

/** The claim under test; every field can be replaced per case. */
function holderOf(overrides: Partial<HomeLockHolder> = {}): HomeLockHolder {
  return {
    pid: OTHER_PID,
    hostPid: OTHER_PID,
    enginePid: 4300,
    engineExePath: "C:\\apps\\engine\\node.exe",
    engineStartedAt: 1_760_000_000_000,
    shell: "desktop",
    startedAt: 1_759_999_999_000,
    heartbeatAt: 1_760_000_030_000,
    alive: true,
    stale: false,
    legacy: false,
    ...overrides,
  };
}

/** One claim read, present unless `holder` is `null`. */
function claimOf(holder: HomeLockHolder | null): ServedHomeClaim {
  const inspection: HomeLockInspection = {
    home: HOME,
    present: holder !== null,
    holder,
    stale: holder?.stale ?? false,
  };

  return { home: HOME, inspection };
}

/** One engine crash record. */
function crashRecord(): CrashRecord {
  return {
    schemaVersion: 1,
    at: "2026-01-02T03:04:05.000Z",
    kind: "engine",
    code: "ENGINE_CRASHED",
    app: {
      version: "1.0.0",
      electron: "40.0.0",
      node: "22.0.0",
      platform: "win32",
      arch: "x64",
    },
    engine: {
      exitCode: 1,
      signal: null,
      engineVersion: "1.0.0",
      protocolVersion: 1,
      watchdog: "active",
    },
  };
}

/**
 * The slice of `BrowserWindow` the crash path uses.
 *
 * `loadURL` is the observable: it is how the crash route is reached, so a
 * takeover must leave it untouched.
 */
function fakeWindow(): BrowserWindow & { readonly loadURL: ReturnType<typeof vi.fn> } {
  const loadURL = vi.fn(() => Promise.resolve());

  return {
    isDestroyed: () => false,
    webContents: {
      getURL: () => "app://shell/?locale=en",
      isLoading: () => false,
      send: vi.fn(),
    },
    loadURL,
  } as unknown as BrowserWindow & { readonly loadURL: ReturnType<typeof vi.fn> };
}

/** Build the callback over the fake window and a recorded log. */
function handlerWith(options: {
  readonly window?: BrowserWindow;
  readonly claimOf?: () => Promise<ServedHomeClaim | null>;
  /** Keeps the production publisher instead of recording the takeover. */
  readonly publishToWindow?: boolean;
}): {
  readonly handle: (record: CrashRecord) => void;
  readonly window: BrowserWindow & { readonly loadURL: ReturnType<typeof vi.fn> };
  readonly log: ReturnType<typeof vi.fn>;
  readonly records: CrashRecord[];
  readonly takenOver: { home: string; hostPid: number }[];
} {
  const window = (options.window ?? fakeWindow()) as BrowserWindow & {
    readonly loadURL: ReturnType<typeof vi.fn>;
  };
  const log = vi.fn();
  const records: CrashRecord[] = [];
  const takenOver: { home: string; hostPid: number }[] = [];

  const handle = createEngineCrashHandler({
    setLastCrash: (record) => {
      records.push(record);
    },
    getWindow: () => window,
    log,
    ownHostPid: OWN_PID,
    ...(options.claimOf === undefined ? {} : { claimOf: options.claimOf }),
    ...(options.publishToWindow === true
      ? {}
      : {
          onTakenOver: (verdict) => {
            takenOver.push({ home: verdict.home, hostPid: verdict.holder.hostPid });
          },
        }),
  });

  return { handle, window, log, records, takenOver };
}

/** Let the callback's async tail run before a case asserts. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}

describe("claimNamesAnotherHost", () => {
  it("is a takeover only for a present claim naming a different host", () => {
    expect(claimNamesAnotherHost(holderOf(), OWN_PID)).toBe(true);
    expect(claimNamesAnotherHost(holderOf({ hostPid: OWN_PID, pid: OWN_PID }), OWN_PID)).toBe(
      false,
    );
    expect(claimNamesAnotherHost(null, OWN_PID)).toBe(false);
  });
});

describe("takenOverVerdictOf", () => {
  it("names the home and the holder another process left", () => {
    expect(takenOverVerdictOf(claimOf(holderOf()), OWN_PID)).toEqual({
      home: HOME,
      holder: holderOf(),
    });
  });

  it("keeps the crash story when the claim is this window's own", () => {
    const own = claimOf(holderOf({ hostPid: OWN_PID, pid: OWN_PID }));

    expect(takenOverVerdictOf(own, OWN_PID)).toBeNull();
  });

  it("keeps the crash story when there is no claim at all", () => {
    expect(takenOverVerdictOf(null, OWN_PID)).toBeNull();
  });
});

describe("createEngineCrashHandler", () => {
  it("shows the conflict instead of the crash page when another host took the home", async () => {
    const run = handlerWith({ claimOf: () => Promise.resolve(claimOf(holderOf())) });

    run.handle(crashRecord());
    await settle();

    expect(run.takenOver).toEqual([{ home: HOME, hostPid: OTHER_PID }]);
    // The crash route was never loaded: the conflict is the first page the
    // window sees, not a redirect after the wrong one.
    expect(run.window.loadURL).not.toHaveBeenCalled();
    // The record is still kept: the ending happened, whatever it meant.
    expect(run.records).toHaveLength(1);
    expect(run.log).toHaveBeenCalledWith("supervision.home.taken-over", {
      home: HOME,
      hostPid: OTHER_PID,
      enginePid: 4300,
    });
  });

  it("draws the crash page when the claim is this window's own", async () => {
    const run = handlerWith({
      claimOf: () => Promise.resolve(claimOf(holderOf({ hostPid: OWN_PID, pid: OWN_PID }))),
    });

    run.handle(crashRecord());
    await settle();

    expect(run.takenOver).toEqual([]);
    expect(run.window.loadURL).toHaveBeenCalledTimes(1);

    const [url] = run.window.loadURL.mock.calls[0] as [string];
    expect(url).toContain("crash=engine");
  });

  it("draws the crash page when the claim cannot be read", async () => {
    const run = handlerWith({ claimOf: () => Promise.reject(new Error("lock unreadable")) });

    run.handle(crashRecord());
    await settle();

    expect(run.takenOver).toEqual([]);
    expect(run.window.loadURL).toHaveBeenCalledTimes(1);
  });

  it("reads the claim source the conflict half installed when none is injected", async () => {
    const uninstall = installServedHomeClaim(() => Promise.resolve(claimOf(holderOf())));

    try {
      const run = handlerWith({});

      run.handle(crashRecord());
      await settle();

      expect(run.takenOver).toEqual([{ home: HOME, hostPid: OTHER_PID }]);
      expect(run.window.loadURL).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
  });

  it("publishes the conflict failure to the window when no publisher is injected", async () => {
    const run = handlerWith({
      claimOf: () => Promise.resolve(claimOf(holderOf())),
      publishToWindow: true,
    });

    run.handle(crashRecord());
    await settle();

    // The default publisher sends on the runtime's failure channel; the fake
    // window's `webContents.send` is where that lands.
    const send = run.window.webContents.send as unknown as ReturnType<typeof vi.fn>;
    expect(send).toHaveBeenCalledTimes(1);

    const [channel, failure] = send.mock.calls[0] as [string, Record<string, unknown>];
    expect(channel).toBe("bridge:control.runtime.failed");
    expect(failure["kind"]).toBe("home-taken-over");
    expect(failure["homeDir"]).toBe(HOME);
    expect(failure["holder"]).toMatchObject({ hostPid: OTHER_PID, enginePid: 4300 });
  });
});
