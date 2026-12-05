/**
 * Where the editor shell's local feedback report is written, and what it can hold.
 *
 * ## Why the folder is composed here
 *
 * The panel is a browser context and may not touch the file system, so one report
 * is written by the extension host into one folder this shell documents:
 * `<globalStorageUri>/feedback/feedback-<UTC>.txt`. `globalStorageUri` is the
 * directory VS Code gives this extension for its own machine-local data, so the
 * report lands beside the other stores this shell owns; no home directory, no
 * workspace folder and no shared temporary path is invented or read from a file.
 *
 * ## What this shell records, and what it therefore cannot include
 *
 * The desktop shell writes a daily JSON log of its own diagnostics and keeps crash
 * records beside it, and the shared report builder reads both. The editor shell
 * keeps its diagnostics in an `OutputChannel`: those lines live in the editor's
 * Output view for the life of one window and are not written to any file, and this
 * shell has no crash-record store at all. The report therefore states the facts
 * this host can read -- the app, editor and Node versions, the platform and the
 * language, the live engine connection and the pane's own scope -- while its log
 * and crash sections, built by the same shared module, say that nothing was
 * readable instead of pretending a file was read. The masking rule is the shared
 * one, so a credential-shaped value or an absolute path in any of those facts is
 * replaced before it reaches the disk.
 *
 * ## Why a failed write is a value
 *
 * The path may be refused by the operating system -- a read-only profile
 * directory, a file where the folder should be, a full disk. The caller turns the
 * thrown error into the receipt the reader sees, so the operating system's own
 * sentence is what reaches them; this module neither swallows it nor wraps it in a
 * guess.
 *
 * ## Why overwriting is not an option
 *
 * Two exports in the same millisecond would otherwise share one name, and the
 * second would silently replace the report the first reader was told to attach.
 * The write asks the kernel for an exclusive create (`wx`) and steps to the next
 * free name, so an earlier report is never touched.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import {
  FEEDBACK_FOLDER_NAME,
  type FeedbackAppFacts,
  type FeedbackCrashRecord,
  type FeedbackLogRecord,
} from "@haruyuki/core";

/** How many file names one write tries before it gives up. */
export const FEEDBACK_WRITE_ATTEMPTS = 20;

/** What the app facts say when this host cannot name a version at all. */
const NOT_STATED = "not stated";

/**
 * One log reading, in the shape the shared report builder takes.
 *
 * The shape is repeated rather than imported from the desktop shell: that module
 * belongs to another application's bundle, and the two hosts each own their own
 * composition.
 */
export interface FeedbackLogReading {
  /** Parsed records, oldest first. */
  readonly records: readonly FeedbackLogRecord[];
  /** How many records the reader had before its own window and budget. */
  readonly read: number;
  /** Log lines that could not be parsed as records. */
  readonly unreadableLines: number;
}

/**
 * The log section of every report this shell writes.
 *
 * The editor's diagnostics are an Output view, not a file, so there is nothing on
 * disk to read back here. An empty reading is the truth, and the report says so:
 * a reader must not be able to mistake "this shell keeps no log file" for "the
 * log was empty when we looked".
 */
export const NO_RECORDED_LOG: FeedbackLogReading = Object.freeze({
  records: [],
  read: 0,
  unreadableLines: 0,
});

/** The crash section of every report this shell writes: it keeps no records. */
export const NO_CRASH_RECORDS: readonly FeedbackCrashRecord[] = Object.freeze([]);

/**
 * The folder the reports are written to.
 *
 * @param storageRoot `context.globalStorageUri.fsPath`
 * @returns the absolute folder path, inside this extension's own storage
 */
export function feedbackFolderOf(storageRoot: string): string {
  return join(storageRoot, FEEDBACK_FOLDER_NAME);
}

/** One written report, as the receipt states it. */
export interface WrittenFeedbackReport {
  /** The absolute path of the file. */
  readonly path: string;
  /** Its size in bytes, as written. */
  readonly bytes: number;
}

/** @param value any thrown value @returns its `code`, when it has one */
function codeOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;

  const code = (value as { code?: unknown }).code;

  return typeof code === "string" ? code : null;
}

/**
 * Write one report, never overwriting an earlier one.
 *
 * The folder is created when it is missing, which is what makes the documented
 * location exist on a fresh profile as well. The size reported is the byte length
 * of the exact text handed to the write, so the receipt can be checked against
 * the file afterwards.
 *
 * @param folder the absolute feedback folder
 * @param fileName the name the shared report builder chose
 * @param text the masked report text
 * @returns the path and the byte count that reached the disk
 * @throws the operating system's error when the folder or the file is refused
 */
export async function writeFeedbackReport(
  folder: string,
  fileName: string,
  text: string,
): Promise<WrittenFeedbackReport> {
  await mkdir(folder, { recursive: true });

  const extension = extname(fileName);
  const base = basename(fileName, extension);
  const bytes = Buffer.byteLength(text, "utf8");

  for (let attempt = 1; attempt <= FEEDBACK_WRITE_ATTEMPTS; attempt += 1) {
    const name = attempt === 1 ? fileName : `${base}-${String(attempt)}${extension}`;
    const target = join(folder, name);

    try {
      await writeFile(target, text, { encoding: "utf8", flag: "wx" });

      return { path: target, bytes };
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
  }

  throw new Error(
    `no free report name was available in the feedback folder after ${String(FEEDBACK_WRITE_ATTEMPTS)} attempts`,
  );
}

/**
 * Create the folder and answer its path.
 *
 * Used by the "open location" action: a reader may press it before this profile
 * has written its first report, and revealing a folder that does not exist would
 * fail for a reason they cannot act on.
 *
 * @param storageRoot `context.globalStorageUri.fsPath`
 * @returns the absolute folder path
 * @throws the operating system's error when the folder cannot be created
 */
export async function ensureFeedbackFolder(storageRoot: string): Promise<string> {
  const folder = feedbackFolderOf(storageRoot);

  await mkdir(folder, { recursive: true });

  return folder;
}

/** What the activation knows about this window, for the report's header. */
export interface FeedbackAppFactInput {
  /** This extension's own version (`APP_VERSION`). */
  readonly appVersion: string;
  /** The editor's version (`vscode.version`). */
  readonly editorVersion: string;
  /** The editor's language tag (`vscode.env.language`). */
  readonly locale: string;
  /** `process.versions`, injectable so a test can pin the Electron and Node words. */
  readonly versions?: Readonly<Record<string, string | undefined>>;
  /** `process.platform`, injectable for the same reason. */
  readonly platform?: string;
  /** `process.arch`, injectable for the same reason. */
  readonly arch?: string;
}

/**
 * The app facts one report states.
 *
 * The extension's version and the editor's version travel together in the version
 * field, because neither alone answers "which build was this": the same extension
 * runs inside many editors, and a support reader needs both numbers.
 *
 * @param input the activation's own facts
 * @returns the facts the shared report builder takes
 */
export function feedbackAppFactsOf(input: FeedbackAppFactInput): FeedbackAppFacts {
  const versions = input.versions ?? process.versions;

  return {
    version: `${input.appVersion} (VS Code ${input.editorVersion})`,
    electron: versions["electron"] ?? NOT_STATED,
    node: versions["node"] ?? NOT_STATED,
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    locale: input.locale,
  };
}
