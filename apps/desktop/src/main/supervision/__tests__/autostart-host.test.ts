/**
 * Tests for the desktop shell's autostart seam.
 *
 * Every machine call is a fake: no test spawns `schtasks`, writes a launcher or
 * touches the registry. The fake is a small in-memory Task Scheduler, so the
 * properties that matter -- the answer is a read-back, repeating "on" changes
 * nothing, switching homes reads the new home, a refusal keeps its original
 * words -- are asserted against the state the commands would have produced
 * rather than against a command log alone.
 *
 * The paths deliberately contain spaces: the launcher's encoding story and the
 * quoted `/TR` argument exist for exactly those homes.
 */

import { describe, expect, it } from "vitest";

import {
  createAutostartIdentity,
  readAutostartStatus,
  type AutostartDeps,
  type AutostartIdentity,
  type AutostartRunner,
  type AutostartRunResult,
} from "@haruyuki/core/supervision";

import { createAutostartHost, type AutostartHost } from "../autostart-host.js";

const USER_DATA = "C:\\Users\\Example User\\AppData\\Roaming\\Haruyuki";
const HOME_A = "C:\\Users\\Example User\\Haruyuki";
const HOME_B = "C:\\Users\\Second Person\\Haruyuki";
const ELECTRON = "C:\\Program Files\\Haruyuki\\Haruyuki.exe";
const ENGINE_ENTRY = "C:\\Program Files\\Haruyuki\\resources\\app.asar\\engine\\haruyuki.js";

// ── Fixtures ───────────────────────────────────────────────────────

function resolveToSelf(value: string): string {
  return value;
}

function identityOf(home: string): AutostartIdentity {
  return createAutostartIdentity({
    home,
    userDataDir: USER_DATA,
    resolveRealPath: resolveToSelf,
  });
}

function argumentOf(args: readonly string[], flag: string): string {
  const index = args.indexOf(flag);
  return index === -1 ? "" : (args[index + 1] ?? "");
}

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** One task definition in the shape `schtasks /Create /TR` stores it. */
function taskXml(commandLine: string): string {
  const trimmed = commandLine.trim();
  const space = trimmed.indexOf(" ");
  const command = space === -1 ? trimmed : trimmed.slice(0, space);
  const args = space === -1 ? "" : trimmed.slice(space + 1);

  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '<Actions Context="Author">',
    "<Exec>",
    `<Command>${xmlEscape(command)}</Command>`,
    `<Arguments>${xmlEscape(args)}</Arguments>`,
    "</Exec>",
    "</Actions>",
    "</Task>",
  ].join("");
}

/** The account a real per-user task runs as. */
const ACCOUNT = "DOMAIN\\Ada Lovelace";

/**
 * One task definition with every part `schtasks /Query /XML` reports.
 *
 * A part left `undefined` is left out of the document, which is how a payload that
 * states none of it is posed: the plan must then report the value as unstated
 * rather than assume one.
 */
function taskXmlWithDefinition(
  commandLine: string,
  parts: {
    readonly account?: string;
    readonly interval?: string;
    readonly definitionEnabled?: boolean;
  } = {},
): string {
  const trimmed = commandLine.trim();
  const space = trimmed.indexOf(" ");
  const command = space === -1 ? trimmed : trimmed.slice(0, space);
  const args = space === -1 ? "" : trimmed.slice(space + 1);

  const principals =
    parts.account === undefined
      ? ""
      : [
          '<Principals><Principal id="Author">',
          `<UserId>${xmlEscape(parts.account)}</UserId>`,
          "<LogonType>InteractiveToken</LogonType>",
          "<RunLevel>LeastPrivilege</RunLevel>",
          "</Principal></Principals>",
        ].join("");
  const triggers =
    parts.interval === undefined
      ? ""
      : [
          "<Triggers><TimeTrigger><Repetition>",
          `<Interval>${xmlEscape(parts.interval)}</Interval>`,
          "<Duration>P1D</Duration></Repetition>",
          "<StartBoundary>2026-01-05T09:00:00</StartBoundary><Enabled>true</Enabled>",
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
    `<Command>${xmlEscape(command)}</Command>`,
    `<Arguments>${xmlEscape(args)}</Arguments>`,
    "</Exec></Actions></Task>",
  ].join("");
}

function missingTask(taskName: string): AutostartRunResult {
  return {
    code: 1,
    stdout: "",
    stderr: `ERROR: The system cannot find the task "${taskName}".`,
  };
}

function decodeUtf16LittleEndian(bytes: Uint8Array): string {
  let text = "";
  for (let index = 2; index + 1 < bytes.length; index += 2) {
    const code = (bytes[index] ?? 0) | ((bytes[index + 1] ?? 0) << 8);
    text += String.fromCharCode(code);
  }
  return text;
}

interface SchedulerOptions {
  tasks?: Record<string, string>;
  failCreate?: AutostartRunResult;
  /** Every query answers with an access refusal, as a locked-down machine would. */
  denyQueries?: boolean;
  /** First argument of a command that throws before it starts. */
  throwOn?: string;
}

interface FakeScheduler {
  readonly deps: AutostartDeps;
  readonly tasks: Map<string, string>;
  readonly runs: string[][];
  readonly launcherWrites: { path: string; bytes: Uint8Array }[];
  createRuns(): string[][];
  deleteRuns(): string[][];
}

/** A Task Scheduler that remembers what `schtasks` would have stored. */
function createFakeScheduler(options: SchedulerOptions): FakeScheduler {
  const tasks = new Map<string, string>(Object.entries(options.tasks ?? {}));
  const runs: string[][] = [];
  const launcherWrites: { path: string; bytes: Uint8Array }[] = [];

  const run: AutostartRunner = (args) => {
    runs.push([...args]);

    if (options.throwOn !== undefined && options.throwOn === args[0]) {
      throw new Error(`spawn schtasks failed: ENOENT (${args[0] ?? ""})`);
    }

    const taskName = argumentOf(args, "/TN");

    if (args[0] === "/Query") {
      if (options.denyQueries === true) {
        return { code: 1, stdout: "", stderr: "ERROR: Access is denied." };
      }
      const xml = tasks.get(taskName);
      return xml === undefined ? missingTask(taskName) : { code: 0, stdout: xml, stderr: "" };
    }

    if (args[0] === "/Create") {
      if (options.failCreate !== undefined) return options.failCreate;
      tasks.set(taskName, taskXml(argumentOf(args, "/TR")));
      return {
        code: 0,
        stdout: `SUCCESS: The scheduled task "${taskName}" has successfully been created.`,
        stderr: "",
      };
    }

    if (args[0] === "/Delete") {
      if (!tasks.delete(taskName)) return missingTask(taskName);
      return {
        code: 0,
        stdout: `SUCCESS: The scheduled task "${taskName}" was successfully deleted.`,
        stderr: "",
      };
    }

    return { code: 1, stdout: "", stderr: `Unsupported fake command: ${args[0] ?? ""}` };
  };

  return {
    deps: {
      run,
      writeLauncher: (path, bytes) => {
        launcherWrites.push({ path, bytes: bytes.slice() });
      },
    },
    tasks,
    runs,
    launcherWrites,
    createRuns: () => runs.filter((args) => args[0] === "/Create"),
    deleteRuns: () => runs.filter((args) => args[0] === "/Delete"),
  };
}

interface RigOptions {
  platform?: NodeJS.Platform;
  home?: string;
  preference?: boolean;
  scheduler?: SchedulerOptions;
}

interface Rig {
  readonly host: AutostartHost;
  readonly scheduler: FakeScheduler;
  setHome(home: string): void;
  setPreference(enabled: boolean): void;
}

/** The host, with the shell's facts made movable so a test can switch them. */
function makeRig(options: RigOptions = {}): Rig {
  const scheduler = createFakeScheduler(options.scheduler ?? {});
  let home = options.home ?? HOME_A;
  let preference = options.preference ?? false;

  const host = createAutostartHost({
    runner: scheduler.deps.run,
    writeLauncher: scheduler.deps.writeLauncher,
    homeOf: () => home,
    readEnabled: () => preference,
    platform: options.platform ?? "win32",
    userDataDir: USER_DATA,
    resolveRealPath: resolveToSelf,
    electronExecutable: ELECTRON,
    engineEntry: ENGINE_ENTRY,
  });

  return {
    host,
    scheduler,
    setHome: (next) => {
      home = next;
    },
    setPreference: (next) => {
      preference = next;
    },
  };
}

// ── Reading the current home ───────────────────────────────────────

describe("reading the current home", () => {
  it("reports a home that was never registered as off, without inventing a reason", async () => {
    const rig = makeRig();

    const state = await rig.host.readAutostartState();

    expect(state).toEqual({ enabled: false, home: HOME_A, supported: true, state: "absent" });
    expect(rig.scheduler.tasks.size).toBe(0);
    expect(rig.scheduler.launcherWrites).toHaveLength(0);
    expect(rig.scheduler.createRuns()).toHaveLength(0);
  });

  it("explains a preference that is on while the machine has no task", async () => {
    const rig = makeRig({ preference: true });

    const state = await rig.host.readAutostartState();

    expect(state.enabled).toBe(false);
    expect(state.supported).toBe(true);
    expect(state.reason).toContain("on in this shell's settings");
    expect(rig.scheduler.createRuns()).toHaveLength(0);
    expect(rig.scheduler.launcherWrites).toHaveLength(0);
  });
});

// ── Changing the registration ──────────────────────────────────────

describe("changing the registration", () => {
  it("enables a home through a per-user task and reads it back as on", async () => {
    const rig = makeRig();
    const identity = identityOf(HOME_A);

    const state = await rig.host.setAutostart(true);

    expect(state).toMatchObject({
      enabled: true,
      home: HOME_A,
      supported: true,
      state: "registered",
    });
    // `/Create` stored an action and nothing else, so the definition the plan read
    // states the action and reports the account, the trigger and the switch as
    // unstated: no default is invented for a value the payload does not carry.
    expect(state.reason).toContain("The payload does not state which account");
    expect(state.reason).toContain("The payload stores no trigger");
    expect(state.reason).toContain("does not state whether the task definition is enabled");
    expect(rig.scheduler.launcherWrites).toHaveLength(1);
    expect(rig.scheduler.launcherWrites[0]?.path).toBe(identity.launcherPath);

    const bytes = rig.scheduler.launcherWrites[0]?.bytes ?? new Uint8Array();
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xfe);
    expect(decodeUtf16LittleEndian(bytes)).toContain("HARUYUKI_HOME");

    expect(rig.scheduler.tasks.has(identity.taskName)).toBe(true);
    const create = rig.scheduler.createRuns()[0] ?? [];
    expect(argumentOf(create, "/TN")).toBe(identity.taskName);
    expect(argumentOf(create, "/TR")).toContain(identity.launcherPath);

    // The current account's own task: no other user, no stored password, no level.
    expect(create).not.toContain("/RU");
    expect(create).not.toContain("/RP");
    expect(create).not.toContain("/RL");

    const reread = await rig.host.readAutostartState();
    expect(reread.enabled).toBe(true);
  });

  it("states the account, the period and the switch of a registered task", async () => {
    const identity = identityOf(HOME_A);
    const rig = makeRig({
      scheduler: {
        tasks: {
          [identity.taskName]: taskXmlWithDefinition(`wscript.exe "${identity.launcherPath}"`, {
            account: ACCOUNT,
            interval: "PT1M",
            definitionEnabled: true,
          }),
        },
      },
    });

    const state = await rig.host.readAutostartState();

    expect(state.enabled).toBe(true);
    expect(state.state).toBe("registered");
    // The host's sentence is the plan's own: which action, which account, which
    // period, and whether the definition is enabled.
    expect(state.reason).toContain(identity.launcherPath);
    expect(state.reason).toContain(`The task runs as ${ACCOUNT}`);
    expect(state.reason).toContain("The trigger is TimeTrigger and repeats every PT1M");
    expect(state.reason).toContain("The task definition is enabled.");
  });

  it("reports a registered task's unstated parts as unstated", async () => {
    const identity = identityOf(HOME_A);
    const rig = makeRig({
      scheduler: {
        tasks: { [identity.taskName]: taskXml(`wscript.exe "${identity.launcherPath}"`) },
      },
    });

    const state = await rig.host.readAutostartState();

    expect(state.enabled).toBe(true);
    expect(state.reason).toContain("The payload does not state which account");
    expect(state.reason).toContain("The payload stores no trigger");
    expect(state.reason).toContain("does not state whether the task definition is enabled");
    // A registered answer says the action; it never claims an account it did not read.
    expect(state.reason).not.toContain("The task runs as");
  });

  it("states no definition for a home with no task and for a query that failed", async () => {
    const absent = await makeRig().host.readAutostartState();
    const unknown = await makeRig({ scheduler: { denyQueries: true } }).host.readAutostartState();

    // There is no definition to state in either, and neither invents one: the
    // three states that are not a readable registration carry no sentence at all.
    expect(absent.state).toBe("absent");
    expect(absent.reason).toBeUndefined();
    expect(unknown.state).toBe("unknown");
    expect(unknown.reason).not.toContain("The task action is");
    expect(unknown.reason).not.toContain("The task definition is");
  });

  it("repeats enable without rewriting the launcher or the task", async () => {
    const rig = makeRig();
    await rig.host.setAutostart(true);

    const writes = rig.scheduler.launcherWrites.length;
    const creates = rig.scheduler.createRuns().length;
    const state = await rig.host.setAutostart(true);

    expect(state.enabled).toBe(true);
    expect(creates).toBe(1);
    expect(rig.scheduler.launcherWrites).toHaveLength(writes);
    expect(rig.scheduler.createRuns()).toHaveLength(creates);
  });

  it("disables the home's own task and reads back off", async () => {
    const rig = makeRig();
    await rig.host.setAutostart(true);

    const state = await rig.host.setAutostart(false);

    expect(state).toEqual({ enabled: false, home: HOME_A, supported: true, state: "absent" });
    expect(rig.scheduler.deleteRuns()).toHaveLength(1);
    expect(rig.scheduler.tasks.size).toBe(0);
    const reread = await rig.host.readAutostartState();
    expect(reread.enabled).toBe(false);
  });

  it("disables nothing when the home has no task", async () => {
    const rig = makeRig();

    const state = await rig.host.setAutostart(false);

    expect(state.enabled).toBe(false);
    expect(state.reason).toBeUndefined();
    expect(rig.scheduler.deleteRuns()).toHaveLength(0);
    expect(rig.scheduler.launcherWrites).toHaveLength(0);
  });

  it("reads the new home after the shell switches homes, keeping both tasks", async () => {
    const rig = makeRig();
    await rig.host.setAutostart(true);

    rig.setHome(HOME_B);
    const forSecondHome = await rig.host.readAutostartState();
    expect(forSecondHome).toEqual({
      enabled: false,
      home: HOME_B,
      supported: true,
      state: "absent",
    });

    const enabledForSecondHome = await rig.host.setAutostart(true);
    expect(enabledForSecondHome.enabled).toBe(true);

    const first = identityOf(HOME_A);
    const second = identityOf(HOME_B);
    expect(first.taskName).not.toBe(second.taskName);
    expect(rig.scheduler.tasks.has(first.taskName)).toBe(true);
    expect(rig.scheduler.tasks.has(second.taskName)).toBe(true);

    rig.setHome(HOME_A);
    const backToFirstHome = await rig.host.readAutostartState();
    expect(backToFirstHome.enabled).toBe(true);
  });
});

// ── Platforms and homes without autostart ──────────────────────────

describe("platforms and homes without autostart", () => {
  it("answers unsupported off Windows and runs nothing", async () => {
    const rig = makeRig({ platform: "linux" });

    const state = await rig.host.readAutostartState();
    expect(state.supported).toBe(false);
    expect(state.enabled).toBe(false);
    expect(state.home).toBe("");
    expect(state.reason).toContain("linux");

    const attempt = await rig.host.setAutostart(true);
    expect(attempt.supported).toBe(false);
    expect(attempt.enabled).toBe(false);
    expect(rig.scheduler.runs).toHaveLength(0);
  });

  it("answers for a missing or unusable home instead of guessing", async () => {
    const withoutHome = makeRig({ home: "" });

    const state = await withoutHome.host.readAutostartState();
    expect(state.supported).toBe(true);
    expect(state.enabled).toBe(false);
    expect(state.home).toBe("");
    expect(state.reason).toContain("No engine home is open");

    expect((await withoutHome.host.setAutostart(true)).enabled).toBe(false);
    expect((await withoutHome.host.setAutostart(false)).enabled).toBe(false);
    expect(withoutHome.scheduler.runs).toHaveLength(0);

    // A home that cannot name a task is a wiring defect, reported as a reason.
    const malformedHome = "C:\\Users\\Example\nUser\\Haruyuki";
    const unusable = makeRig({ home: malformedHome });
    const unusableState = await unusable.host.readAutostartState();
    expect(unusableState.supported).toBe(true);
    expect(unusableState.enabled).toBe(false);
    expect(unusableState.home).toBe(malformedHome);
    expect(unusableState.reason).toContain("single line");
    expect((await unusable.host.setAutostart(true)).enabled).toBe(false);
    expect(unusable.scheduler.runs).toHaveLength(0);
  });
});

// ── Failures keep their original words ─────────────────────────────

describe("failures keep their original words", () => {
  it("quotes a refused schtasks create and a runner that cannot start", async () => {
    const refused = makeRig({
      scheduler: { failCreate: { code: 1, stdout: "", stderr: "ERROR: Access is denied." } },
    });

    const state = await refused.host.setAutostart(true);
    expect(state.enabled).toBe(false);
    expect(state.supported).toBe(true);
    expect(state.reason).toContain("ERROR: Access is denied.");
    expect(refused.scheduler.tasks.size).toBe(0);

    const broken = makeRig({ scheduler: { throwOn: "/Create" } });

    const attempt = await broken.host.setAutostart(true);
    expect(attempt.enabled).toBe(false);
    expect(attempt.reason).toContain("spawn schtasks failed: ENOENT");
  });

  it("refuses to replace a task whose query failed, with the query's explanation", async () => {
    const rig = makeRig({ scheduler: { denyQueries: true } });
    const reading = await rig.host.readAutostartState();
    expect(reading.enabled).toBe(false);
    // The failed query is its own state, not a missing task.
    expect(reading.state).toBe("unknown");
    expect(reading.reason).toContain("Access is denied");

    const state = await rig.host.setAutostart(true);

    expect(state.enabled).toBe(false);
    expect(state.state).toBe("unknown");
    expect(state.reason).toBe(reading.reason);
    expect(rig.scheduler.createRuns()).toHaveLength(0);
    expect(rig.scheduler.launcherWrites).toHaveLength(0);
  });

  it("reports a task owned by another launcher and refuses to delete it", async () => {
    const identity = identityOf(HOME_A);
    const foreign = "D:\\Other Shell\\autostart\\foreign.vbs";
    const rig = makeRig({
      scheduler: { tasks: { [identity.taskName]: taskXml(`wscript.exe "${foreign}"`) } },
    });

    const reading = await rig.host.readAutostartState();
    expect(reading.enabled).toBe(false);
    expect(reading.reason).toContain(foreign);

    const expected = await readAutostartStatus(rig.scheduler.deps, identity);
    // The plan's refusal is quoted first; the definition it read follows it.
    expect(reading.reason).toContain(expected.detail);

    const state = await rig.host.setAutostart(false);
    expect(state.enabled).toBe(false);
    expect(state.reason).toContain(expected.detail);
    expect(rig.scheduler.deleteRuns()).toHaveLength(0);
    expect(rig.scheduler.tasks.has(identity.taskName)).toBe(true);
  });

  it("names the account and the period a stale task was found running", async () => {
    const identity = identityOf(HOME_A);
    const foreign = "D:\\Other Shell\\autostart\\foreign.vbs";
    const rig = makeRig({
      scheduler: {
        tasks: {
          [identity.taskName]: taskXmlWithDefinition(`wscript.exe "${foreign}"`, {
            account: ACCOUNT,
            interval: "PT1M",
            definitionEnabled: true,
          }),
        },
      },
    });

    const state = await rig.host.readAutostartState();
    const expected = await readAutostartStatus(rig.scheduler.deps, identity);

    // Still not this home's registration, and still says whose launcher it runs.
    expect(state.enabled).toBe(false);
    expect(state.state).toBe("stale");
    expect(state.reason).toContain(foreign);
    // The definition the plan read is quoted verbatim, not summarised again.
    expect(state.reason).toContain(expected.registration?.summary ?? "");
    expect(state.reason).toContain(ACCOUNT);
    expect(state.reason).toContain("repeats every PT1M");
    expect(state.reason).toContain("The task definition is enabled.");
  });

  it("keeps the unstated parts of a stale task unstated", async () => {
    const identity = identityOf(HOME_A);
    const rig = makeRig({
      scheduler: { tasks: { [identity.taskName]: taskXml(`wscript.exe "D:\\other.vbs"`) } },
    });

    const state = await rig.host.readAutostartState();

    expect(state.state).toBe("stale");
    expect(state.reason).toContain("The payload does not state which account");
    expect(state.reason).toContain("The payload stores no trigger");
    expect(state.reason).toContain("does not state whether the task definition is enabled");
  });
});
