/**
 * The panel's `/schedule autostart` dispatcher, driven over the real host and a
 * fake `schtasks` runner.
 *
 * The cases pin what this shell decides on its own:
 *
 * - the status receipt in all three states, including the one a failed query
 *   produces: `unknown` is answered as unknown and never as "not registered";
 * - a read runs no `/Create` and no `/Delete`, so a status never changes a task;
 * - a write is answered from the read-back the plan made, and a refused
 *   registration or removal keeps the host's own sentence and the state the
 *   machine still holds;
 * - a build with no port answers the sentence the settings link answers with,
 *   and a line with no word is refused instead of defaulting to a write.
 *
 * No task is registered, changed or removed: every machine call goes to the
 * injected runner.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import {
  AUTOSTART_FIXED_TASK_NAME,
  createAutostartIdentity,
  type AutostartRunResult,
  type AutostartRunner,
} from "@haruyuki/core/supervision";
import type { AutostartActions } from "@haruyuki/ui";

import { AUTOSTART_UNAVAILABLE_SENTENCE } from "../autostart-actions.js";
import {
  AUTOSTART_COMMAND_OWNER,
  AUTOSTART_COMMAND_PATHS,
  createAutostartCommandDispatch,
  createAutostartCommandOwner,
} from "../autostart-command-dispatch.js";
import { createAutostartHost } from "../autostart-host.js";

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
  /** Whether `/Delete` is refused by Task Scheduler. */
  deleteDenied: boolean;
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
    deleteDenied: false,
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
      if (fake.deleteDenied) return result(1, "", "ERROR: Access is denied.");

      fake.own = "absent";
      return result(0);
    }

    throw new Error(`the fake machine does not answer ${String(args[0])}`);
  };
}

/** @param fake one machine @returns the host the settings link would install */
function hostOf(fake: Machine): AutostartActions {
  return createAutostartHost({
    runner: runnerOf(fake),
    writeLauncher: (path) => {
      fake.writes.push(path);
    },
    homeOf: async () => HOME,
    platform: "win32",
    userDataDir: USER_DATA,
    resolveRealPath: (path) => path,
    electronExecutable: "C:\\Program Files\\Haruyuki\\Haruyuki.exe",
    engineEntryOf: async () => ({ ok: true, bundlePath: "C:\\Program Files\\Haruyuki\\engine.js" }),
    confirm: async () => true,
  });
}

/** Run one line through the dispatcher. */
async function run(fake: Machine, args: string): Promise<CommandReply> {
  const dispatch = createAutostartCommandDispatch({ port: () => hostOf(fake) });

  return dispatch.run(
    { agentId: "agent-ada", conversationId: "conv-1" },
    AUTOSTART_COMMAND_PATHS.autostart,
    args,
  );
}

/** @param reply one answer @returns its receipt text, failing on a refusal */
function outputOf(reply: CommandReply): string {
  if (!reply.ok) throw new Error(`expected a receipt, got a refusal: ${reply.detail ?? ""}`);

  const data = reply.completion === "answered" ? (reply.data as { output?: unknown }) : null;

  if (typeof data?.output !== "string") throw new Error("the answer carried no receipt");

  return data.output;
}

/** @param reply one answer @returns its refusal sentence, failing on a receipt */
function detailOf(reply: CommandReply): string {
  if (reply.ok) throw new Error("expected a refusal, got a receipt");

  return reply.detail ?? "";
}

describe("the autostart path", () => {
  it("names the tree's own spelling and its own owner", () => {
    expect(AUTOSTART_COMMAND_PATHS.autostart).toBe("schedule autostart");
    expect(createAutostartCommandOwner().owner).toBe(AUTOSTART_COMMAND_OWNER);
  });

  it("carries only its own path", () => {
    const dispatch = createAutostartCommandDispatch({ port: () => null });

    expect(dispatch.handles("schedule autostart")).toBe(true);
    expect(dispatch.handles("schedule list")).toBe(false);
  });
});

describe("the status word", () => {
  it("reports a home with no task as not registered", async () => {
    const fake = machine();
    const text = outputOf(await run(fake, "status"));

    expect(text).toContain("not registered");
    expect(text).not.toContain("unknown");
    expect(fake.calls.every((args) => args[0] === "/Query")).toBe(true);
  });

  it("reports a registered home as registered", async () => {
    const text = outputOf(await run(machine({ own: "registered" }), "status"));

    expect(text).toContain("registered");
    expect(text).not.toContain("unknown");
  });

  it("reports a failed query as unknown, never as a missing task", async () => {
    const text = outputOf(await run(machine({ own: "unknown" }), "status"));

    expect(text).toContain("unknown");
    expect(text).not.toContain("not registered");
    // The plan's own diagnostic is quoted verbatim.
    expect(text).toContain("ERROR: Access is denied.");
  });

  it("names the other launcher a stale task runs", async () => {
    const text = outputOf(await run(machine({ own: "stale" }), "status"));

    expect(text).toContain("another launcher");
    expect(text).toContain("C:\\Elsewhere\\launcher.vbs");
  });

  it("changes nothing, not even when a task is present", async () => {
    const fake = machine({ own: "registered" });

    await run(fake, "status");

    expect(fake.calls.map((args) => args[0])).toEqual(["/Query", "/Query"]);
    expect(fake.writes).toHaveLength(0);
  });
});

describe("the write words", () => {
  it("registers a home and answers with the state it read back", async () => {
    const fake = machine();
    const text = outputOf(await run(fake, "on"));

    expect(text).toContain("on");
    expect(text).toContain(HOME);
    expect(fake.calls.some((args) => args[0] === "/Create")).toBe(true);
    expect(fake.writes[0]).toBe(IDENTITY.launcherPath);
    expect(fake.own).toBe("registered");
  });

  it("keeps the host's sentence when registration is refused", async () => {
    const fake = machine({ createDenied: true });
    const detail = detailOf(await run(fake, "on"));

    expect(detail).toContain("Access is denied");
    expect(detail).toContain("refused access");
    expect(fake.own).toBe("absent");
  });

  it("removes this home's task and answers off", async () => {
    const fake = machine({ own: "registered" });
    const text = outputOf(await run(fake, "off"));

    expect(text).toContain("off");
    expect(fake.calls.filter((args) => args[0] === "/Delete")).toHaveLength(1);
    expect(fake.own).toBe("absent");
  });

  it("refuses to remove a task it cannot prove it wrote", async () => {
    const fake = machine({ own: "stale" });
    const detail = detailOf(await run(fake, "off"));

    expect(detail).toContain("runs");
    expect(detail).toContain("C:\\Elsewhere\\launcher.vbs");
    expect(fake.calls.some((args) => args[0] === "/Delete")).toBe(false);
  });

  it("answers unknown when the query failed, and quotes the diagnostic", async () => {
    const detail = detailOf(await run(machine({ own: "unknown" }), "on"));

    expect(detail).toContain("ERROR: Access is denied.");
    expect(detail).not.toContain("not registered");
  });
});

describe("the lines that cannot run", () => {
  it("refuses a bare path instead of choosing a state change", async () => {
    const detail = detailOf(await run(machine(), ""));

    expect(detail).toContain("usage: /schedule autostart on|off|status");
  });

  it("refuses a word the tree does not declare", async () => {
    const detail = detailOf(await run(machine(), "enable"));

    expect(detail).toContain("usage: /schedule autostart");
  });

  it("answers the settings link's sentence when this build has no port", async () => {
    const dispatch = createAutostartCommandDispatch({ port: () => null });
    const reply = await dispatch.run(
      { agentId: "agent-ada", conversationId: "conv-1" },
      AUTOSTART_COMMAND_PATHS.autostart,
      "status",
    );

    expect(reply.ok).toBe(false);
    expect(reply.ok === false ? reply.detail : "").toBe(AUTOSTART_UNAVAILABLE_SENTENCE);
  });
});
