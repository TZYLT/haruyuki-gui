/**
 * The memory store's owner entry for the panel command chain.
 *
 * ## Why this is its own module
 *
 * The chain is assembled once, in the activation, from an array of owner entries.
 * The two memory-store words need three editor facts — the modal a write asks
 * through, the storage root a reset's copy is written under, and the clock that
 * stamps it — and all three belong to the editor rather than to the dispatcher.
 * Keeping them here means `./memory-command-store.ts` stays free of `vscode`, so its
 * words, its questions and its receipts run in a plain node test, and the
 * activation only names the entry.
 *
 * ## Why the storage root is read at run time
 *
 * It is a closure over `context.globalStorageUri.fsPath` rather than a captured
 * string: the folder is created when the command runs, which may be long after
 * activation, and a profile that moved must not leave the reset's copy in the old
 * profile's directory. The backup host is composed per press for the same reason.
 *
 * ## Why only an explicit label is a yes
 *
 * A dismissed dialog, a closed editor and a failed `showWarningMessage` all answer
 * `undefined`. Treating any of them as consent would send a destructive write
 * nobody agreed to, so the answer is compared against the one label the dialog
 * offers.
 */

import * as vscode from "vscode";

import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  createMemoryCommandDispatch,
  MEMORY_COMMAND_OWNER,
  type MemoryCommandOwner,
} from "./memory-command-store.js";
import { createMemoryResetBackupHost } from "./memory-backup-store.js";
import type { ShellLog } from "./log.js";

/** The one label a confirmation must return to count as a yes. */
export const MEMORY_CONFIRM_LABEL = "Confirm";

/** What one activation supplies to the memory store's owner entry. */
export interface MemoryCommandOwnerDeps {
  /** The live connection and its command invoker. */
  readonly source: AgentCommandSource;
  /** The extension context the reset's backup directory is derived from. */
  readonly context: Pick<vscode.ExtensionContext, "globalStorageUri">;
  /** Diagnostic sink: codes only. */
  readonly log: ShellLog;
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the live connection, the context and the log sink
 * @returns the owner id and the dispatcher read when a path is routed
 */
export function createMemoryCommandOwner(deps: MemoryCommandOwnerDeps): MemoryCommandOwner {
  return {
    owner: MEMORY_COMMAND_OWNER,
    current: () =>
      createMemoryCommandDispatch({
        source: deps.source,
        confirm: async (question) =>
          (await vscode.window.showWarningMessage(
            question,
            { modal: true },
            MEMORY_CONFIRM_LABEL,
          )) === MEMORY_CONFIRM_LABEL,
        backup: createMemoryResetBackupHost(deps.context.globalStorageUri.fsPath),
        log: (code, detail) => deps.log.event(code, detail),
      }),
  };
}
