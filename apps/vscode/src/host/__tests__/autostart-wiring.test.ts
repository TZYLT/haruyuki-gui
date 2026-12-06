/**
 * The autostart wiring's composition, over a fake editor and a fake context.
 *
 * The machine boundary is the shell's real one, so these first cases stay on the
 * path that answers before any `schtasks` call exists: an unsupported platform is
 * decided from the injected platform alone. What they pin is that the editor
 * namespace is narrowed correctly, that the installed seam is the port the link
 * reads, and that a confirmation is not asked for an answer that needs no write.
 *
 * The reading cases go further: they inject the process call, so the shell's real
 * runner and the shared UTF-16 boundary run over the bytes `schtasks` writes --
 * including an account, a user-data directory and a launcher path that all carry
 * a non-ASCII letter -- and the answer is the same one the desktop shell gives.
 */

import { afterEach, describe, expect, it } from "vitest";

import {
  createAutostartIdentity,
  createScheduledTaskRunner,
  readAutostartStatus,
  type AutostartRunner,
  type SchtasksSpawn,
} from "@haruyuki/core/supervision";

import { autostartActions, setAutostartActions } from "../autostart-actions.js";
import {
  createVSCodeAutostart,
  installVSCodeAutostart,
  type VSCodeAutostartHost,
} from "../autostart-wiring.js";

/** The host record every case starts from, with the editor falsified. */
function hostOf(overrides: Partial<VSCodeAutostartHost> = {}): VSCodeAutostartHost & {
  readonly asked: unknown[];
} {
  const asked: unknown[] = [];

  return {
    context: {
      globalStorageUri: { fsPath: "C:\\Users\\ada\\AppData\\Roaming\\Code\\globalStorage" },
    },
    controller: { loadedHomePath: async () => "C:\\engine\\home" },
    editor: {
      window: {
        showWarningMessage: async (message: string) => {
          asked.push(message);

          return "Continue";
        },
      },
      workspace: {
        getConfiguration: () => ({
          get: <T>(_section: string, defaultValue: T): T => defaultValue,
          update: async () => undefined,
        }),
      },
    },
    asked,
    ...overrides,
  };
}

afterEach(() => {
  setAutostartActions(null);
});

describe("the VS Code autostart wiring", () => {
  it("installs the port the settings link reads", async () => {
    const host = hostOf({ platform: "linux" });

    const installed = installVSCodeAutostart(host);

    expect(autostartActions()).toBe(installed);

    const reading = await installed.readAutostartState();

    expect(reading.supported).toBe(false);
    expect(reading.reason).toContain("only implemented on Windows");
    // The unsupported answer is decided before any machine call, so no
    // confirmation was asked for and no command was run.
    expect(host.asked).toHaveLength(0);
  });

  it("replaces the previously installed port rather than serving two", async () => {
    const first = installVSCodeAutostart(hostOf({ platform: "linux" }));
    const second = installVSCodeAutostart(hostOf({ platform: "linux" }));

    expect(second).not.toBe(first);
    expect(autostartActions()).toBe(second);
  });
});

// ── The scheduled-task stream ──────────────────────────────────────

/** This extension's storage directory; its last segment carries a non-ASCII letter. */
const USER_DATA = "C:\\Users\\Zo\u00EB\\AppData\\Roaming\\Code\\globalStorage";

/** The engine home this shell serves, under the same accented name. */
const HOME = "C:\\Users\\Zo\u00EB\\engine-home";

/**
 * The account the payload stores: a machine-qualified name ending in an accented
 * letter, escaped so this source file stays ASCII.
 */
const ACCOUNT = "DESKTOP-1\\Zo\u00EB";

/** The identity this shell derives for that pair of paths. */
const IDENTITY = createAutostartIdentity({
  home: HOME,
  userDataDir: USER_DATA,
  resolveRealPath: (path) => path,
});

/** The miss `schtasks` reports for a task name that does not exist. */
const NOT_FOUND = "ERROR: The system cannot find the file specified.";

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

/** The shell's own host record, over the two accented paths and one runner. */
function windowsHost(runner: AutostartRunner): VSCodeAutostartHost & { readonly asked: unknown[] } {
  return hostOf({
    platform: "win32",
    electronExecutable: "C:\\app\\Haruyuki.exe",
    resolveRealPath: (path) => path,
    runner,
    context: { globalStorageUri: { fsPath: USER_DATA } },
    controller: { loadedHomePath: async () => HOME },
  });
}

describe("reading a real UTF-16 payload with a non-ASCII account", () => {
  it("states the accented account, the minute repetition and the enabled switch", async () => {
    const bytes = schtasksStream(taskPayload(ACCOUNT, IDENTITY.launcherPath));
    const runner = createScheduledTaskRunner(spawnAnswering(IDENTITY.taskName, bytes));

    const status = await readAutostartStatus(
      { run: runner, writeLauncher: () => undefined },
      IDENTITY,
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

  it("answers the settings section with that reading, not a guess", async () => {
    const bytes = schtasksStream(taskPayload(ACCOUNT, IDENTITY.launcherPath));
    const runner = createScheduledTaskRunner(spawnAnswering(IDENTITY.taskName, bytes));

    const installed = createVSCodeAutostart(windowsHost(runner));

    expect(await installed.readAutostartState()).toEqual({
      enabled: true,
      home: HOME,
      supported: true,
      state: "registered",
      reason: expect.stringContaining(ACCOUNT),
    });
  });

  it("read the same bytes as stale with the previous UTF-8 decoding", async () => {
    const bytes = schtasksStream(taskPayload(ACCOUNT, IDENTITY.launcherPath));

    const installed = createVSCodeAutostart(windowsHost(legacyRunner(IDENTITY.taskName, bytes)));

    const reading = await installed.readAutostartState();

    // The accented letter of the launcher path arrived as a replacement
    // character, so the task did not reference this home's launcher and the shell
    // refused to call it registered. Decoding it correctly is what changes the
    // answer; nothing else about the payload did.
    expect(reading.enabled).toBe(false);
    expect(reading.state).toBe("stale");
    expect(reading.reason).toContain("\uFFFD");
    expect(reading.home).toBe(HOME);
  });
});
