/**
 * The feedback command's owner entry for the panel command chain.
 *
 * ## Why this is its own module
 *
 * The chain is assembled once, in the activation, from an array of owner entries.
 * The feedback dispatcher takes its editor facts as arguments -- the storage root
 * the report is written under, the app and editor versions, and the reveal
 * command -- and all of them are editor facts. Keeping that composition here means
 * `./feedback-command-dispatch.ts` stays free of `vscode`, its fence and its
 * receipts are testable in a plain node process, and the activation only names the
 * entry.
 *
 * ## Why the reveal is the editor's own command
 *
 * "Open location" must show the reader the folder this shell wrote to, not open a
 * link or a document: `revealFileInOS` is the workbench command that shows a path
 * in the operating system's file manager. The panel never names the path; the
 * dispatcher computes it from the storage root and hands it here, so a modified
 * page cannot turn the receipt into an "open anything" verb.
 *
 * ## Why the storage root is read at run time
 *
 * It is a closure over `context.globalStorageUri.fsPath` rather than a captured
 * string: the folder is created when the command runs, which may be long after
 * activation, and a profile that moved must not leave the report in the old
 * profile's directory.
 */

import * as vscode from "vscode";

import { APP_VERSION } from "../shared/version.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  createFeedbackCommandDispatch,
  type FeedbackCommandDispatch,
} from "./feedback-command-dispatch.js";
import { feedbackAppFactsOf } from "./feedback-export.js";
import type { ShellLog } from "./log.js";

/** What the activation supplies for the feedback command. */
export interface FeedbackCommandOwnerDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /**
   * The extension context, narrowed to the one member this command reads.
   *
   * `globalStorageUri` is the extension's own machine-local data directory, which
   * VS Code creates for this extension specifically: the report belongs under it,
   * not in a home directory the reader never named. It is read through the context
   * when the command runs, so a profile that moved cannot leave a later report in
   * the old profile's directory.
   */
  readonly context: Pick<vscode.ExtensionContext, "globalStorageUri">;
  /** The shell's log handle; codes only, never a path or a report line. */
  readonly log?: ShellLog;
}

/** The one owner entry the chain registers. */
export interface FeedbackCommandOwner {
  /** The owner id the action table's row names. */
  readonly owner: "feedback";
  /** The dispatcher, read when a path is routed. */
  readonly current: () => FeedbackCommandDispatch;
}

/**
 * Show one folder in the operating system's file manager.
 *
 * @param folder the absolute folder the dispatcher computed
 * @returns the workbench command's answer, which carries nothing this shell reads
 */
async function revealFolder(folder: string): Promise<unknown> {
  // `executeCommand` answers a `Thenable`, which an async function turns into the
  // promise the dispatcher awaits; the answer itself is not this shell's.
  return await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(folder));
}

/**
 * Build the feedback owner entry over the live shell.
 *
 * @param deps the command source, the storage root and an optional log handle
 * @returns the entry the panel command chain registers
 */
export function createFeedbackCommandOwner(deps: FeedbackCommandOwnerDeps): FeedbackCommandOwner {
  const dispatch = createFeedbackCommandDispatch({
    source: deps.source,
    storageRoot: () => deps.context.globalStorageUri.fsPath,
    app: () =>
      feedbackAppFactsOf({
        appVersion: APP_VERSION,
        editorVersion: vscode.version,
        locale: vscode.env.language,
      }),
    reveal: revealFolder,
    ...(deps.log === undefined
      ? {}
      : { log: (code: string, detail?: Record<string, unknown>) => deps.log?.event(code, detail) }),
  });

  return { owner: "feedback", current: () => dispatch };
}
