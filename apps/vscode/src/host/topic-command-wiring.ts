/**
 * The topic commands' owner entry for the panel command chain.
 *
 * ## Why this is its own module
 *
 * The chain is assembled once, in the activation, from an array of owner entries.
 * The topic dispatcher needs three things the dispatch module deliberately takes as
 * arguments -- the live command source, the conversation's working directory and
 * the file writer -- and two of them are editor facts: the working directory is the
 * first workspace folder (the same one the engine child is started in) and the
 * writer is the editor's own modals and file system. Keeping that composition here
 * means the dispatch module stays free of `vscode`, and the activation only names
 * the entry.
 *
 * ## Why the folder is read at run time
 *
 * The reader may open a different folder, or none, after activation. A path
 * captured at startup would resolve a relative `--out` against a directory the
 * reader has left, so the accessor is read when the command runs.
 */

import * as vscode from "vscode";

import type { AgentCommandSource } from "./agent-command-owner.js";
import { createTopicCommandDispatch, type TopicCommandDispatch } from "./topic-command-dispatch.js";
import { createVscodeExplicitTargetSaveFile } from "./topic-command-export.js";

/** What the activation supplies for the topic commands. */
export interface TopicCommandOwnerDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Override for the conversation's directory; the workspace folder by default. */
  readonly workingDirectory?: () => string | null;
}

/** The one owner entry the chain registers. */
export interface TopicCommandOwner {
  /** The owner id the action table's rows name. */
  readonly owner: "topic";
  /** The dispatcher, read when a path is routed. */
  readonly current: () => TopicCommandDispatch;
}

/**
 * The folder a relative `--out` resolves against.
 *
 * The first workspace folder is the directory the engine child runs in, so it is
 * the one the reader's conversation belongs to. A window with none answers `null`,
 * and the command then refuses a relative target instead of guessing a base.
 *
 * @returns the absolute directory, or `null`
 */
function workspaceDirectory(): string | null {
  const folder = vscode.workspace.workspaceFolders?.[0];

  return folder === undefined ? null : folder.uri.fsPath;
}

/**
 * Build the topic owner entry over the live shell.
 *
 * @param deps the command source and an optional diagnostic sink
 * @returns the entry the panel command chain registers
 */
export function createTopicCommandOwner(deps: TopicCommandOwnerDeps): TopicCommandOwner {
  const workingDirectory = deps.workingDirectory ?? workspaceDirectory;

  const dispatch = createTopicCommandDispatch({
    source: deps.source,
    workingDirectory,
    saveFileFor: (target, guard) => createVscodeExplicitTargetSaveFile(target, guard),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  return { owner: "topic", current: () => dispatch };
}
