/**
 * The memory-folder command: the window it opens and the sentence each refusal
 * produces.
 *
 * The editor is a double, not a running window. The command's whole input from
 * the editor is the read-only directory query and the probe; what these cases
 * pin is that a readable folder and a folder that is not there, not readable or
 * not reported each end in their own sentence, and that the window call is made
 * for a new window and never for the window that is already open.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { ShellLog } from "../log.js";
import {
  COMMAND_OPEN_MEMORY_FOLDER,
  createOpenMemoryFolderCommand,
  MEMORY_FOLDER_NOTICES,
  MEMORY_FOLDER_OPEN_OPTIONS,
  type MemoryDirectoryQuery,
  type MemoryDirectoryReading,
  type MemoryFolderCommandDeps,
  type MemoryFolderProbe,
  type MemoryFolderRefusalCode,
  type MemoryFolderUriLike,
} from "../memory-folder-command.js";

/** The memory folder one ready reading names. */
const MEMORY = "J:\\engine-home\\agents\\agent-ada\\memory";

/** The same folder with the other separator a POSIX machine reports. */
const POSIX_MEMORY = "/home/engine/agents/agent-ada/memory";

/** The module's own source, for the claims about the calls it cannot make. */
const SOURCE = readFileSync(new URL("../memory-folder-command.ts", import.meta.url), "utf8");

/** One fake URI, with the path it was built from kept for the assertions. */
interface FakeUri extends MemoryFolderUriLike {
  readonly path: string;
}

/**
 * Build one fake URI.
 *
 * @param path the absolute path the URI names
 * @returns the URI double
 */
function uriOf(path: string): FakeUri {
  return { path, toString: () => `file:///${path.replace(/\\/gu, "/")}` };
}

/** A log that keeps the codes and failures a case asserts on. */
function recordingLog(): ShellLog & { readonly codes: string[]; readonly failures: string[] } {
  const codes: string[] = [];
  const failures: string[] = [];

  return {
    codes,
    failures,
    write: () => undefined,
    event: (code) => {
      codes.push(code);
    },
    failure: (code) => {
      failures.push(code);
    },
    show: () => undefined,
    droppedLines: 0,
  };
}

/** The fake editor: the window call the command may make and the one it may not. */
interface FakeEditor {
  /** Every folder list the editor was asked to change. Must stay empty. */
  readonly workspaceFolderChanges: unknown[][];
  /** The fake folder-list call, which only a different design would use. */
  updateWorkspaceFolders(...args: unknown[]): boolean;
}

/**
 * Build the fake editor.
 *
 * @returns the double, with the call this command must never reach
 */
function fakeEditor(): FakeEditor {
  const workspaceFolderChanges: unknown[][] = [];

  return {
    workspaceFolderChanges,
    updateWorkspaceFolders(...args: unknown[]): boolean {
      workspaceFolderChanges.push(args);

      return true;
    },
  };
}

/** One harness: the command, the editor call it made and its log. */
interface FolderHarness {
  readonly run: () => Promise<
    Awaited<ReturnType<ReturnType<typeof createOpenMemoryFolderCommand>>>
  >;
  readonly notified: string[];
  readonly opened: { readonly uri: FakeUri; readonly options: unknown }[];
  readonly probed: string[];
  readonly editor: FakeEditor;
  readonly log: ShellLog & { readonly codes: string[]; readonly failures: string[] };
}

/**
 * Build the memory-folder command over one reading and one probe.
 *
 * @param reading what the read-only query answers, or the error it throws
 * @param probe what the probe answers, or the error it throws
 * @param openThrows the window call's own failure
 * @returns the harness
 */
function folderHarness(
  reading: MemoryDirectoryReading | Error,
  probe: MemoryFolderProbe | Error = { kind: "directory" },
  openThrows?: unknown,
): FolderHarness {
  const notified: string[] = [];
  const opened: { uri: FakeUri; options: unknown }[] = [];
  const probed: string[] = [];
  const editor = fakeEditor();
  const log = recordingLog();

  const directory: MemoryDirectoryQuery = {
    read: async () => {
      if (reading instanceof Error) throw reading;

      return reading;
    },
  };

  const deps: MemoryFolderCommandDeps = {
    directory,
    toUri: uriOf,
    openFolder: async (uri, options) => {
      if (openThrows !== undefined) throw openThrows;

      opened.push({ uri: uri as FakeUri, options });
    },
    probe: async (path) => {
      probed.push(path);

      if (probe instanceof Error) throw probe;

      return probe;
    },
    notify: (message) => {
      notified.push(message);
    },
    log,
  };

  return { run: createOpenMemoryFolderCommand(deps), notified, opened, probed, editor, log };
}

describe("the memory-folder command", () => {
  it("opens the memory folder in a window of its own, never in the current one", async () => {
    const harness = folderHarness({ kind: "ready", directory: MEMORY });

    await expect(harness.run()).resolves.toEqual({ kind: "opened", directory: MEMORY });

    expect(harness.opened).toHaveLength(1);
    expect(harness.opened[0]?.uri.path).toBe(MEMORY);
    expect(harness.opened[0]?.options).toBe(MEMORY_FOLDER_OPEN_OPTIONS);
    expect(harness.opened[0]?.options).toEqual({ forceNewWindow: true });
    expect(Object.keys(harness.opened[0]?.options as object)).toEqual(["forceNewWindow"]);
    expect(Object.isFrozen(MEMORY_FOLDER_OPEN_OPTIONS)).toBe(true);
    // The one behaviour this command exists to avoid: pushing the folder into
    // the open workspace changes what global search and source control walk.
    expect(harness.editor.workspaceFolderChanges).toEqual([]);
    expect(harness.notified).toEqual([]);
  });

  it("does not name the folder-list call at all", () => {
    expect(SOURCE).not.toContain("updateWorkspaceFolders");
    expect(SOURCE).not.toContain("forceReuseWindow");
  });

  it("accepts the POSIX spelling of the same folder", async () => {
    const harness = folderHarness({ kind: "ready", directory: POSIX_MEMORY });

    await expect(harness.run()).resolves.toEqual({ kind: "opened", directory: POSIX_MEMORY });
  });

  it.each([["NO_ENGINE"], ["NO_AGENT"], ["STORE_OFF"], ["NOT_REPORTED"]] as const)(
    "says which fact the read-only query could not supply: %s",
    async (code) => {
      const harness = folderHarness({ kind: "unavailable", code });

      await expect(harness.run()).resolves.toMatchObject({ kind: "refused", code });
      expect(harness.notified).toEqual([MEMORY_FOLDER_NOTICES[code]]);
      expect(harness.probed).toEqual([]);
      expect(harness.opened).toEqual([]);
      expect(harness.log.codes).toEqual(["MEMORY_FOLDER_REFUSED"]);
    },
  );

  it("refuses when the read-only query itself failed", async () => {
    const harness = folderHarness(new Error("the command channel closed"));

    await expect(harness.run()).resolves.toMatchObject({ code: "READ_FAILED" });
    expect(harness.notified).toEqual([MEMORY_FOLDER_NOTICES.READ_FAILED]);
    expect(harness.log.failures).toEqual(["MEMORY_FOLDER_READ_FAILED"]);
    expect(harness.opened).toEqual([]);
  });

  it.each([
    ["a relative path", "agents/agent-ada/memory"],
    ["an empty path", ""],
  ])("refuses %s the engine reported", async (_case, directory) => {
    const harness = folderHarness({ kind: "ready", directory });

    await expect(harness.run()).resolves.toMatchObject({ code: "INVALID_PATH" });
    expect(harness.notified).toEqual([MEMORY_FOLDER_NOTICES.INVALID_PATH]);
    expect(harness.probed).toEqual([]);
    expect(harness.opened).toEqual([]);
  });

  it("says a folder that is not on disk is missing", async () => {
    const harness = folderHarness({ kind: "ready", directory: MEMORY }, { kind: "missing" });

    await expect(harness.run()).resolves.toMatchObject({ code: "NOT_FOUND" });
    expect(harness.notified).toEqual([MEMORY_FOLDER_NOTICES.NOT_FOUND]);
    expect(harness.probed).toEqual([MEMORY]);
    expect(harness.opened).toEqual([]);
  });

  it("says the system denied access to the folder", async () => {
    const harness = folderHarness({ kind: "ready", directory: MEMORY }, { kind: "denied" });

    await expect(harness.run()).resolves.toMatchObject({ code: "PERMISSION" });
    expect(harness.notified).toEqual([MEMORY_FOLDER_NOTICES.PERMISSION]);
    expect(harness.opened).toEqual([]);
  });

  it("tells a file apart from a folder", async () => {
    const harness = folderHarness({ kind: "ready", directory: MEMORY }, { kind: "not-directory" });

    await expect(harness.run()).resolves.toMatchObject({ code: "NOT_A_DIRECTORY" });
    expect(harness.notified).toEqual([MEMORY_FOLDER_NOTICES.NOT_A_DIRECTORY]);
  });

  it("reports a probe that could not answer, keeping what the error proves", async () => {
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });

    await expect(
      folderHarness({ kind: "ready", directory: MEMORY }, denied).run(),
    ).resolves.toMatchObject({ code: "PERMISSION" });
    await expect(
      folderHarness({ kind: "ready", directory: MEMORY }, new Error("no answer")).run(),
    ).resolves.toMatchObject({ code: "PROBE_FAILED" });
  });

  it("reports a window the editor could not open", async () => {
    const harness = folderHarness(
      { kind: "ready", directory: MEMORY },
      { kind: "directory" },
      new Error("the editor is closing"),
    );

    await expect(harness.run()).resolves.toMatchObject({ code: "OPEN_FAILED" });
    expect(harness.notified).toEqual([MEMORY_FOLDER_NOTICES.OPEN_FAILED]);
    expect(harness.log.failures).toEqual(["MEMORY_FOLDER_OPEN_FAILED"]);
  });
});

describe("the memory-folder vocabulary", () => {
  it("has one non-empty sentence for every refusal it can produce", () => {
    const codes: readonly MemoryFolderRefusalCode[] = [
      "NO_ENGINE",
      "NO_AGENT",
      "STORE_OFF",
      "NOT_REPORTED",
      "READ_FAILED",
      "INVALID_PATH",
      "NOT_FOUND",
      "NOT_A_DIRECTORY",
      "PERMISSION",
      "PROBE_FAILED",
      "OPEN_FAILED",
    ];

    for (const code of codes) {
      expect(MEMORY_FOLDER_NOTICES[code].length).toBeGreaterThan(0);
    }
  });

  it("names the command the manifest declares", () => {
    expect(COMMAND_OPEN_MEMORY_FOLDER).toBe("haruyuki.openMemoryFolder");
  });
});
