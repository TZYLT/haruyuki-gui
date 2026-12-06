/**
 * Tests for the Windows per-home schedule autostart.
 *
 * Every machine call is a fake: no test spawns `schtasks` or writes a launcher.
 * The fake below is a small in-memory Task Scheduler, so the interesting
 * properties -- idempotency, two homes not overwriting each other, ownership
 * refusal -- are asserted against the state the commands would have produced
 * rather than against a command log alone.
 *
 * The path fixtures deliberately contain spaces and non-ASCII characters: the
 * launcher's whole encoding story exists for those paths.
 */

import { describe, expect, it } from "vitest";

import {
  AUTOSTART_FIXED_TASK_NAME,
  AUTOSTART_TOKEN_PATTERN,
  buildAutostartLauncher,
  buildSchtasksCreateArguments,
  buildSchtasksDeleteArguments,
  buildSchtasksQueryArguments,
  createAutostartIdentity,
  encodeAutostartLauncher,
  normalizeWindowsPath,
  parseScheduledTaskXml,
  readAutostartStatus,
  registerAutostart,
  removeAutostart,
  sameWindowsPath,
} from "./autostart";
import type {
  AutostartDeps,
  AutostartIdentity,
  AutostartIdentityInput,
  AutostartRunResult,
  AutostartRunner,
} from "./autostart";

const USER_DATA = "C:\\Users\\Example User\\AppData\\Roaming\\Haruyuki";
const HOME_WITH_SPACES = "C:\\Users\\Example User\\Haruyuki";
const HOME_WITH_UNICODE = "C:\\Users\\王小明\\Haruyuki";
const HOME_SECOND = "C:\\Users\\Second Person\\Haruyuki";

const ELECTRON = "C:\\Program Files\\Haruyuki\\Haruyuki.exe";
const ENGINE_ENTRY = "C:\\Program Files\\Haruyuki\\resources\\app.asar\\engine\\haruyuki.js";

// ── Fixtures ───────────────────────────────────────────────────────

function resolveToSelf(value: string): string {
  return value;
}

function identityFor(
  home: string,
  overrides: Partial<AutostartIdentityInput> = {},
): AutostartIdentity {
  return createAutostartIdentity({
    home,
    userDataDir: USER_DATA,
    resolveRealPath: resolveToSelf,
    ...overrides,
  });
}

function launcherInput(home: string): {
  home: string;
  electronExecutable: string;
  engineEntry: string;
} {
  return {
    home,
    electronExecutable: ELECTRON,
    engineEntry: ENGINE_ENTRY,
  };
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

/**
 * One task definition in the shape `schtasks /Query /XML` returns for the
 * registration this shell creates: a one-minute repetition that runs one
 * launcher as one stored account, with the definition switched on.
 */
function registeredTaskXml(
  launcherPath: string,
  options: { runAs?: string; interval?: string; enabled?: boolean } = {},
): string {
  const runAs = options.runAs ?? "CONTOSO\\example";
  const interval = options.interval ?? "PT1M";
  const enabled = options.enabled ?? true;

  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "<Principals>",
    '<Principal id="Author">',
    `<UserId>${xmlEscape(runAs)}</UserId>`,
    "<LogonType>InteractiveToken</LogonType>",
    "<RunLevel>LeastPrivilege</RunLevel>",
    "</Principal>",
    "</Principals>",
    "<Triggers>",
    "<TimeTrigger>",
    "<Repetition>",
    `<Interval>${interval}</Interval>`,
    "<Duration>P1D</Duration>",
    "<StopAtDurationEnd>false</StopAtDurationEnd>",
    "</Repetition>",
    "<StartBoundary>2026-01-05T09:00:00</StartBoundary>",
    "<Enabled>true</Enabled>",
    "</TimeTrigger>",
    "</Triggers>",
    "<Settings>",
    `<Enabled>${enabled ? "true" : "false"}</Enabled>`,
    "</Settings>",
    '<Actions Context="Author">',
    "<Exec>",
    `<Command>${xmlEscape("wscript.exe")}</Command>`,
    `<Arguments>${xmlEscape(`"${launcherPath}"`)}</Arguments>`,
    "</Exec>",
    "</Actions>",
    "</Task>",
  ].join("");
}

function missingTask(taskName: string): AutostartRunResult {
  return {
    code: 1,
    stdout: "",
    stderr: `ERROR: The system cannot find the task "${taskName}".`,
  };
}

interface FakeSchedulerOptions {
  tasks?: Record<string, string>;
  failCreate?: AutostartRunResult;
  failDelete?: AutostartRunResult;
  failQuery?: (taskName: string) => AutostartRunResult | null;
  throwOn?: string;
}

interface FakeScheduler {
  deps: AutostartDeps;
  tasks: Map<string, string>;
  runs: string[][];
  writes: { path: string; bytes: Uint8Array }[];
  createRuns: () => string[][];
  deleteRuns: () => string[][];
}

function createFakeScheduler(options: FakeSchedulerOptions = {}): FakeScheduler {
  const tasks = new Map<string, string>(Object.entries(options.tasks ?? {}));
  const runs: string[][] = [];
  const writes: { path: string; bytes: Uint8Array }[] = [];

  const run: AutostartRunner = (args) => {
    runs.push([...args]);

    if (options.throwOn === args[0]) {
      throw new Error(`spawn ${args[0] ?? ""} failed: ENOENT`);
    }

    const taskName = argumentOf(args, "/TN");

    if (args[0] === "/Query") {
      const forced = options.failQuery?.(taskName) ?? null;
      if (forced !== null) return forced;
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
      if (options.failDelete !== undefined) return options.failDelete;
      if (!tasks.delete(taskName)) return missingTask(taskName);
      return {
        code: 0,
        stdout: `SUCCESS: The scheduled task "${taskName}" was successfully deleted.`,
        stderr: "",
      };
    }

    return {
      code: 1,
      stdout: "",
      stderr: `Unsupported fake command: ${args[0] ?? ""}`,
    };
  };

  const deps: AutostartDeps = {
    run,
    writeLauncher: (path, bytes) => {
      writes.push({ path, bytes: bytes.slice() });
    },
  };

  return {
    deps,
    tasks,
    runs,
    writes,
    createRuns: () => runs.filter((args) => args[0] === "/Create"),
    deleteRuns: () => runs.filter((args) => args[0] === "/Delete"),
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

// ── Identity ───────────────────────────────────────────────────────

describe("home-scoped task identity", () => {
  it("derives the same name for differently spelled paths of one home", () => {
    const lower = identityFor("c:\\users\\example user\\haruyuki\\");
    const upper = identityFor("C:\\Users\\Example User\\Haruyuki");

    expect(lower.taskName).toBe(upper.taskName);
    expect(lower.token).toBe(upper.token);
    expect(lower.homeKey).toBe(upper.homeKey);
  });

  it("follows the injected real path so a junction names the target home", () => {
    const junction = identityFor("C:\\Users\\Example User\\Haruyuki", {
      resolveRealPath: () => "D:\\Data\\Haruyuki",
    });
    const target = identityFor("d:\\data\\haruyuki");

    expect(junction.taskName).toBe(target.taskName);
    expect(junction.home).toBe("D:\\Data\\Haruyuki");
  });

  it("derives different names for different homes", () => {
    const first = identityFor(HOME_WITH_SPACES);
    const second = identityFor(HOME_WITH_UNICODE);
    const third = identityFor(HOME_SECOND);

    expect(new Set([first.taskName, second.taskName, third.taskName]).size).toBe(3);
  });

  it("uses the documented name shape and an allowed token alphabet", () => {
    const identity = identityFor(HOME_WITH_SPACES);

    expect(identity.taskName).toBe(`Haruyuki Schedule Tick ${identity.token}`);
    expect(identity.token).toHaveLength(16);
    expect(identity.token).toMatch(AUTOSTART_TOKEN_PATTERN);
  });

  it("can never derive the engine's fixed task name", () => {
    const identity = identityFor(HOME_WITH_SPACES);

    expect(identity.taskName).not.toBe(AUTOSTART_FIXED_TASK_NAME);
    expect(identity.taskName.startsWith(`${AUTOSTART_FIXED_TASK_NAME} `)).toBe(true);
  });

  it("puts the launcher in the shell userData directory, not the engine home", () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const launcher = identity.launcherPath.toLowerCase();
    const engineHome = normalizeWindowsPath(HOME_WITH_SPACES).toLowerCase();

    expect(launcher.startsWith(`${USER_DATA.toLowerCase()}\\`)).toBe(true);
    expect(launcher.startsWith(`${engineHome}\\`)).toBe(false);
    expect(launcher).not.toContain("schedule-tick.vbs");
    expect(launcher.endsWith(".vbs")).toBe(true);
  });

  it("keeps two homes' launchers apart", () => {
    const first = identityFor(HOME_WITH_SPACES);
    const second = identityFor(HOME_WITH_UNICODE);

    expect(first.launcherPath).not.toBe(second.launcherPath);
    expect(first.launcherPath).toContain(first.token);
    expect(second.launcherPath).toContain(second.token);
  });

  it("rejects an empty home and an unresolvable home", () => {
    expect(() =>
      createAutostartIdentity({
        home: "   ",
        userDataDir: USER_DATA,
        resolveRealPath: resolveToSelf,
      }),
    ).toThrow(/non-empty engine home/u);

    expect(() =>
      createAutostartIdentity({
        home: HOME_WITH_SPACES,
        userDataDir: USER_DATA,
        resolveRealPath: () => {
          throw new Error("ENOENT");
        },
      }),
    ).toThrow(/real path/u);
  });

  it("rejects a path that would break the launcher or the task command line", () => {
    expect(() =>
      createAutostartIdentity({
        home: "C:\\Users\\Broken\nHome",
        userDataDir: USER_DATA,
        resolveRealPath: resolveToSelf,
      }),
    ).toThrow(/single line/u);
  });
});

// ── Launcher ───────────────────────────────────────────────────────

describe("launcher body", () => {
  it("pins the home, the Node mode and the engine entry", () => {
    const script = buildAutostartLauncher(launcherInput(HOME_WITH_UNICODE));

    expect(script).toContain(
      `shell.Environment("Process")("HARUYUKI_HOME") = "${HOME_WITH_UNICODE}"`,
    );
    expect(script).toContain('shell.Environment("Process")("ELECTRON_RUN_AS_NODE") = "1"');
    expect(script).toContain(`Chr(34) & "${ELECTRON}" & Chr(34)`);
    expect(script).toContain(`Chr(34) & "${ENGINE_ENTRY}" & Chr(34)`);
    expect(script).toContain('" schedule tick"');
    expect(script).toContain("shell.Run command, 0, False");
  });

  it("encodes as UTF-16LE with a byte-order mark", () => {
    const script = buildAutostartLauncher(launcherInput(HOME_WITH_UNICODE));
    const bytes = encodeAutostartLauncher(script);

    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xfe]);
    expect(bytes).toHaveLength(2 + script.length * 2);
    expect(decodeUtf16LittleEndian(bytes)).toBe(script);
    expect(decodeUtf16LittleEndian(bytes)).toContain(HOME_WITH_UNICODE);
  });

  it("escapes an embedded double quote instead of ending the literal", () => {
    const script = buildAutostartLauncher({
      home: "C:\\Users\\Odd",
      electronExecutable: 'C:\\Odd "Name"\\Haruyuki.exe',
      engineEntry: ENGINE_ENTRY,
    });

    expect(script).toContain('C:\\Odd ""Name""\\Haruyuki.exe');
  });

  it("refuses a value that spans lines", () => {
    expect(() =>
      buildAutostartLauncher({
        home: "C:\\Users\\Broken\r\nSet shell = Nothing",
        electronExecutable: ELECTRON,
        engineEntry: ENGINE_ENTRY,
      }),
    ).toThrow(/single line/u);
  });
});

// ── Command construction and XML parsing ───────────────────────────

describe("schtasks command construction", () => {
  it("builds the query, create and delete arguments for one home", () => {
    const identity = identityFor(HOME_WITH_SPACES);

    expect(buildSchtasksQueryArguments(identity.taskName)).toEqual([
      "/Query",
      "/TN",
      identity.taskName,
      "/XML",
    ]);
    expect(buildSchtasksCreateArguments(identity)).toEqual([
      "/Create",
      "/F",
      "/SC",
      "MINUTE",
      "/MO",
      "1",
      "/TN",
      identity.taskName,
      "/TR",
      `wscript.exe "${identity.launcherPath}"`,
    ]);
    expect(buildSchtasksDeleteArguments(identity.taskName)).toEqual([
      "/Delete",
      "/TN",
      identity.taskName,
      "/F",
    ]);
  });
});

describe("task XML ownership", () => {
  it("reads Command and Arguments and decodes XML entities", () => {
    const xml = `<Task><Actions><Exec><Command>wscript.exe</Command><Arguments>&quot;C:\\Program Files\\Haruyuki\\autostart\\abc.vbs&quot;</Arguments></Exec></Actions></Task>`;

    expect(parseScheduledTaskXml(xml)).toEqual({
      command: "wscript.exe",
      arguments: '"C:\\Program Files\\Haruyuki\\autostart\\abc.vbs"',
      launcher: "C:\\Program Files\\Haruyuki\\autostart\\abc.vbs",
    });
  });

  it("reads a legacy task that carries the whole path in Command", () => {
    const xml =
      "<Task><Actions><Exec><Command>C:\\Haruyuki\\bin\\schedule-tick.vbs</Command></Exec></Actions></Task>";

    expect(parseScheduledTaskXml(xml)?.launcher).toBe("C:\\Haruyuki\\bin\\schedule-tick.vbs");
  });

  it("returns null when the XML carries no executable action", () => {
    expect(parseScheduledTaskXml("<Task><Actions /></Task>")).toBeNull();
    expect(parseScheduledTaskXml("")).toBeNull();
  });

  it("compares paths case-insensitively and across separators", () => {
    expect(sameWindowsPath("C:\\Data\\X", "c:/data/x/")).toBe(true);
    expect(sameWindowsPath("C:\\Data\\X", "C:\\Data\\Y")).toBe(false);
  });
});

// ── Registration and isolation ─────────────────────────────────────

describe("registration", () => {
  it("writes the launcher and reads the task back as owned", async () => {
    const fake = createFakeScheduler();
    const identity = identityFor(HOME_WITH_SPACES);

    const result = await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    expect(result.outcome).toBe("registered");
    expect(result.status?.state).toBe("registered");
    expect(result.status?.owned).toBe(true);
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]?.path).toBe(identity.launcherPath);
    expect(fake.tasks.get(identity.taskName)).toBeDefined();
    expect(fake.writes[0]?.bytes[0]).toBe(0xff);
  });

  it("is idempotent for one home", async () => {
    const fake = createFakeScheduler();
    const identity = identityFor(HOME_WITH_SPACES);

    const first = await registerAutostart(fake.deps, identity, launcherInput(identity.home));
    const second = await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    expect(first.outcome).toBe("registered");
    expect(second.outcome).toBe("registered");
    expect(fake.createRuns()).toHaveLength(2);
    expect(fake.tasks.size).toBe(1);
    expect(fake.writes).toHaveLength(2);
    expect(new Set(fake.createRuns().map((args) => argumentOf(args, "/TN")))).toEqual(
      new Set([identity.taskName]),
    );
  });

  it("keeps two homes' registrations from overwriting each other", async () => {
    const fake = createFakeScheduler();
    const first = identityFor(HOME_WITH_SPACES);
    const second = identityFor(HOME_WITH_UNICODE);

    await registerAutostart(fake.deps, first, launcherInput(first.home));
    const firstXmlAfterRegistration = fake.tasks.get(first.taskName);

    await registerAutostart(fake.deps, second, launcherInput(second.home));

    expect(fake.tasks.size).toBe(2);
    expect(fake.tasks.get(first.taskName)).toBe(firstXmlAfterRegistration);
    expect((await readAutostartStatus(fake.deps, first)).state).toBe("registered");
    expect((await readAutostartStatus(fake.deps, second)).state).toBe("registered");
  });

  it("removes only the requested home's task", async () => {
    const fake = createFakeScheduler();
    const first = identityFor(HOME_WITH_SPACES);
    const second = identityFor(HOME_WITH_UNICODE);

    await registerAutostart(fake.deps, first, launcherInput(first.home));
    await registerAutostart(fake.deps, second, launcherInput(second.home));

    const removed = await removeAutostart(fake.deps, first);

    expect(removed.outcome).toBe("removed");
    expect(removed.status?.state).toBe("absent");
    expect(fake.deleteRuns()).toHaveLength(1);
    expect(argumentOf(fake.deleteRuns()[0] ?? [], "/TN")).toBe(first.taskName);
    expect(fake.tasks.has(first.taskName)).toBe(false);
    expect(fake.tasks.has(second.taskName)).toBe(true);
    expect((await readAutostartStatus(fake.deps, second)).state).toBe("registered");
  });

  it("reports an absent registration and removes nothing for it", async () => {
    const fake = createFakeScheduler();
    const identity = identityFor(HOME_WITH_SPACES);

    const status = await readAutostartStatus(fake.deps, identity);
    expect(status.state).toBe("absent");
    expect(status.fixedNameTask).toBe("absent");

    const removed = await removeAutostart(fake.deps, identity);
    expect(removed.outcome).toBe("already-absent");
    expect(fake.deleteRuns()).toHaveLength(0);
  });
});

// ── Ownership refusal ──────────────────────────────────────────────

describe("ownership refusal", () => {
  it("refuses to remove a task that points at another launcher", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const foreignLauncher = "D:\\Old\\autostart\\deadbeef.vbs";
    const fake = createFakeScheduler({
      tasks: { [identity.taskName]: taskXml(`wscript.exe "${foreignLauncher}"`) },
    });

    const status = await readAutostartStatus(fake.deps, identity);
    expect(status.state).toBe("stale");
    expect(status.owned).toBe(false);
    expect(status.registeredLauncher).toBe(foreignLauncher);

    const removed = await removeAutostart(fake.deps, identity);
    expect(removed.outcome).toBe("refused");
    expect(removed.detail).toMatch(/by hand/u);
    expect(fake.deleteRuns()).toHaveLength(0);
    expect(fake.writes).toHaveLength(0);
    expect(fake.tasks.has(identity.taskName)).toBe(true);
  });

  it("treats an access-denied query as unknown and refuses to remove", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const fake = createFakeScheduler({
      failQuery: () => ({
        code: 1,
        stdout: "",
        stderr: "ERROR: Access is denied.",
      }),
    });

    const status = await readAutostartStatus(fake.deps, identity);
    expect(status.state).toBe("unknown");
    expect(status.fixedNameTask).toBe("unknown");
    expect(status.detail).toMatch(/Access is denied/u);

    const removed = await removeAutostart(fake.deps, identity);
    expect(removed.outcome).toBe("refused");
    expect(fake.deleteRuns()).toHaveLength(0);
  });

  it("treats unreadable task XML as unknown instead of absent", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const fake = createFakeScheduler({
      tasks: { [identity.taskName]: "<Task><Actions /></Task>" },
    });

    const status = await readAutostartStatus(fake.deps, identity);
    expect(status.state).toBe("unknown");
    expect(status.detail).toMatch(/no executable action/u);

    const removed = await removeAutostart(fake.deps, identity);
    expect(removed.outcome).toBe("refused");
    expect(fake.deleteRuns()).toHaveLength(0);
  });

  it("fails registration when the task does not read back as owned", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const fake = createFakeScheduler({
      failQuery: () => ({
        code: 1,
        stdout: "",
        stderr: "ERROR: Access is denied.",
      }),
    });

    const result = await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    expect(result.outcome).toBe("failed");
    expect(result.status?.state).toBe("unknown");
    expect(result.detail).toMatch(/reported success/u);
  });
});

// ── The registered task's identity ─────────────────────────────────

describe("the registered task's identity", () => {
  it("reports the action, the run-as account and the period the task really has", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const fake = createFakeScheduler({
      tasks: {
        [identity.taskName]: registeredTaskXml(identity.launcherPath, {
          runAs: "CONTOSO\\example",
        }),
      },
    });

    const status = await readAutostartStatus(fake.deps, identity);

    // The pre-existing fields keep their meaning: state, ownership, the launcher
    // the task references and an empty detail for a healthy registration.
    expect(status.state).toBe("registered");
    expect(status.owned).toBe(true);
    expect(status.registeredLauncher).toBe(identity.launcherPath);
    expect(status.detail).toBe("");

    expect(status.registration?.action.command).toBe("wscript.exe");
    expect(status.registration?.action.launcher).toBe(identity.launcherPath);
    expect(status.registration?.principal.runAs).toBe("CONTOSO\\example");
    expect(status.registration?.principal.logonType).toBe("InteractiveToken");
    expect(status.registration?.trigger?.kind).toBe("TimeTrigger");
    expect(status.registration?.trigger?.repetition).toEqual({
      interval: "PT1M",
      duration: "P1D",
      stopAtDurationEnd: false,
    });
    expect(status.registration?.definitionEnabled).toBe(true);

    const summary = status.registration?.summary ?? "";
    expect(summary).toContain("CONTOSO\\example");
    expect(summary).toContain("repeats every PT1M");
    expect(summary).toContain("The task definition is enabled.");
  });

  it("reports a stale task's account and period and still refuses to delete it", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const foreignLauncher = "D:\\Old\\autostart\\deadbeef.vbs";
    const fake = createFakeScheduler({
      tasks: {
        [identity.taskName]: registeredTaskXml(foreignLauncher, {
          runAs: "CONTOSO\\other",
          interval: "PT5M",
        }),
      },
    });

    const status = await readAutostartStatus(fake.deps, identity);

    expect(status.state).toBe("stale");
    expect(status.owned).toBe(false);
    expect(status.registration?.principal.runAs).toBe("CONTOSO\\other");
    expect(status.registration?.trigger?.repetition?.interval).toBe("PT5M");
    expect(status.detail).toMatch(/by hand/u);

    const removed = await removeAutostart(fake.deps, identity);
    expect(removed.outcome).toBe("refused");
    expect(fake.deleteRuns()).toHaveLength(0);
  });

  it("does not present an absent task or a failed query as a definition", async () => {
    const identity = identityFor(HOME_WITH_SPACES);

    const absent = createFakeScheduler();
    expect((await readAutostartStatus(absent.deps, identity)).registration).toBeNull();

    const refused = createFakeScheduler({
      failQuery: () => ({ code: 1, stdout: "", stderr: "ERROR: Access is denied." }),
    });
    const status = await readAutostartStatus(refused.deps, identity);
    expect(status.state).toBe("unknown");
    expect(status.registration).toBeNull();
  });

  it("treats an unreadable payload as unknown rather than as a definition", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const fake = createFakeScheduler({
      tasks: { [identity.taskName]: "<Task><Actions /></Task>" },
    });

    const status = await readAutostartStatus(fake.deps, identity);

    expect(status.state).toBe("unknown");
    expect(status.registration).toBeNull();
  });

  it("says a registered task's account and period are unstated when its XML omits them", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const fake = createFakeScheduler();

    // The fake's own `/Create` stores only the action, which is the minimum a
    // task definition may carry; the identity facts are then unstated, not absent.
    await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    const status = await readAutostartStatus(fake.deps, identity);

    expect(status.state).toBe("registered");
    expect(status.registration?.principal.runAs).toBeNull();
    expect(status.registration?.trigger).toBeNull();
    expect(status.registration?.definitionEnabled).toBeNull();

    const summary = status.registration?.summary ?? "";
    expect(summary).toContain("does not state which account");
    expect(summary).toContain("stores no trigger");
    expect(summary).toContain("does not state whether the task definition is enabled");
  });
});

// ── Failures ───────────────────────────────────────────────────────

describe("failures", () => {
  it("gives an actionable message when Task Scheduler refuses access", async () => {
    const fake = createFakeScheduler({
      failCreate: { code: 1, stdout: "", stderr: "ERROR: Access is denied." },
    });
    const identity = identityFor(HOME_WITH_SPACES);

    const result = await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    expect(result.outcome).toBe("failed");
    expect(result.detail).toMatch(/refused access/u);
    expect(result.detail).toMatch(/retry/u);
    expect(result.status?.state).toBe("absent");
    expect(fake.tasks.size).toBe(0);
  });

  it("reports a failed delete and keeps the status truthful", async () => {
    const fake = createFakeScheduler({
      failDelete: { code: 1, stdout: "", stderr: "ERROR: Access is denied." },
    });
    const identity = identityFor(HOME_WITH_SPACES);
    await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    const removed = await removeAutostart(fake.deps, identity);

    expect(removed.outcome).toBe("failed");
    expect(removed.detail).toMatch(/refused access/u);
    expect(removed.status?.state).toBe("registered");
    expect(fake.tasks.has(identity.taskName)).toBe(true);
  });

  it("does not create a task when the runner cannot start", async () => {
    const fake = createFakeScheduler({ throwOn: "/Create" });
    const identity = identityFor(HOME_WITH_SPACES);

    const result = await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    expect(result.outcome).toBe("failed");
    expect(result.status).toBeNull();
    expect(result.detail).toMatch(/could not start/u);
    expect(result.detail).toMatch(/ENOENT/u);
  });

  it("makes no schtasks call when the launcher cannot be written", async () => {
    const fake = createFakeScheduler();
    const identity = identityFor(HOME_WITH_SPACES);
    const deps: AutostartDeps = {
      ...fake.deps,
      writeLauncher: () => {
        throw new Error("EACCES: permission denied");
      },
    };

    const result = await registerAutostart(deps, identity, launcherInput(identity.home));

    expect(result.outcome).toBe("failed");
    expect(result.status).toBeNull();
    expect(result.detail).toMatch(/EACCES/u);
    expect(result.detail).toMatch(/No scheduled task was created/u);
    expect(fake.runs).toHaveLength(0);
  });

  it("reports a failed delete as failed, not as removed", async () => {
    const fake = createFakeScheduler();
    const identity = identityFor(HOME_WITH_SPACES);
    await registerAutostart(fake.deps, identity, launcherInput(identity.home));

    const deps: AutostartDeps = {
      ...fake.deps,
      run: (args) => {
        if (args[0] === "/Delete") throw new Error("spawn schtasks failed");
        return fake.deps.run(args);
      },
    };

    const removed = await removeAutostart(deps, identity);

    expect(removed.outcome).toBe("failed");
    expect(removed.status?.state).toBe("registered");
    expect(removed.detail).toMatch(/could not start/u);
  });
});

// ── The engine's fixed-name task ───────────────────────────────────

describe("the engine's fixed-name task", () => {
  it("is observed but never created or deleted", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const legacyLauncher = `${HOME_WITH_SPACES}\\bin\\schedule-tick.vbs`;
    const fake = createFakeScheduler({
      tasks: {
        [AUTOSTART_FIXED_TASK_NAME]: taskXml(`wscript.exe "${legacyLauncher}"`),
      },
    });

    await registerAutostart(fake.deps, identity, launcherInput(identity.home));
    const status = await readAutostartStatus(fake.deps, identity);

    expect(status.fixedNameTask).toBe("present");
    expect(fake.createRuns().map((args) => argumentOf(args, "/TN"))).toEqual([identity.taskName]);

    const removed = await removeAutostart(fake.deps, identity);
    expect(removed.outcome).toBe("removed");
    expect(fake.deleteRuns().map((args) => argumentOf(args, "/TN"))).toEqual([identity.taskName]);
    expect(fake.tasks.has(AUTOSTART_FIXED_TASK_NAME)).toBe(true);
    expect(fake.tasks.size).toBe(1);
  });

  it("is not mistaken for the home's task when it is the only one present", async () => {
    const identity = identityFor(HOME_WITH_SPACES);
    const fake = createFakeScheduler({
      tasks: {
        [AUTOSTART_FIXED_TASK_NAME]: taskXml(
          `wscript.exe "${HOME_WITH_SPACES}\\bin\\schedule-tick.vbs"`,
        ),
      },
    });

    const status = await readAutostartStatus(fake.deps, identity);
    expect(status.state).toBe("absent");
    expect(status.fixedNameTask).toBe("present");
  });
});
