/**
 * The panel's maintenance feedback command: one local, masked diagnostics report.
 *
 * ## What the command is
 *
 * `/maintenance feedback` writes exactly one report into the folder this shell
 * documents (see `./feedback-export.ts`), answers the receipt with the absolute
 * path, the byte count and the shared masked-content description, and sends
 * nothing anywhere. There is no verb that would: the whole module reaches the
 * file system and the shell's own log, and no network member exists for it to
 * use.
 *
 * ## Why the report is built by the shared module
 *
 * The report text, the masking of credentials and absolute paths, the byte
 * budgets and the one-sentence content description already live in the core
 * maintenance module, which the desktop shell's export uses. This module chooses
 * the folder, composes this host's facts and turns the written file into the
 * panel's receipt; it owns no masking rule of its own, so a word that is masked in
 * one shell's report is masked in the other's.
 *
 * ## Why the binding is checked here as well as at the channel
 *
 * The panel channel has already matched the pair a page names against its own
 * binding. This dispatcher checks the same facts again, because a fake source in a
 * test does not have to, and because two more facts decide whether a write may
 * happen: the live connection the report would describe, and the activation the
 * page captured it under. A report written while no connection is live would
 * describe an engine nobody is talking to; a report written after the connection
 * moved would describe the wrong one, so both are refused with the host's own
 * sentence and no file is created.
 *
 * ## Why the folder is never taken from the panel
 *
 * The panel names words after the path, never a location. Opening a folder is the
 * same command's second form, and the only folder it can open is the one this host
 * computes from its own storage root -- a page-supplied path would turn the
 * receipt into a general "open anything on this machine" verb.
 *
 * The shared command tree declares no argument window for this path today, so the
 * second form is not yet reachable from the panel input (any trailing word is
 * refused by the tree's argument check). The host carries it anyway so that a tree
 * which declares the word reaches a host that already opens only its own folder.
 *
 * ## Why a failed write is a refusal
 *
 * A write that threw before the file existed proves nothing was written, so the
 * receipt is a refusal carrying the operating system's own sentence and the
 * reader's line stays in front of them. An answer this host cannot read is not
 * treated as a refusal: the file may exist, and inviting a retry would write a
 * second report.
 */

import {
  createFeedbackReport,
  describeFeedbackContent,
  type CommandReply,
  type FeedbackAppFacts,
  type FeedbackEngineFacts,
} from "@haruyuki/core";

import {
  PANEL_COMMAND_ARGS_LIMIT,
  type PanelCommandDispatch,
  type PanelCommandScope,
} from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  ensureFeedbackFolder,
  feedbackFolderOf,
  NO_CRASH_RECORDS,
  NO_RECORDED_LOG,
  writeFeedbackReport,
} from "./feedback-export.js";

/** The canonical tree path this dispatcher carries. */
export const FEEDBACK_COMMAND_PATH = "maintenance feedback";

/** The word that opens the folder the reports are written to. */
export const FEEDBACK_OPEN_ARGUMENT = "open";

/** Every canonical path this dispatcher carries. */
export const FEEDBACK_COMMAND_PATHS = Object.freeze({
  feedback: FEEDBACK_COMMAND_PATH,
} as const);

/**
 * The paths the panel's action table must carry for this command to arrive.
 *
 * Exported so the table reads this module instead of spelling the path a second
 * time: the advertised list and the accepted list cannot drift.
 */
export const FEEDBACK_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze([
  FEEDBACK_COMMAND_PATH,
]);

/** The usage line an argument this command does not take is refused with. */
export const FEEDBACK_USAGE = `usage: /${FEEDBACK_COMMAND_PATH} | /${FEEDBACK_COMMAND_PATH} ${FEEDBACK_OPEN_ARGUMENT}`;

/** The sentence a report with no connection behind it is refused with. */
const NOT_BOUND =
  "the feedback report was not written because this pane is not bound to a live engine connection. Run the command again once the panel is bound.";

/** The sentence a report whose activation moved is refused with. */
const MOVED =
  "the connection moved since this page read it, so the feedback report was not written. Run the command again once the panel is bound to the live connection.";

/** What the dispatcher needs from the extension host. */
export interface FeedbackCommandDispatchDeps {
  /** The live connection, read at run time. */
  readonly source: AgentCommandSource;
  /** `context.globalStorageUri.fsPath`, read at run time. */
  readonly storageRoot: () => string;
  /** The app and editor facts, read at run time. */
  readonly app: () => FeedbackAppFacts;
  /** Reveal one absolute folder to the reader; the editor's own command. */
  readonly reveal: (folder: string) => Promise<unknown> | unknown;
  /** Clock, injected so a test can pin the report's name. */
  readonly now?: () => Date;
  /** Diagnostic sink; codes and counters only, never a path or a log line. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the maintenance feedback command. */
export interface FeedbackCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** One live connection, as the fence needs it. */
interface LiveConnection {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
}

/** @param value any thrown value @returns one English ASCII sentence */
function describeError(value: unknown): string {
  if (value instanceof Error) {
    return value.message === "" ? value.name : value.message;
  }

  try {
    return String(value);
  } catch {
    return "unknown error";
  }
}

/** @param detail the English diagnostic @returns one refusal that proves no write */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** @param detail the English diagnostic @returns the bad-request refusal */
function badPayload(detail: string): CommandReply {
  return { ok: false, code: "COMMAND_BAD_PAYLOAD", detail };
}

/** @param value any value @returns whether it is a usable id */
function isId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * The receipt one written report is drawn with.
 *
 * English machine text, like the rest of a maintenance receipt: the sentence a
 * reader can also check in the shell log, and the absolute path first so it can be
 * copied. It says plainly that nothing left this machine, because that is the one
 * fact a reader of a diagnostics file needs before sharing it.
 *
 * @param report where the file is, how large it is and what it holds
 * @returns the receipt the input area draws
 */
export function feedbackExportReceipt(report: {
  readonly path: string;
  readonly bytes: number;
  readonly description: string;
}): string {
  const description =
    report.description === ""
      ? "contents: the shell's own diagnostics records"
      : report.description;

  return [
    `saved a local feedback report to ${report.path} (${String(report.bytes)} bytes)`,
    description,
    "nothing was sent anywhere; this file stays on this machine.",
  ].join("\n");
}

/**
 * The receipt one revealed folder is drawn with.
 *
 * @param folder the absolute path the host opened
 * @returns the receipt line
 */
export function feedbackRevealReceipt(folder: string): string {
  return `opened the local feedback folder: ${folder}`;
}

/**
 * The engine facts a report states, from the connection it was written under.
 *
 * The connection the panel is bound to is the only engine fact this host can
 * read without asking the engine a question: the version and protocol fields are
 * left out of the report's "stated" list rather than filled with a number nobody
 * measured.
 *
 * @param connection the live connection the fence accepted
 * @returns the engine facts the shared builder takes
 */
function engineFactsOf(connection: LiveConnection): FeedbackEngineFacts {
  return {
    version: null,
    protocolVersion: null,
    backend: null,
    watchdog: connection.phase,
    degradations: null,
  };
}

/**
 * The live connection, or `null` when the host cannot name one.
 *
 * A connection that is not `connected`, a blank home or a generation that is not
 * a positive integer is "no binding": the report would describe something other
 * than the engine the reader is working in.
 *
 * @param source the extension host's workspace source
 * @returns the connection the fence accepted, or `null`
 */
function liveConnectionOf(source: AgentCommandSource): LiveConnection | null {
  try {
    const connection = source.connection();

    if (connection.phase !== "connected") return null;
    if (typeof connection.home !== "string" || connection.home === "") return null;
    if (!Number.isSafeInteger(connection.generation) || connection.generation < 1) return null;

    return { home: connection.home, generation: connection.generation, phase: connection.phase };
  } catch {
    return null;
  }
}

/**
 * The connection this run may be filed under, or the refusal that stops it.
 *
 * The three questions are ordered from the cheapest: the pair the panel named, the
 * connection the host is serving, and the activation the page captured. Each
 * answer is a sentence the reader can act on, and none of them is reachable after
 * a file was created.
 *
 * @param scope the binding the panel channel verified
 * @param connection the live connection, or `null` when the host cannot name one
 * @returns the accepted connection, or the refusal that proves nothing was written
 */
function boundConnection(
  scope: PanelCommandScope,
  connection: LiveConnection | null,
): LiveConnection | CommandReply {
  if (!isId(scope.agentId)) return badPayload("the command named no agent.");
  if (!isId(scope.conversationId)) return badPayload("the command named no conversation.");
  if (connection === null) return refused(NOT_BOUND);

  const origin = scope.origin;

  if (origin === undefined) return connection;

  if (
    origin.homeId !== connection.home ||
    origin.connectionGeneration !== String(connection.generation)
  ) {
    return refused(MOVED);
  }

  return connection;
}

/**
 * Build the panel's maintenance feedback command over the live child.
 *
 * @param deps the connection, the storage root, the facts and the reveal command
 * @returns the dispatcher the panel command chain registers
 */
export function createFeedbackCommandDispatch(
  deps: FeedbackCommandDispatchDeps,
): FeedbackCommandDispatch {
  /**
   * @param code the diagnostic code @param detail optional structured fields
   * @returns nothing; a broken sink never fails a command
   */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  }

  /** Write one report and answer where it went. */
  async function exportReport(
    scope: PanelCommandScope,
    connection: LiveConnection,
  ): Promise<CommandReply> {
    const at = deps.now === undefined ? new Date() : deps.now();

    try {
      const folder = feedbackFolderOf(deps.storageRoot());
      const built = createFeedbackReport({
        generatedAt: at,
        app: deps.app(),
        engine: engineFactsOf(connection),
        scope: {
          agentId: scope.agentId,
          conversationId: scope.conversationId,
          home: connection.home,
          generation: connection.generation,
        },
        log: NO_RECORDED_LOG,
        crashRecords: NO_CRASH_RECORDS,
      });
      const written = await writeFeedbackReport(folder, built.fileName, built.text);

      report("FEEDBACK_REPORT_WRITTEN", { bytes: written.bytes });

      return {
        ok: true,
        completion: "answered",
        data: {
          path: written.path,
          bytes: written.bytes,
          output: feedbackExportReceipt({
            path: written.path,
            bytes: written.bytes,
            description: describeFeedbackContent(built.summary),
          }),
        },
      };
    } catch (error) {
      report("FEEDBACK_REPORT_WRITE_FAILED");

      return refused(`the feedback report could not be written: ${describeError(error)}`);
    }
  }

  /** Reveal the folder the reports are written to. */
  async function revealFolder(): Promise<CommandReply> {
    let folder: string;

    try {
      folder = await ensureFeedbackFolder(deps.storageRoot());
    } catch (error) {
      report("FEEDBACK_FOLDER_CREATE_FAILED");

      return refused(`the feedback folder could not be created: ${describeError(error)}`);
    }

    try {
      await deps.reveal(folder);
    } catch (error) {
      report("FEEDBACK_FOLDER_REVEAL_FAILED");

      return refused(`the feedback folder could not be opened: ${describeError(error)}`);
    }

    report("FEEDBACK_FOLDER_REVEALED");

    return { ok: true, completion: "answered", data: { output: feedbackRevealReceipt(folder) } };
  }

  return {
    handles(path: string): boolean {
      return path === FEEDBACK_COMMAND_PATH;
    },

    async run(scope, path, args): Promise<CommandReply> {
      if (path !== FEEDBACK_COMMAND_PATH) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this dispatcher does not carry that path",
        };
      }

      if (typeof args !== "string" || args.length > PANEL_COMMAND_ARGS_LIMIT) {
        return badPayload("the command carried unreadable arguments.");
      }

      const words = args.trim();

      if (words !== "" && words !== FEEDBACK_OPEN_ARGUMENT) return refused(FEEDBACK_USAGE);

      const bound = boundConnection(scope, liveConnectionOf(deps.source));

      if ("ok" in bound) return bound;

      return words === "" ? exportReport(scope, bound) : revealFolder();
    },
  };
}
