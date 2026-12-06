/**
 * The VS Code shell's autostart port, over a fake Task Scheduler.
 *
 * The core plan already proves the identity, launcher and transaction rules in
 * its own tests; what this file pins is the host half:
 *
 * - which machine writes happen for which request, and that a refused or
 *   cancelled request produces none;
 * - that `enabled` comes from the read-back rather than from the command's exit
 *   status;
 * - that two homes stay independent, and that the same home names one task even
 *   when two shells derive it from their own data directories;
 * - that an unreadable or foreign registration is explained with the plan's own
 *   words and is never deleted.
 *
 * No case spawns `schtasks` or writes a launcher on disk: the runner and the
 * launcher writer are the fakes below.
 */

import { describe, expect, it } from "vitest";

import {
  AUTOSTART_FIXED_TASK_NAME,
  createAutostartIdentity,
  type AutostartRunner,
} from "@haruyuki/core/supervision";
import type { AutostartActions } from "@haruyuki/ui";

import { createAutostartHost, type AutostartEngineEntry } from "../autostart-host.js";

/** The shell's own data directory, one per shell in the same-home cases. */
const DESKTOP_DATA = "C:\\Users\\ada\\AppData\\Roaming\\Haruyuki";
const EDITOR_DATA =
  "C:\\Users\\ada\\AppData\\Roaming\\Code\\User\\globalStorage\\haruyuki.haruyuki";

const HOME_A = "C:\\engine\\home-a";
const HOME_B = "C:\\engine\\home-b";

const ELECTRON = "C:\\Program Files\\Microsoft VS Code\\Code.exe";
const ENGINE_ENTRY = "C:\\engine\\build\\haruyuki.js";

/** The fixed-name task's launcher, as the engine would register it. */
const ENGINE_LAUNCHER = "C:\\engine\\bin\\schedule-tick.vbs";

/** The account a real per-user task runs as. */
const ACCOUNT = "DOMAIN\\\\Ada Lovelace";

/**
 * A full task document, as `schtasks /Query /XML` returns one.
 *
 * A part left `undefined` is omitted from the document, which is how a payload
 * that states none of it is posed: the plan must report such a value as unstated.
 */
function taskDocument(
  launcher: string,
  parts: {
    readonly account?: string;
    readonly interval?: string;
    readonly definitionEnabled?: boolean;
  } = {},
): string {
  const principals =
    parts.account === undefined
      ? ""
      : [
          '<Principals><Principal id="Author">',
          `<UserId>${parts.account}</UserId>`,
          "<LogonType>InteractiveToken</LogonType>",
          "<RunLevel>LeastPrivilege</RunLevel>",
          "</Principal></Principals>",
        ].join("");
  const triggers =
    parts.interval === undefined
      ? ""
      : [
          "<Triggers><TimeTrigger><Repetition>",
          `<Interval>${parts.interval}</Interval>`,
          "<Duration>P1D</Duration></Repetition>",
          "<StartBoundary>2026-01-05T09:00:00</StartBoundary>",
          "</TimeTrigger></Triggers>",
        ].join("");
  const settings =
    parts.definitionEnabled === undefined
      ? ""
      : `<Settings><Enabled>${String(parts.definitionEnabled)}</Enabled></Settings>`;

  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    principals,
    triggers,
    settings,
    '<Actions Context="Author"><Exec>',
    "<Command>wscript.exe</Command>",
    `<Arguments>"${launcher}"</Arguments>`,
    "</Exec></Actions></Task>",
  ].join("");
}

/** One task as the fake Task Scheduler stores it: only the launcher matters. */
type TaskRecord = {
  readonly launcher: string;
  /** A full payload to answer the query with, when a case poses a real task. */
  readonly xml?: string;
};

/** A fake `schtasks` plus the state one machine would hold. */
interface FakeMachine {
  readonly runner: AutostartRunner;
  /** Every argument list the plan ran, in order. */
  readonly calls: readonly (readonly string[])[];
  /** Every launcher write the host asked for, in order. */
  readonly writes: readonly string[];
  /** The tasks by name; mutate to pose a pre-existing registration. */
  readonly tasks: Map<string, TaskRecord>;
  /** Names whose query reports an action-less XML, so ownership is unknowable. */
  readonly unresolvable: Set<string>;
  /** Per-name query failures, as Windows would report them. */
  readonly queryFailures: Map<string, { readonly code: number; readonly stderr: string }>;
  /** A failure for every `/Create`, when set. */
  createFailure: { readonly code: number; readonly stderr: string } | null;
}

/** @returns a machine with no tasks */
function machine(): FakeMachine {
  const calls: (readonly string[])[] = [];
  const writes: string[] = [];
  const tasks = new Map<string, TaskRecord>();
  const unresolvable = new Set<string>();
  const queryFailures = new Map<string, { readonly code: number; readonly stderr: string }>();
  const fake: FakeMachine = {
    calls,
    writes,
    tasks,
    unresolvable,
    queryFailures,
    createFailure: null,
    runner: (args) => {
      calls.push([...args]);

      const action = args[0];

      if (action === "/Query") {
        const name = args[2] ?? "";
        const failure = queryFailures.get(name);

        if (failure !== undefined) {
          return { code: failure.code, stdout: "", stderr: failure.stderr };
        }

        const task = tasks.get(name);

        if (task === undefined) {
          return {
            code: 1,
            stdout: "",
            stderr: "ERROR: The system cannot find the file specified.",
          };
        }

        if (unresolvable.has(name)) return { code: 0, stdout: "<Task />", stderr: "" };

        if (task.xml !== undefined) return { code: 0, stdout: task.xml, stderr: "" };

        return {
          code: 0,
          stdout: `<Task><Actions><Exec><Command>wscript.exe</Command><Arguments>"${task.launcher}"</Arguments></Exec></Actions></Task>`,
          stderr: "",
        };
      }

      if (action === "/Create") {
        const failure = fake.createFailure;

        if (failure !== null) return { code: failure.code, stdout: "", stderr: failure.stderr };

        const name = args[args.indexOf("/TN") + 1] ?? "";
        const command = args[args.indexOf("/TR") + 1] ?? "";
        const quoted = /"([^"]+)"/u.exec(command);

        tasks.set(name, { launcher: quoted?.[1] ?? command });

        return { code: 0, stdout: "SUCCESS: The scheduled task was created.", stderr: "" };
      }

      if (action === "/Delete") {
        const name = args[args.indexOf("/TN") + 1] ?? "";

        if (!tasks.delete(name)) {
          return {
            code: 1,
            stdout: "",
            stderr: "ERROR: The system cannot find the file specified.",
          };
        }

        return { code: 0, stdout: "SUCCESS: The scheduled task was deleted.", stderr: "" };
      }

      return { code: 1, stdout: "", stderr: "ERROR: unknown command" };
    },
  };

  return fake;
}

/** What one host was asked and answered. */
interface HostRig {
  readonly actions: AutostartActions;
  /** Every confirmation question, in order. */
  readonly questions: readonly string[];
  /** Launcher paths the host asked to be written. */
  readonly writes: readonly string[];
  /** The fake machine, so a case can inspect tasks and commands. */
  readonly machine: FakeMachine;
}

/** @returns the launcher writes the host performed */
function launcherOf(home: string, userDataDir: string): string {
  return createAutostartIdentity({
    home,
    userDataDir,
    resolveRealPath: (path) => path,
  }).launcherPath;
}

/** @returns the task name the plan derives for one home */
function taskNameOf(home: string, userDataDir: string): string {
  return createAutostartIdentity({
    home,
    userDataDir,
    resolveRealPath: (path) => path,
  }).taskName;
}

/** Build one host over a fake machine. */
function hostOf(
  fake: FakeMachine,
  options: {
    readonly home: string;
    readonly userDataDir?: string;
    readonly platform?: NodeJS.Platform;
    readonly confirm?: boolean;
    readonly entry?: AutostartEngineEntry;
  },
): HostRig {
  const questions: string[] = [];
  const writes: string[] = [];
  const confirmAnswer = options.confirm ?? true;

  const actions = createAutostartHost({
    runner: fake.runner,
    writeLauncher: (path) => {
      writes.push(path);
    },
    homeOf: async () => options.home,
    platform: options.platform ?? "win32",
    userDataDir: options.userDataDir ?? DESKTOP_DATA,
    resolveRealPath: (path) => path,
    electronExecutable: ELECTRON,
    engineEntryOf: async () => options.entry ?? { ok: true, bundlePath: ENGINE_ENTRY },
    confirm: async (question) => {
      questions.push(question);

      return confirmAnswer;
    },
  });

  return { actions, questions, writes, machine: fake };
}

/** The commands the plan ran, by their first argument. */
function commandsOf(fake: FakeMachine, action: string): readonly (readonly string[])[] {
  return fake.calls.filter((args) => args[0] === action);
}

describe("the VS Code autostart port", () => {
  it("answers unsupported on a platform it does not implement, writing nothing", async () => {
    const fake = machine();
    const host = hostOf(fake, { home: HOME_A, platform: "linux" });

    expect(await host.actions.readAutostartState()).toEqual({
      enabled: false,
      home: "",
      supported: false,
      reason: expect.stringContaining(
        'only implemented on Windows; this shell is running on "linux"',
      ),
    });

    const requested = await host.actions.setAutostart(true);

    expect(requested.enabled).toBe(false);
    expect(requested.supported).toBe(false);
    expect(fake.calls).toHaveLength(0);
    expect(host.writes).toHaveLength(0);
  });

  it("answers the no-home state without touching Task Scheduler", async () => {
    const fake = machine();
    const host = hostOf(fake, { home: "  " });

    const reading = await host.actions.readAutostartState();

    expect(reading).toMatchObject({ enabled: false, home: "", supported: true });
    expect(reading.reason).toContain("No engine home is open");
    expect((await host.actions.setAutostart(false)).enabled).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });

  it("registers two homes independently and leaves the other registered", async () => {
    const fake = machine();
    const hostA = hostOf(fake, { home: HOME_A });
    const hostB = hostOf(fake, { home: HOME_B });

    expect(await hostA.actions.setAutostart(true)).toMatchObject({
      enabled: true,
      home: HOME_A,
      supported: true,
    });
    expect(await hostB.actions.setAutostart(true)).toMatchObject({ enabled: true, home: HOME_B });

    const taskA = taskNameOf(HOME_A, DESKTOP_DATA);
    const taskB = taskNameOf(HOME_B, DESKTOP_DATA);

    expect(taskA).not.toBe(taskB);
    expect(fake.tasks.get(taskA)?.launcher).toBe(launcherOf(HOME_A, DESKTOP_DATA));
    expect(fake.tasks.get(taskB)?.launcher).toBe(launcherOf(HOME_B, DESKTOP_DATA));
    expect(hostA.writes).toEqual([launcherOf(HOME_A, DESKTOP_DATA)]);
    expect(hostB.writes).toEqual([launcherOf(HOME_B, DESKTOP_DATA)]);

    expect(await hostA.actions.setAutostart(false)).toMatchObject({ enabled: false, home: HOME_A });

    expect(fake.tasks.has(taskA)).toBe(false);
    expect(fake.tasks.has(taskB)).toBe(true);
    expect(await hostB.actions.readAutostartState()).toMatchObject({
      enabled: true,
      home: HOME_B,
    });
  });

  it("names one task for the same home from either shell, and explains the other launcher", async () => {
    const fake = machine();
    const desktop = hostOf(fake, { home: HOME_A, userDataDir: DESKTOP_DATA });
    const editor = hostOf(fake, { home: HOME_A, userDataDir: EDITOR_DATA });

    // The home decides the name; the shell only decides where its launcher lives.
    expect(taskNameOf(HOME_A, DESKTOP_DATA)).toBe(taskNameOf(HOME_A, EDITOR_DATA));

    await desktop.actions.setAutostart(true);

    const task = taskNameOf(HOME_A, DESKTOP_DATA);
    const foreign = launcherOf(HOME_A, DESKTOP_DATA);

    expect(fake.tasks.size).toBe(1);
    expect(fake.tasks.get(task)?.launcher).toBe(foreign);

    const reading = await editor.actions.readAutostartState();

    expect(reading.enabled).toBe(false);
    expect(reading.home).toBe(HOME_A);
    expect(reading.reason).toContain(foreign);
    expect(reading.reason).toContain(launcherOf(HOME_A, EDITOR_DATA));
    expect(reading.reason).toContain("will not delete a task it cannot prove it wrote");

    // The shell that did not write the task cannot remove it, and never tries.
    const refused = await editor.actions.setAutostart(false);

    expect(refused.enabled).toBe(false);
    expect(refused.reason).toContain("will not delete a task it cannot prove it wrote");
    expect(commandsOf(fake, "/Delete")).toHaveLength(0);
    expect(editor.writes).toHaveLength(0);
    expect(fake.tasks.has(task)).toBe(true);
  });

  it("names the account and the period of the task it read back as registered", async () => {
    const fake = machine();
    const task = taskNameOf(HOME_A, DESKTOP_DATA);

    fake.tasks.set(task, {
      launcher: launcherOf(HOME_A, DESKTOP_DATA),
      xml: taskDocument(launcherOf(HOME_A, DESKTOP_DATA), {
        account: ACCOUNT,
        interval: "PT1M",
        definitionEnabled: true,
      }),
    });

    const reading = await hostOf(fake, { home: HOME_A }).actions.readAutostartState();

    expect(reading.enabled).toBe(true);
    expect(reading.state).toBe("registered");
    // The host's sentence is the plan's own, quoted: action, account, period, and
    // whether the definition is enabled.
    expect(reading.reason).toContain("The task action is");
    expect(reading.reason).toContain(`The task runs as ${ACCOUNT}`);
    expect(reading.reason).toContain("repeats every PT1M");
    expect(reading.reason).toContain("The task definition is enabled.");
  });

  it("reports the parts a registered task's payload does not state as unstated", async () => {
    const fake = machine();
    const task = taskNameOf(HOME_A, DESKTOP_DATA);

    fake.tasks.set(task, { launcher: launcherOf(HOME_A, DESKTOP_DATA) });

    const reading = await hostOf(fake, { home: HOME_A }).actions.readAutostartState();

    expect(reading.enabled).toBe(true);
    expect(reading.reason).toContain("The payload does not state which account");
    expect(reading.reason).toContain("The payload stores no trigger");
    expect(reading.reason).toContain("does not state whether the task definition is enabled");
  });

  it("adds the account and the period to a foreign launcher without calling it ours", async () => {
    const fake = machine();
    const task = taskNameOf(HOME_A, DESKTOP_DATA);
    const foreign = "D:\\\\Other Shell\\\\autostart\\\\foreign.vbs";

    fake.tasks.set(task, {
      launcher: foreign,
      xml: taskDocument(foreign, { account: ACCOUNT, interval: "PT1M", definitionEnabled: true }),
    });

    const reading = await hostOf(fake, { home: HOME_A }).actions.readAutostartState();

    expect(reading.enabled).toBe(false);
    expect(reading.state).toBe("stale");
    expect(reading.reason).toContain(foreign);
    expect(reading.reason).toContain(`The task runs as ${ACCOUNT}`);
    expect(reading.reason).toContain("repeats every PT1M");
  });

  it("states no definition for a home with no task and for a query that failed", async () => {
    const absent = await hostOf(machine(), { home: HOME_A }).actions.readAutostartState();
    const denied = machine();

    denied.queryFailures.set(taskNameOf(HOME_A, DESKTOP_DATA), {
      code: 1,
      stderr: "ERROR: Access is denied.",
    });

    const unknown = await hostOf(denied, { home: HOME_A }).actions.readAutostartState();

    expect(absent.state).toBe("absent");
    expect(absent.reason).toBeUndefined();
    expect(unknown.state).toBe("unknown");
    expect(unknown.reason).not.toContain("The task action is");
  });

  it("reads the engine's fixed-name task without ever creating or removing it", async () => {
    const fake = machine();

    fake.tasks.set(AUTOSTART_FIXED_TASK_NAME, { launcher: ENGINE_LAUNCHER });

    const host = hostOf(fake, { home: HOME_A });
    const reading = await host.actions.readAutostartState();

    expect(reading).toMatchObject({ enabled: false, home: HOME_A, supported: true });
    expect(reading.reason).toContain("Haruyuki Schedule Tick");
    expect(reading.reason).toContain("only reads it");
    expect(fake.tasks.get(AUTOSTART_FIXED_TASK_NAME)?.launcher).toBe(ENGINE_LAUNCHER);

    await host.actions.setAutostart(true);

    // The per-home task is created; the engine's own task is still exactly as it
    // was, and no delete of either name ran.
    expect(fake.tasks.get(AUTOSTART_FIXED_TASK_NAME)?.launcher).toBe(ENGINE_LAUNCHER);
    expect(commandsOf(fake, "/Delete")).toHaveLength(0);
    expect(
      commandsOf(fake, "/Create").filter((args) => args.includes(AUTOSTART_FIXED_TASK_NAME)),
    ).toHaveLength(0);
  });

  it("reports a denied Task Scheduler query and an unexplained one as different reasons", async () => {
    const denied = machine();
    denied.queryFailures.set(taskNameOf(HOME_A, DESKTOP_DATA), {
      code: 1,
      stderr: "ERROR: Access is denied.",
    });

    const deniedReading = await hostOf(denied, { home: HOME_A }).actions.readAutostartState();

    expect(deniedReading.enabled).toBe(false);
    // A failed query is its own state, not the ordinary off answer.
    expect(deniedReading.state).toBe("unknown");
    expect(deniedReading.reason).toContain("refused access");

    const unexplained = machine();
    unexplained.queryFailures.set(taskNameOf(HOME_A, DESKTOP_DATA), {
      code: 1,
      stderr: "ERROR: the service is not available.",
    });

    const unexplainedReading = await hostOf(unexplained, {
      home: HOME_A,
    }).actions.readAutostartState();

    expect(unexplainedReading.enabled).toBe(false);
    expect(unexplainedReading.state).toBe("unknown");
    expect(unexplainedReading.reason).toContain("cannot tell whether the task exists");
    expect(unexplainedReading.reason).not.toBe(deniedReading.reason);
    expect(denied.writes).toHaveLength(0);
    expect(unexplained.writes).toHaveLength(0);
  });

  it("refuses to replace a task whose XML cannot prove ownership", async () => {
    const fake = machine();
    const task = taskNameOf(HOME_A, DESKTOP_DATA);

    fake.tasks.set(task, { launcher: "C:\\somewhere\\other.vbs" });
    fake.unresolvable.add(task);

    const host = hostOf(fake, { home: HOME_A });
    const attempt = await host.actions.setAutostart(true);

    expect(attempt.enabled).toBe(false);
    expect(attempt.reason).toContain("no executable action");
    expect(host.questions).toHaveLength(0);
    expect(host.writes).toHaveLength(0);
    expect(commandsOf(fake, "/Create")).toHaveLength(0);
    expect(fake.tasks.get(task)?.launcher).toBe("C:\\somewhere\\other.vbs");
  });

  it("writes nothing when the confirmation is dismissed", async () => {
    const fake = machine();
    const home = hostOf(fake, { home: HOME_A, confirm: false });

    const cancelledEnable = await home.actions.setAutostart(true);

    expect(cancelledEnable.enabled).toBe(false);
    expect(cancelledEnable.reason).toContain("confirmation was dismissed");
    expect(home.questions).toHaveLength(1);
    expect(home.writes).toHaveLength(0);
    expect(commandsOf(fake, "/Create")).toHaveLength(0);
    expect(fake.tasks.size).toBe(0);

    const registered = hostOf(fake, { home: HOME_A });
    await registered.actions.setAutostart(true);

    const cancelledDisable = await home.actions.setAutostart(false);

    expect(cancelledDisable.enabled).toBe(true);
    expect(cancelledDisable.reason).toContain("confirmation was dismissed");
    expect(commandsOf(fake, "/Delete")).toHaveLength(0);
    expect(fake.tasks.has(taskNameOf(HOME_A, DESKTOP_DATA))).toBe(true);
  });

  it("keeps the previous registration when the create command fails", async () => {
    const fake = machine();
    const task = taskNameOf(HOME_A, DESKTOP_DATA);

    fake.tasks.set(task, { launcher: "C:\\older\\launcher.vbs" });
    fake.createFailure = { code: 1, stderr: "ERROR: Access is denied." };

    const host = hostOf(fake, { home: HOME_A });
    const attempt = await host.actions.setAutostart(true);

    expect(attempt.enabled).toBe(false);
    expect(attempt.reason).toContain("refused access");
    expect(fake.tasks.get(task)?.launcher).toBe("C:\\older\\launcher.vbs");
    expect(host.writes).toEqual([launcherOf(HOME_A, DESKTOP_DATA)]);
  });

  it("is idempotent in both directions and asks no confirmation for a no-op", async () => {
    const fake = machine();
    const host = hostOf(fake, { home: HOME_A });

    await host.actions.setAutostart(true);
    await host.actions.setAutostart(true);

    expect(host.questions).toHaveLength(1);
    expect(commandsOf(fake, "/Create")).toHaveLength(1);

    expect((await host.actions.setAutostart(false)).enabled).toBe(false);
    expect((await host.actions.setAutostart(false)).enabled).toBe(false);

    expect(host.questions).toHaveLength(2);
    expect(commandsOf(fake, "/Delete")).toHaveLength(1);
  });

  it("explains a home it cannot turn into a task identity and writes nothing", async () => {
    const fake = machine();

    const actions = createAutostartHost({
      runner: fake.runner,
      writeLauncher: () => {
        throw new Error("the launcher must not be written");
      },
      homeOf: async () => HOME_A,
      platform: "win32",
      userDataDir: DESKTOP_DATA,
      resolveRealPath: () => {
        throw new Error("the home does not exist");
      },
      electronExecutable: ELECTRON,
      engineEntryOf: async () => ({ ok: true, bundlePath: ENGINE_ENTRY }),
      confirm: async () => true,
    });

    const reading = await actions.readAutostartState();

    expect(reading.enabled).toBe(false);
    expect(reading.reason).toContain("the home does not exist");
    expect(fake.calls).toHaveLength(0);
  });
});
