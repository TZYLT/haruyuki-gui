/**
 * The autostart composition: the route over a lazily built host, and the reading
 * of a real `schtasks` stream.
 *
 * The host factory is injected, so no case reaches Electron, `schtasks` or a
 * machine. What is asserted for the route is the laziness (no host is built until
 * a page asks), the one-host-per-process rule, and the fact that a failed build is
 * not remembered. The reading cases go through the real composition entry with an
 * injected process call: the payload is the UTF-16LE stream `schtasks` writes
 * (bytes built by Node from the document, never a string that was never encoded),
 * and the account, the launcher path and the user-data directory all carry a
 * non-ASCII letter.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createAutostartIdentity,
  createScheduledTaskRunner,
  readAutostartStatus,
  type AutostartIdentity,
  type AutostartRunner,
  type SchtasksSpawn,
} from "@haruyuki/core/supervision";

import {
  AUTOSTART_RUN_CHANNEL,
  decodeAutostartRunReply,
} from "../../../shared/channels/autostart.js";
import type { AutostartHost, AutostartView } from "../../supervision/autostart-host.js";
import type { AutostartIpcMain } from "../autostart-ipc.js";
import { createDesktopAutostartHost, registerAutostartWiring } from "../autostart-wiring.js";
import {
  installDraftHomeRuntime,
  noteDraftHomeReady,
  resetDraftHomeRuntime,
} from "../draft-home-runtime.js";

/** A recording `ipcMain` holding one handler. */
class FakeIpc implements AutostartIpcMain {
  readonly handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
  readonly removed: string[] = [];

  handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.removed.push(channel);
    this.handlers.delete(channel);
  }

  invoke(payload?: unknown): unknown {
    const handler = this.handlers.get(AUTOSTART_RUN_CHANNEL);

    if (handler === undefined) throw new Error(`no handler for ${AUTOSTART_RUN_CHANNEL}`);

    return handler({}, payload);
  }
}

/** A host built by a factory in these cases. */
function fakeHost(): AutostartHost {
  return {
    readAutostartState: vi.fn(async (): Promise<AutostartView> => ({
      enabled: true,
      home: "C:\\home",
      supported: true,
    })),
    setAutostart: vi.fn(async (enabled: boolean): Promise<AutostartView> => ({
      enabled,
      home: "C:\\home",
      supported: true,
    })),
  };
}

describe("registerAutostartWiring", () => {
  it("mounts the route without building a host", () => {
    const ipc = new FakeIpc();
    const hostFactory = vi.fn(async () => fakeHost());

    registerAutostartWiring(ipc, { hostFactory });

    expect([...ipc.handlers.keys()]).toEqual([AUTOSTART_RUN_CHANNEL]);
    expect(hostFactory).not.toHaveBeenCalled();
  });

  it("builds one host on the first request and reuses it", async () => {
    const ipc = new FakeIpc();
    const host = fakeHost();
    const hostFactory = vi.fn(async () => host);

    registerAutostartWiring(ipc, { hostFactory });

    const read = decodeAutostartRunReply(await ipc.invoke({ operation: "read" }));

    expect(read?.ok).toBe(true);
    expect(hostFactory).toHaveBeenCalledTimes(1);

    await ipc.invoke({ operation: "set", enabled: false });

    expect(hostFactory).toHaveBeenCalledTimes(1);
    expect(host.readAutostartState).toHaveBeenCalledTimes(1);
    expect(host.setAutostart).toHaveBeenCalledWith(false);
  });

  it("forwards a supported reading the page can draw", async () => {
    const ipc = new FakeIpc();

    registerAutostartWiring(ipc, { hostFactory: async () => fakeHost() });

    expect(await ipc.invoke({ operation: "read" })).toEqual({
      ok: true,
      operation: "read",
      reading: { enabled: true, home: "C:\\home", supported: true },
    });
  });

  it("removes the route on dispose, and nothing twice", () => {
    const ipc = new FakeIpc();
    const dispose = registerAutostartWiring(ipc, {
      hostFactory: async () => fakeHost(),
      timeoutMs: 5,
    });

    dispose();
    dispose();

    expect(ipc.removed).toEqual([AUTOSTART_RUN_CHANNEL]);
  });

  it("quotes a factory that could not build the host, then retries", async () => {
    const ipc = new FakeIpc();
    const host = fakeHost();
    const hostFactory = vi
      .fn<() => Promise<AutostartHost>>()
      .mockRejectedValueOnce(new Error("Electron was not available"))
      .mockResolvedValue(host);

    registerAutostartWiring(ipc, { hostFactory });

    expect(await ipc.invoke({ operation: "read" })).toEqual({
      ok: false,
      code: "refused",
      detail: "Electron was not available",
    });

    const retry = decodeAutostartRunReply(await ipc.invoke({ operation: "read" }));

    expect(retry?.ok).toBe(true);
    expect(hostFactory).toHaveBeenCalledTimes(2);
  });

  it("answers a host-call budget the caller shortened", async () => {
    const ipc = new FakeIpc();
    const stuck: AutostartHost = {
      readAutostartState: () => new Promise<AutostartView>(() => undefined),
      setAutostart: () => new Promise<AutostartView>(() => undefined),
    };

    registerAutostartWiring(ipc, { hostFactory: async () => stuck, timeoutMs: 5 });

    expect(await ipc.invoke({ operation: "read" })).toEqual({
      ok: false,
      code: "timeout",
      detail: expect.stringContaining("5 ms"),
    });
  });
});

// ── The scheduled-task stream ──────────────────────────────────────

/** Temp roots created by these cases, removed after each test. */
const roots: string[] = [];

/**
 * The account the payload stores: a domain-qualified name ending in an accented
 * letter, escaped so this source file stays ASCII.
 */
const ACCOUNT = "WINSRV\\Zo\u00EB";

/** The user-data directory every reading case is about; its letter is non-ASCII. */
const ACCENT = "Zo\u00EB";

/** A whole `/Query /XML` answer in the shape `schtasks` writes. */
function taskPayload(userId: string, launcherPath: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    `<Principals><Principal id="Author"><UserId>${userId}</UserId>`,
    "<LogonType>InteractiveToken</LogonType>",
    "<RunLevel>LeastPrivilege</RunLevel></Principal></Principals>",
    "<Triggers><TimeTrigger><Repetition><Interval>PT1M</Interval><Duration>P1D</Duration>",
    "<StopAtDurationEnd>false</StopAtDurationEnd></Repetition>",
    "<StartBoundary>2026-01-05T09:00:00</StartBoundary><Enabled>true</Enabled>",
    "</TimeTrigger></Triggers>",
    "<Settings><Enabled>true</Enabled></Settings>",
    '<Actions Context="Author"><Exec>',
    "<Command>C:\\Windows\\System32\\wscript.exe</Command>",
    `<Arguments>&quot;${launcherPath}&quot;</Arguments>`,
    "</Exec></Actions></Task>",
  ].join("");
}

/** The stream the tool writes: UTF-16LE behind its byte-order mark. */
function schtasksStream(xml: string): Uint8Array {
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]));
}

/** The miss `schtasks` reports for a task name that does not exist. */
const NOT_FOUND = "ERROR: The system cannot find the file specified.";

/** A spawn that answers this home's query and reports the fixed name as absent. */
function spawnAnswering(taskName: string, bytes: Uint8Array): SchtasksSpawn {
  return (_command, args) =>
    args.includes(taskName)
      ? { status: 0, stdout: bytes, stderr: new Uint8Array(0) }
      : { status: 1, stdout: new Uint8Array(0), stderr: Buffer.from(NOT_FOUND, "utf8") };
}

/**
 * The boundary as it was: the same bytes, decoded as UTF-8 because the process
 * call asked for UTF-8. This is what the runner did before the shared decode.
 */
function legacyRunner(taskName: string, bytes: Uint8Array): AutostartRunner {
  const answer = spawnAnswering(taskName, bytes);

  return (args) => {
    const result = answer("schtasks.exe", [...args], { windowsHide: true });

    return {
      code: result.status ?? -1,
      stdout: Buffer.from(result.stdout ?? new Uint8Array(0)).toString("utf8"),
      stderr: Buffer.from(result.stderr ?? new Uint8Array(0)).toString("utf8"),
    };
  };
}

/** This shell's own machine facts: a home published from an accented user-data root. */
interface AccentedShell {
  readonly userDataDir: string;
  readonly home: string;
  readonly identity: AutostartIdentity;
}

/** Install the draft-home cell over a throwaway root with an accented segment. */
function shellWithAccentedUserData(): AccentedShell {
  const root = mkdtempSync(join(tmpdir(), "autostart-encoding-"));

  roots.push(root);

  const userDataDir = join(root, ACCENT);
  const home = join(root, "engine-home");

  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(home, { recursive: true });

  installDraftHomeRuntime(
    {
      userData: userDataDir,
      window: { webContents: {} } as unknown as BrowserWindow,
      onLog: () => undefined,
    },
    () => ({ phase: "starting", appVersion: "test" }),
  );
  noteDraftHomeReady(home);

  return {
    userDataDir,
    home,
    identity: createAutostartIdentity({
      home,
      userDataDir,
      resolveRealPath: (path) => realpathSync.native(path),
    }),
  };
}

/** The real composition, over one injected runner. */
function hostOver(shell: AccentedShell, runner: AutostartRunner): AutostartHost {
  return createDesktopAutostartHost({
    runner,
    writeLauncher: () => undefined,
    platform: "win32",
    userDataDir: shell.userDataDir,
    resolveRealPath: (path) => realpathSync.native(path),
    electronExecutable: "C:\\Program Files\\Haruyuki\\Haruyuki.exe",
    engineEntry: "C:\\Program Files\\Haruyuki\\resources\\app.asar\\engine\\haruyuki.js",
  });
}

afterEach(() => {
  resetDraftHomeRuntime();
  while (roots.length > 0) {
    rmSync(roots.pop() as string, { recursive: true, force: true });
  }
});

describe("reading a real UTF-16 payload with a non-ASCII account", () => {
  it("states the accented account, the minute repetition and the enabled switch", async () => {
    const shell = shellWithAccentedUserData();
    const bytes = schtasksStream(taskPayload(ACCOUNT, shell.identity.launcherPath));
    const runner = createScheduledTaskRunner(spawnAnswering(shell.identity.taskName, bytes));

    const status = await readAutostartStatus(
      { run: runner, writeLauncher: () => undefined },
      shell.identity,
    );

    expect(status.state).toBe("registered");
    expect(status.owned).toBe(true);
    expect(status.registration?.principal.runAs).toBe(ACCOUNT);
    expect(status.registration?.trigger?.repetition?.interval).toBe("PT1M");
    expect(status.registration?.definitionEnabled).toBe(true);
    expect(status.registration?.summary).toContain(ACCOUNT);
    expect(status.registration?.summary).toContain("PT1M");
    expect(status.registration?.summary).toContain("The task definition is enabled.");
  });

  it("answers the settings page with that reading, not a guess", async () => {
    const shell = shellWithAccentedUserData();
    const bytes = schtasksStream(taskPayload(ACCOUNT, shell.identity.launcherPath));
    const runner = createScheduledTaskRunner(spawnAnswering(shell.identity.taskName, bytes));

    expect(await hostOver(shell, runner).readAutostartState()).toEqual({
      enabled: true,
      home: realpathSync.native(shell.home),
      supported: true,
      state: "registered",
      reason: expect.stringContaining(ACCOUNT),
    });
  });

  it("read the same bytes as stale with the previous UTF-8 decoding", async () => {
    const shell = shellWithAccentedUserData();
    const bytes = schtasksStream(taskPayload(ACCOUNT, shell.identity.launcherPath));

    const view = await hostOver(
      shell,
      legacyRunner(shell.identity.taskName, bytes),
    ).readAutostartState();

    // The accented letter of the launcher path arrived as a replacement
    // character, so the task did not reference this home's launcher and the shell
    // refused to call it registered. Decoding it correctly is what changes the
    // answer; nothing else about the payload did.
    expect(view.enabled).toBe(false);
    expect(view.state).toBe("stale");
    expect(view.reason).toContain("\uFFFD");
  });

  it("reports a payload it cannot decode as unknown, not as a task", async () => {
    const shell = shellWithAccentedUserData();
    const bytes = schtasksStream(taskPayload(ACCOUNT, shell.identity.launcherPath));
    const runner = createScheduledTaskRunner(
      spawnAnswering(shell.identity.taskName, bytes.subarray(0, bytes.length - 1)),
    );

    const view = await hostOver(shell, runner).readAutostartState();

    // A wrong account name or launcher is worse than no answer: the truncated
    // stream is refused and the surface is told the machine could not be read.
    expect(view.enabled).toBe(false);
    expect(view.state).toBe("unknown");
    expect(view.reason).toContain("could not be decoded");
  });
});
