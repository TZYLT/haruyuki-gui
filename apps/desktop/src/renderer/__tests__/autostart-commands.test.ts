/**
 * The desktop pane's `/schedule autostart` section, driven end to end over a
 * fake `schtasks` runner: the section's transport, the main-process autostart
 * route and the host the settings page mounts.
 *
 * The cases pin what this shell decides on its own:
 *
 * - the status receipt in all three states, including the one a failed query
 *   produces: `unknown` reaches the page as unknown and never as "not
 *   registered", which is why the reading on the wire carries the machine's own
 *   verdict beside the switch answer;
 * - a status runs no `/Create` and no `/Delete`;
 * - a write is answered from the read-back, and a refusal keeps the host's
 *   sentence and the state the machine still holds;
 * - an unreachable route keeps the reader's line instead of claiming a state.
 *
 * No task is registered, changed or removed: every machine call goes to the
 * injected runner, and the IPC handler is the route's own.
 */

import { describe, expect, it } from "vitest";

import {
  AUTOSTART_FIXED_TASK_NAME,
  createAutostartIdentity,
  type AutostartRunResult,
  type AutostartRunner,
} from "@haruyuki/core/supervision";
import {
  SCHEDULE_AUTOSTART_PATH,
  SCHEDULE_AUTOSTART_USAGE,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import { AUTOSTART_RUN_CHANNEL, decodeAutostartRunReply } from "../../shared/channels/autostart.js";
import { registerAutostartIpc, type AutostartIpcMain } from "../../main/runtime/autostart-ipc.js";
import { createAutostartHost } from "../../main/supervision/autostart-host.js";
import { buildAutostartCommandSection } from "../autostart-commands.js";

/** The home every case acts for. */
const HOME = "C:\\Users\\Ada\\Haruyuki";

/** The shell's userData directory: launchers live under it. */
const USER_DATA = "C:\\Users\\Ada\\AppData\\Haruyuki";

/** The identity the core plan derives for {@link HOME}. */
const IDENTITY = createAutostartIdentity({
  home: HOME,
  userDataDir: USER_DATA,
  resolveRealPath: (path) => path,
});

/** What one machine call answered. */
function result(code: number, stdout = "", stderr = ""): AutostartRunResult {
  return { code, stdout, stderr };
}

/** The `/Query /XML` answer for a task pointing at one launcher. */
function taskXml(launcherPath: string): string {
  return `<Task><Actions><Exec><Command>wscript.exe</Command><Arguments>"${launcherPath}"</Arguments></Exec></Actions></Task>`;
}

/** The diagnostic `schtasks` writes when a task does not exist. */
function missingTask(): AutostartRunResult {
  return result(1, "", "ERROR: The system cannot find the file specified.");
}

/** What the shell's own task currently holds. */
type OwnTask = "registered" | "stale" | "absent" | "unknown";

/** One fake machine, keyed by the `schtasks` verb it was asked for. */
interface Machine {
  own: OwnTask;
  /** Whether `/Create` is refused by Task Scheduler. */
  createDenied: boolean;
  /** Whether the engine's fixed-name task is present. */
  fixed: boolean;
  readonly calls: (readonly string[])[];
  readonly writes: string[];
}

/** @param overrides the state this case starts from @returns a fresh machine */
function machine(overrides: Partial<Machine> = {}): Machine {
  return {
    own: "absent",
    createDenied: false,
    fixed: false,
    calls: [],
    writes: [],
    ...overrides,
  };
}

/** @param fake one machine @returns the runner the host is built over */
function runnerOf(fake: Machine): AutostartRunner {
  return (args) => {
    (fake.calls as (readonly string[])[]).push([...args]);

    const taskIndex = args.indexOf("/TN");
    const taskName = taskIndex === -1 ? "" : (args[taskIndex + 1] ?? "");

    if (args[0] === "/Query") {
      if (taskName === AUTOSTART_FIXED_TASK_NAME) {
        return fake.fixed ? result(0, taskXml(IDENTITY.launcherPath)) : missingTask();
      }

      switch (fake.own) {
        case "registered":
          return result(0, taskXml(IDENTITY.launcherPath));
        case "stale":
          return result(0, taskXml("C:\\Elsewhere\\launcher.vbs"));
        case "absent":
          return missingTask();
        case "unknown":
          return result(1, "", "ERROR: Access is denied.");
      }
    }

    if (args[0] === "/Create") {
      if (fake.createDenied) return result(1, "", "ERROR: Access is denied.");

      fake.own = "registered";
      return result(0);
    }

    if (args[0] === "/Delete") {
      fake.own = "absent";
      return result(0);
    }

    throw new Error(`the fake machine does not answer ${String(args[0])}`);
  };
}

/** One pane section wired to the route, over a fake machine. */
interface Chain {
  readonly run: (args: string) => Promise<ReloadCommandResult>;
  readonly ask: (payload: unknown) => Promise<unknown>;
}

/**
 * Build the whole chain: the renderer's section, the preload bridge it asks on,
 * the main-process route and the host the settings page's switch drives.
 *
 * @param fake one machine
 * @returns the section's run and a raw bridge call for the wire assertions
 */
function chainOf(fake: Machine): Chain {
  const host = createAutostartHost({
    runner: runnerOf(fake),
    writeLauncher: (path) => {
      fake.writes.push(path);
    },
    homeOf: () => HOME,
    readEnabled: () => false,
    platform: "win32",
    userDataDir: USER_DATA,
    resolveRealPath: (path) => path,
    electronExecutable: "C:\\Program Files\\Haruyuki\\Haruyuki.exe",
    engineEntry: "C:\\Program Files\\Haruyuki\\engine.js",
  });

  const handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
  const ipc: AutostartIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };

  registerAutostartIpc(ipc, host);

  const invoke = (channel: string, payload?: unknown): Promise<unknown> => {
    if (channel !== AUTOSTART_RUN_CHANNEL) {
      throw new Error(`the section asked on an unexpected channel: ${channel}`);
    }

    const handler = handlers.get(channel);

    if (handler === undefined) throw new Error("the autostart route is not installed");

    return Promise.resolve(handler({}, payload));
  };

  const section = buildAutostartCommandSection({ bridge: { invoke } });

  if (section?.run === undefined) throw new Error("the autostart section was not built");

  return {
    run: (args) =>
      section.run?.(SCHEDULE_AUTOSTART_PATH, args) ?? Promise.reject(new Error("no run")),
    ask: (payload) => invoke(AUTOSTART_RUN_CHANNEL, payload),
  };
}

/** @param answer one run @returns its receipt text, failing on a refusal */
function outputOf(answer: ReloadCommandResult): string {
  if (answer.kind !== "completed" || answer.output === null) {
    throw new Error(`expected a receipt, got ${answer.kind}`);
  }

  return answer.output;
}

/** @param answer one run @returns its refusal sentence, failing on a receipt */
function reasonOf(answer: ReloadCommandResult): string {
  if (answer.kind !== "refused") throw new Error(`expected a refusal, got ${answer.kind}`);

  return answer.reason ?? "";
}

describe("the desktop autostart section", () => {
  it("advertises the tree's path and nothing else", () => {
    const section = buildAutostartCommandSection({
      bridge: { invoke: () => Promise.resolve(null) },
    });

    expect(section?.supports?.(SCHEDULE_AUTOSTART_PATH)).toBe(true);
    expect(section?.supports?.("schedule list")).toBe(false);
  });

  it("is not built without a bridge", () => {
    expect(buildAutostartCommandSection({ bridge: null })).toBeUndefined();
  });
});

describe("the status word", () => {
  it("reports a home with no task as not registered, changing nothing", async () => {
    const fake = machine();
    const chain = chainOf(fake);
    const text = outputOf(await chain.run("status"));

    expect(text).toContain("not registered");
    expect(text).not.toContain("unknown");
    expect(fake.calls.every((args) => args[0] === "/Query")).toBe(true);
  });

  it("reports a registered home as registered", async () => {
    const text = outputOf(await chainOf(machine({ own: "registered" })).run("status"));

    expect(text).toContain("registered");
    expect(text).not.toContain("unknown");
  });

  it("reports a failed query as unknown, never as a missing task", async () => {
    const text = outputOf(await chainOf(machine({ own: "unknown" })).run("status"));

    expect(text).toContain("unknown");
    expect(text).not.toContain("not registered");
    // The plan's own diagnostic crossed the wire and the receipt quotes it.
    expect(text).toContain("ERROR: Access is denied.");
  });

  it("carries the machine's verdict on the wire beside the switch answer", async () => {
    const chain = chainOf(machine({ own: "unknown" }));
    const reply = decodeAutostartRunReply(await chain.ask({ operation: "read" }));

    expect(reply?.ok).toBe(true);

    if (reply?.ok !== true) throw new Error("the route answered no reading");

    expect(reply.reading.enabled).toBe(false);
    expect(reply.reading.state).toBe("unknown");
  });
});

describe("the write words", () => {
  it("registers a home and answers from the read-back", async () => {
    const fake = machine();
    const text = outputOf(await chainOf(fake).run("on"));

    expect(text).toContain("on");
    expect(text).toContain(HOME);
    expect(fake.writes[0]).toBe(IDENTITY.launcherPath);
    expect(fake.own).toBe("registered");
  });

  it("keeps the host's sentence when registration is refused", async () => {
    const fake = machine({ createDenied: true });
    const reason = reasonOf(await chainOf(fake).run("on"));

    expect(reason).toContain("Access is denied");
    expect(fake.own).toBe("absent");
  });

  it("removes this home's task and answers off", async () => {
    const fake = machine({ own: "registered" });
    const text = outputOf(await chainOf(fake).run("off"));

    expect(text).toContain("off");
    expect(fake.own).toBe("absent");
  });

  it("refuses to remove a task it cannot prove it wrote", async () => {
    const fake = machine({ own: "stale" });
    const reason = reasonOf(await chainOf(fake).run("off"));

    expect(reason).toContain("C:\\Elsewhere\\launcher.vbs");
    expect(fake.calls.some((args) => args[0] === "/Delete")).toBe(false);
  });

  it("quotes the diagnostic when the query failed", async () => {
    const reason = reasonOf(await chainOf(machine({ own: "unknown" })).run("on"));

    expect(reason).toContain("ERROR: Access is denied.");
    expect(reason).not.toContain("not registered");
  });
});

describe("the lines that cannot run", () => {
  it("refuses a bare path instead of choosing a state change", async () => {
    const reason = reasonOf(await chainOf(machine()).run(""));

    expect(reason).toBe(SCHEDULE_AUTOSTART_USAGE);
  });

  it("keeps the reader's line when the route cannot be reached", async () => {
    const section = buildAutostartCommandSection({
      bridge: {
        invoke: () => Promise.reject(new Error("the window is closing")),
      },
    });

    const answer = await section?.run?.(SCHEDULE_AUTOSTART_PATH, "status");

    expect(answer?.kind).toBe("refused");
    expect(answer?.kind === "refused" ? answer.reason : "").toContain("the window is closing");
  });
});
