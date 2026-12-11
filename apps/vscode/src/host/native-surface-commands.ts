/**
 * Registration of the four editor-surface commands.
 *
 * Why this file exists
 *   The activation is a composition root with a line budget. Four commands are
 *   built the same way -- one command module turns the editor's own calls into a
 *   handler, the activation binds those calls -- so repeating the same shape four
 *   times there would spend the budget on a list that only grows. Here the four
 *   are one call, and a fifth editor surface is one row.
 *
 * Why the registration call is injected
 *   Registering needs the editor's command API, and this module is reachable from
 *   a plain `node` test. The activation binds the call, so the module that decides
 *   which ids exist is the one module that never imports `vscode`.
 *
 * Why the dependencies are passed as the command modules' own shapes
 *   Each command module states what it needs, and this file deliberately does not
 *   restate it: a wrapper type here would be a second copy of the same four ports,
 *   and the two would drift the first time a command learns a new one. The only
 *   member added here is the diagnostic sink, which every command shares.
 */

import type { ShellLog } from "./log.js";
import {
  COMMAND_OPEN_MEMORY_FOLDER,
  createOpenMemoryFolderCommand,
  type MemoryFolderCommandDeps,
} from "./memory-folder-command.js";
import {
  COMMAND_OPEN_DIFF,
  COMMAND_OPEN_FILE_IN_EDITOR,
  createOpenDiffCommand,
  createOpenFileInEditorCommand,
  type NativeDiffCommandDeps,
  type NativeFileCommandDeps,
} from "./native-file-commands.js";
import {
  COMMAND_OPEN_TERMINAL,
  createOpenTerminalCommand,
  type OpenTerminalCommandDeps,
} from "./terminal-command.js";

/** One registration the caller owns, narrowed to its subscription list. */
export interface EditorSurfaceRegistration {
  dispose(): void;
}

/** What the activation hands the registration. */
export interface EditorSurfaceCommandOptions {
  /** The editor's `registerCommand`, bound by the activation. */
  readonly register: (
    command: string,
    handler: (argument?: unknown) => unknown,
  ) => EditorSurfaceRegistration;
  /** The terminal command's editor and session ports. */
  readonly terminal: Omit<OpenTerminalCommandDeps, "log">;
  /** The memory-folder command's read-only directory and window ports. */
  readonly memoryFolder: Omit<MemoryFolderCommandDeps, "log">;
  /** The two file commands' editor and probe ports. */
  readonly file: Omit<NativeFileCommandDeps, "log">;
  /** The diff command's editor and probe ports. */
  readonly diff: Omit<NativeDiffCommandDeps, "log">;
  /** Diagnostic sink, shared by the four commands. */
  readonly log?: ShellLog;
}

/**
 * Build and register the terminal, memory-folder, file and diff commands.
 *
 * The order is the manifest's, so a reader comparing the two lists sees one
 * sequence rather than four.
 *
 * @param options the editor's registration call and each command's own ports
 * @returns one registration per command, in the order the commands were built
 */
export function registerEditorSurfaceCommands(
  options: EditorSurfaceCommandOptions,
): readonly EditorSurfaceRegistration[] {
  const { log } = options;
  const report = log === undefined ? {} : { log };

  return [
    options.register(
      COMMAND_OPEN_TERMINAL,
      createOpenTerminalCommand({ ...options.terminal, ...report }),
    ),
    options.register(
      COMMAND_OPEN_MEMORY_FOLDER,
      createOpenMemoryFolderCommand({ ...options.memoryFolder, ...report }),
    ),
    options.register(
      COMMAND_OPEN_FILE_IN_EDITOR,
      createOpenFileInEditorCommand({ ...options.file, ...report }),
    ),
    options.register(COMMAND_OPEN_DIFF, createOpenDiffCommand({ ...options.diff, ...report })),
  ];
}
