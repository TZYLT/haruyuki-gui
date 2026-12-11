/**
 * The terminal command: which directory it opens, and how it refuses.
 *
 * The editor is a double, not a running window. The command's whole input from
 * the editor is the argument a caller passes, the window's folder list, the open
 * terminals and the notification surface, so one harness binds those and
 * records what the command did with them. The directory checks run against a
 * real temporary tree: the default reader is the filesystem, and a case that
 * stubbed it would prove nothing about the refusal a user sees.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import type { ShellLog } from "../log.js";
import {
  COMMAND_OPEN_TERMINAL,
  createOpenTerminalCommand,
  type OpenTerminalCommand,
  type OpenTerminalCommandDeps,
  type TerminalLike,
  type TerminalStartOptions,
  type TerminalWorkspaceFolderLike,
} from "../terminal-command.js";

/** One terminal the harness handed back, and what the command did to it. */
interface FakeTerminal extends TerminalLike {
  readonly show: Mock<() => void>;
  readonly sendText: Mock<() => void>;
}

/** A log that keeps the codes a case asserts on. */
function recordingLog(): ShellLog & { readonly codes: string[] } {
  const codes: string[] = [];

  return {
    codes,
    write: () => undefined,
    event: (code) => {
      codes.push(code);
    },
    failure: (code) => {
      codes.push(code);
    },
    show: () => undefined,
    droppedLines: 0,
  };
}

/** Root of the temporary tree every directory in these cases lives under. */
let root = "";

/** A workspace folder that exists. */
let workspace = "";

/** A directory inside the workspace folder. */
let insideWorkspace = "";

/** A directory outside the workspace folder. */
let outsideWorkspace = "";

/** An absolute path where nothing exists. */
let missing = "";

/** An absolute path that exists but is a file. */
let file = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "haruyuki-terminal-"));
  workspace = join(root, "workspace");
  insideWorkspace = join(workspace, "src");
  outsideWorkspace = join(root, "elsewhere");
  missing = join(root, "missing");
  file = join(root, "notes.txt");

  mkdirSync(workspace, { recursive: true });
  mkdirSync(insideWorkspace, { recursive: true });
  mkdirSync(outsideWorkspace, { recursive: true });
  writeFileSync(file, "not a directory");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** What one harness case may replace; everything else has a working default. */
interface HarnessOptions {
  /** The session reader; absent means the composition root supplied none. */
  readonly session?: () => string | null | Promise<string | null>;
  /** The window's open terminals; defaults to none. */
  readonly terminals?: readonly FakeTerminal[];
  /** The window's folders; `null` means no folder is open, absent means the default folder. */
  readonly folders?: readonly TerminalWorkspaceFolderLike[] | null;
  /** What `createTerminal` throws instead of answering. */
  readonly createError?: Error;
}

/** One bound command and everything it did. */
interface Harness {
  readonly run: OpenTerminalCommand;
  /** Every terminal the command asked the editor to create. */
  readonly created: TerminalStartOptions[];
  /** Every terminal the editor double handed back. */
  readonly made: FakeTerminal[];
  /** Every sentence the command showed, in order. */
  readonly messages: string[];
  readonly log: ShellLog & { readonly codes: string[] };
}

/**
 * Bind the command over the doubles.
 *
 * @param options what this case replaces
 * @returns the command and its recorders
 */
function harness(options: HarnessOptions = {}): Harness {
  const created: TerminalStartOptions[] = [];
  const made: FakeTerminal[] = [];
  const messages: string[] = [];
  const log = recordingLog();
  const terminals = options.terminals ?? [];
  const folders: readonly TerminalWorkspaceFolderLike[] | undefined =
    options.folders === undefined
      ? [{ uri: { fsPath: workspace } }]
      : (options.folders ?? undefined);

  const deps: OpenTerminalCommandDeps = {
    createTerminal: (start) => {
      if (options.createError !== undefined) throw options.createError;

      created.push(start);

      const terminal: FakeTerminal = {
        name: start.name,
        creationOptions: { cwd: start.cwd },
        show: vi.fn<() => void>(),
        sendText: vi.fn<() => void>(),
      };

      made.push(terminal);

      return terminal;
    },
    terminals: () => terminals,
    workspaceFolders: () => folders,
    ...(options.session === undefined ? {} : { sessionWorkingDirectory: options.session }),
    notify: (message) => {
      messages.push(message);
    },
    log,
  };

  return { run: createOpenTerminalCommand(deps), created, made, messages, log };
}

/** Build one open terminal in a directory the editor records. */
function existingTerminal(name: string, cwd?: string): FakeTerminal {
  return {
    name,
    creationOptions: cwd === undefined ? {} : { cwd },
    show: vi.fn<() => void>(),
    sendText: vi.fn<() => void>(),
  };
}

describe("the terminal command", () => {
  it("declares the command id", () => {
    expect(COMMAND_OPEN_TERMINAL).toBe("haruyuki.openTerminal");
  });

  it("opens a terminal in the session working directory and shows it", async () => {
    const command = harness({ session: () => insideWorkspace });

    const outcome = await command.run();

    expect(outcome).toEqual({
      kind: "opened",
      directory: insideWorkspace,
      source: "session",
      focused: false,
    });
    expect(command.created).toHaveLength(1);
    expect(command.created[0]).toEqual({
      name: `Haruyuki: ${basename(insideWorkspace)}`,
      cwd: insideWorkspace,
    });
    // Nothing is injected into the shell: the editor runs the user's profile and
    // integrates its own shell support, and no `cd` is typed into the buffer.
    expect(Object.keys(command.created[0] ?? {}).sort()).toEqual(["cwd", "name"]);
    expect(command.made[0]?.show).toHaveBeenCalledTimes(1);
    expect(command.made[0]?.sendText).not.toHaveBeenCalled();
    // The directory is inside the workspace folder, so there is nothing to explain.
    expect(command.messages).toEqual([]);
  });

  it("reads the session directory when the command runs, not when it is built", async () => {
    let current: string | null = insideWorkspace;
    const command = harness({ session: () => current });

    current = outsideWorkspace;

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "opened", directory: outsideWorkspace });
    expect(command.created[0]?.cwd).toBe(outsideWorkspace);
  });

  it("falls back to the workspace folder when the session has no directory", async () => {
    const command = harness({ session: () => null });

    const outcome = await command.run();

    expect(outcome).toEqual({
      kind: "opened",
      directory: workspace,
      source: "workspace",
      focused: false,
    });
    expect(command.created[0]?.cwd).toBe(workspace);
    expect(command.messages).toEqual([]);
  });

  it("falls back to the workspace folder when no session reader is configured", async () => {
    const command = harness();

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "opened", directory: workspace, source: "workspace" });
    expect(command.created[0]?.cwd).toBe(workspace);
  });

  it("falls back to the workspace folder and says so when the session directory is gone", async () => {
    const command = harness({ session: () => missing });

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "opened", directory: workspace, source: "workspace" });
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain(missing);
    expect(command.messages[0]).toContain("workspace folder");
  });

  it("focuses an existing terminal recorded in the same directory", async () => {
    const existing = existingTerminal("bash", insideWorkspace);
    const command = harness({ session: () => insideWorkspace, terminals: [existing] });

    const outcome = await command.run();

    expect(existing.show).toHaveBeenCalledTimes(1);
    expect(command.created).toEqual([]);
    expect(command.messages).toEqual([]);
    expect(outcome).toMatchObject({ kind: "opened", focused: true, directory: insideWorkspace });
  });

  it("focuses an existing terminal with the same name when its directory is not exposed", async () => {
    const existing = existingTerminal(`Haruyuki: ${basename(insideWorkspace)}`);
    const command = harness({ session: () => insideWorkspace, terminals: [existing] });

    const outcome = await command.run();

    expect(existing.show).toHaveBeenCalledTimes(1);
    expect(command.created).toEqual([]);
    expect(outcome).toMatchObject({ focused: true });
  });

  it("does not treat a same-named terminal in another directory as the duplicate", async () => {
    const elsewhere = existingTerminal(`Haruyuki: ${basename(insideWorkspace)}`, outsideWorkspace);
    const command = harness({ session: () => insideWorkspace, terminals: [elsewhere] });

    const outcome = await command.run();

    expect(elsewhere.show).not.toHaveBeenCalled();
    expect(command.created).toHaveLength(1);
    expect(command.created[0]?.cwd).toBe(insideWorkspace);
    expect(outcome).toMatchObject({ focused: false });
  });

  it("opens the directory a caller names", async () => {
    const command = harness({ session: () => outsideWorkspace });

    const outcome = await command.run(insideWorkspace);

    expect(command.created[0]?.cwd).toBe(insideWorkspace);
    expect(outcome).toMatchObject({ kind: "opened", source: "argument", focused: false });
  });

  it("opens the directory a caller names inside a request object", async () => {
    const command = harness();

    const outcome = await command.run({ cwd: insideWorkspace });

    expect(command.created[0]?.cwd).toBe(insideWorkspace);
    expect(outcome).toMatchObject({ kind: "opened", source: "argument" });
  });

  it("refuses a relative directory instead of resolving it", async () => {
    const command = harness({ session: () => insideWorkspace });

    const outcome = await command.run(join("relative", "dir"));

    expect(outcome).toMatchObject({ kind: "refused", code: "NOT_ABSOLUTE" });
    expect(command.created).toEqual([]);
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain("absolute path");
  });

  it("refuses a directory that does not exist", async () => {
    const command = harness({ session: () => insideWorkspace });

    const outcome = await command.run(missing);

    expect(outcome).toMatchObject({ kind: "refused", code: "MISSING_DIRECTORY" });
    expect(command.created).toEqual([]);
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain(missing);
    expect(command.messages[0]).toContain("no directory");
  });

  it("refuses a path that is a file rather than a directory", async () => {
    const command = harness({ session: () => insideWorkspace });

    const outcome = await command.run(file);

    expect(outcome).toMatchObject({ kind: "refused", code: "NOT_A_DIRECTORY" });
    expect(command.created).toEqual([]);
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain(file);
    expect(command.messages[0]).toContain("not a directory");
  });

  it("refuses an argument that is not a path", async () => {
    const command = harness({ session: () => insideWorkspace });

    const outcome = await command.run({ cwd: 42 });

    expect(outcome).toMatchObject({ kind: "refused", code: "BAD_ARGUMENT" });
    expect(command.created).toEqual([]);
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain("argument");
  });

  it("refuses when neither a session directory nor a workspace folder exists", async () => {
    const command = harness({ session: () => null, folders: [] });

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "refused", code: "NO_DIRECTORY" });
    expect(command.created).toEqual([]);
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain("no working directory");
  });

  it("explains a session directory outside the workspace folder", async () => {
    const command = harness({ session: () => outsideWorkspace });

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "opened", source: "session" });
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain(outsideWorkspace);
    expect(command.messages[0]).toContain("outside the workspace");
  });

  it("explains a session directory in a window with no folder open", async () => {
    const command = harness({ session: () => outsideWorkspace, folders: null });

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "opened", source: "session" });
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain("No workspace folder is open");
    expect(command.messages[0]).toContain(outsideWorkspace);
  });

  it("survives a session read that throws by falling back to the folder", async () => {
    const command = harness({
      session: () => {
        throw new Error("the settings channel is gone");
      },
    });

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "opened", source: "workspace", directory: workspace });
    expect(command.messages).toEqual([]);
    expect(command.log.codes).toContain("OPEN_TERMINAL_SESSION_DIRECTORY_FAILED");
  });

  it("reports a shell the editor refused to create", async () => {
    const command = harness({
      session: () => insideWorkspace,
      createError: new Error("no shell is configured"),
    });

    const outcome = await command.run();

    expect(outcome).toMatchObject({ kind: "refused", code: "CREATE_FAILED" });
    expect(command.created).toEqual([]);
    expect(command.messages).toHaveLength(1);
    expect(command.messages[0]).toContain("no shell is configured");
  });
});
