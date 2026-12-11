/**
 * The four editor-surface commands: the ids they are registered under, the order
 * the manifest lists them in, and one call through each binding.
 *
 * What the command modules decide -- the refusal chain, the sentences, the
 * ownership rules -- is pinned in their own suites. This file pins the seam those
 * modules cannot see: that the composition root's registration reaches all four
 * ids, and that each handler actually uses the ports it was given rather than the
 * editor's global state.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { ShellLog } from "../log.js";
import {
  COMMAND_OPEN_MEMORY_FOLDER,
  MEMORY_FOLDER_NOTICES,
  type MemoryFolderUriLike,
} from "../memory-folder-command.js";
import {
  COMMAND_OPEN_DIFF,
  COMMAND_OPEN_FILE_IN_EDITOR,
  type NativeUriLike,
} from "../native-file-commands.js";
import { registerEditorSurfaceCommands } from "../native-surface-commands.js";
import { COMMAND_OPEN_TERMINAL } from "../terminal-command.js";

/** One directory that exists for the duration of this file. */
const WORKSPACE = mkdtempSync(join(tmpdir(), "haruyuki-native-commands-"));

afterAll(() => {
  rmSync(WORKSPACE, { recursive: true, force: true });
});

/** A log that records the codes it was handed. */
function recorder(): { readonly log: ShellLog; readonly codes: string[] } {
  const codes: string[] = [];

  return {
    codes,
    log: {
      write: () => undefined,
      event: (code) => {
        codes.push(code);
      },
      failure: () => undefined,
      show: () => undefined,
      droppedLines: 0,
    },
  };
}

/** The editor side of one registration, with every call recorded. */
function harness() {
  const commands = new Map<string, (argument?: unknown) => unknown>();
  const notices: string[] = [];
  const opened: { readonly uri: string; readonly forceNewWindow: boolean }[] = [];
  const terminals: {
    readonly name: string;
    readonly cwd: string;
    readonly shows: number;
    readonly options: unknown;
  }[] = [];
  const documents: { readonly uri: string; readonly preview: boolean }[] = [];
  const diffs: { readonly left: string; readonly right: string; readonly title: string }[] = [];
  const { log, codes } = recorder();

  const uriOf = (path: string): NativeUriLike & MemoryFolderUriLike => ({
    toString: () => `file://${path}`,
  });

  const registrations = registerEditorSurfaceCommands({
    register: (command, handler) => {
      commands.set(command, handler);

      return {
        dispose() {
          commands.delete(command);
        },
      };
    },
    terminal: {
      createTerminal: (options) => {
        const record = { name: options.name, cwd: options.cwd, shows: 0, options };

        terminals.push(record);

        return {
          name: options.name,
          creationOptions: options,
          show() {
            record.shows += 1;
          },
        };
      },
      terminals: () => terminals as never,
      workspaceFolders: () => [{ uri: { fsPath: WORKSPACE } }],
      notify: (message) => {
        notices.push(message);
      },
    },
    memoryFolder: {
      directory: {
        read: async () => ({ kind: "unavailable", code: "NO_ENGINE" }),
      },
      toUri: uriOf,
      openFolder: async (uri, options) => {
        opened.push({ uri: uri.toString(), forceNewWindow: options.forceNewWindow });
      },
      probe: async () => ({ kind: "directory" }),
      notify: (message) => {
        notices.push(message);
      },
    },
    file: {
      toUri: uriOf,
      probe: async () => ({ kind: "file", size: 12 }),
      showDocument: async (uri, options) => {
        documents.push({ uri: uri.toString(), preview: options.preview });
      },
      notify: (message) => {
        notices.push(message);
      },
    },
    diff: {
      toUri: uriOf,
      probe: async () => ({ kind: "file", size: 12 }),
      diff: async (left, right, title) => {
        diffs.push({ left: left.toString(), right: right.toString(), title });
      },
      notify: (message) => {
        notices.push(message);
      },
    },
    log,
  });

  return {
    commands,
    registrations,
    notices,
    opened,
    terminals,
    documents,
    diffs,
    codes,
  };
}

describe("registerEditorSurfaceCommands: the registrations", () => {
  it("registers the four ids in the manifest's order", () => {
    const { commands, registrations } = harness();

    expect([...commands.keys()]).toEqual([
      COMMAND_OPEN_TERMINAL,
      COMMAND_OPEN_MEMORY_FOLDER,
      COMMAND_OPEN_FILE_IN_EDITOR,
      COMMAND_OPEN_DIFF,
    ]);
    expect(registrations).toHaveLength(4);
  });

  it("releases every registration it took", () => {
    const { commands, registrations } = harness();

    for (const registration of registrations) registration.dispose();

    expect(commands.size).toBe(0);
  });
});

describe("registerEditorSurfaceCommands: the bindings", () => {
  it("opens a terminal in the workspace folder through the injected call", async () => {
    const { commands, terminals } = harness();

    const outcome = await commands.get(COMMAND_OPEN_TERMINAL)?.();

    expect(outcome).toMatchObject({ kind: "opened", focused: false });
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.cwd).toBe(WORKSPACE);
    expect(terminals[0]?.shows).toBe(1);
  });

  it("shows the memory folder's own refusal when no engine is connected", async () => {
    const { commands, notices, opened } = harness();

    const outcome = await commands.get(COMMAND_OPEN_MEMORY_FOLDER)?.();

    expect(outcome).toEqual({ kind: "refused", code: "NO_ENGINE", directory: "" });
    expect(opened).toHaveLength(0);
    expect(notices).toEqual([MEMORY_FOLDER_NOTICES.NO_ENGINE]);
  });

  it("opens one file in the editor without a preview", async () => {
    const { commands, documents } = harness();
    const path = join(WORKSPACE, "notes.md");

    await commands.get(COMMAND_OPEN_FILE_IN_EDITOR)?.(path);

    expect(documents).toEqual([{ uri: `file://${path}`, preview: false }]);
  });

  it("opens a diff of the two named sides", async () => {
    const { commands, diffs } = harness();
    const left = join(WORKSPACE, "old.md");
    const right = join(WORKSPACE, "new.md");

    await commands.get(COMMAND_OPEN_DIFF)?.({
      left: { path: left, label: "before" },
      right: { path: right, label: "after" },
    });

    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.left).toBe(`file://${left}`);
    expect(diffs[0]?.right).toBe(`file://${right}`);
    expect(diffs[0]?.title).toContain("before");
    expect(diffs[0]?.title).toContain("after");
  });

  it("hands the shared log to each command", async () => {
    const { commands, codes } = harness();

    // A refused call is the cheapest way to make a command report.
    await commands.get(COMMAND_OPEN_FILE_IN_EDITOR)?.();

    expect(codes).toContain("NATIVE_FILE_REFUSED");
  });
});
