/**
 * Where a local feedback report comes from: the folder, the log and the crashes.
 *
 * ## Why this is the host's half
 *
 * The renderer may not touch the file system, and a report has to be written to
 * one deterministic, user-visible folder under the app's data directory. This
 * module owns that folder, reads the shell's own daily log, lists the crash
 * records the shell already wrote, and writes one file. It reads no transcript
 * and no settings: a report built here cannot leak message text because nothing
 * hands it any.
 *
 * ## Why the log is read instead of remembered
 *
 * The shell's logger writes one JSON line per event per day and keeps nothing in
 * memory, so the only source that survives a restart is the file. The newest two
 * UTC days are read, newest lines last, and the read is bounded twice: the tail
 * of each file, and the number of records handed to the report builder. A record
 * the report could not keep is counted, never silently dropped.
 *
 * ## Why a failed write is a value
 *
 * The path may be refused by the operating system -- a locked profile, a file
 * where the folder should be, a full disk. The caller turns the thrown error into
 * the receipt the reader sees, so the operating system's own sentence is what
 * reaches them; this module neither swallows it nor wraps it in a guess.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  FEEDBACK_FOLDER_NAME,
  type FeedbackCrashRecord,
  type FeedbackLogRecord,
} from "@haruyuki/core";

import { crashDirFor, crashRecordFileName, readCrashRecords } from "../crash/records.js";
import { logFilePath } from "../log.js";

/** How many UTC days of shell log a report reads. */
export const FEEDBACK_LOG_DAYS = 2;

/** How many trailing lines of one log file are parsed. */
export const FEEDBACK_LOG_LINES_PER_FILE = 300;

/** How many file names one write tries before it gives up. */
export const FEEDBACK_WRITE_ATTEMPTS = 20;

/** One day in milliseconds. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The folder the reports are written to.
 *
 * `<userData>/feedback`, deterministically: a reader can open it from the
 * receipt, and the shell never invents a case- or locale-dependent name.
 *
 * @param userData the app's data directory
 * @returns the absolute folder path
 */
export function feedbackFolderOf(userData: string): string {
  return path.join(userData, FEEDBACK_FOLDER_NAME);
}

/** What one log read produced. */
export interface FeedbackLogRead {
  /** Parsed records, oldest first. */
  readonly records: readonly FeedbackLogRecord[];
  /** How many records were parsed, including any the report may not keep. */
  readonly read: number;
  /** Lines that were not a JSON object with the record's own fields. */
  readonly unreadableLines: number;
}

/** An empty read, for a directory with no log file at all. */
const EMPTY_READ: FeedbackLogRead = Object.freeze({
  records: [],
  read: 0,
  unreadableLines: 0,
});

/**
 * Whether a parsed value is one log record.
 *
 * A record needs a time, a level and an event; its detail is optional because
 * the logger omits it when there is nothing to say.
 *
 * @param value one parsed line
 * @returns whether it can be carried as a record
 */
function isLogRecord(value: unknown): value is FeedbackLogRecord {
  if (typeof value !== "object" || value === null) return false;

  const record = value as Record<string, unknown>;

  return (
    typeof record["time"] === "string" &&
    typeof record["level"] === "string" &&
    typeof record["event"] === "string"
  );
}

/**
 * Read the shell log for the report's window.
 *
 * A missing directory, a missing file or an unreadable file is "nothing to
 * read": the report exists to describe a failure that already happened, and a
 * second exception here would replace that report with one of its own.
 *
 * @param logDir `app.getPath("logs")`
 * @param at the instant the report is generated
 * @returns the parsed records, the count read and the count unreadable
 */
export async function readFeedbackLog(logDir: string, at: Date): Promise<FeedbackLogRead> {
  const days: Date[] = [];

  for (let offset = 0; offset < FEEDBACK_LOG_DAYS; offset += 1) {
    days.push(new Date(at.getTime() - offset * DAY_MS));
  }

  const records: FeedbackLogRecord[] = [];
  let unreadableLines = 0;
  let read = 0;

  // Oldest day first, so the report reads chronologically.
  for (const day of days.reverse()) {
    let text: string;

    try {
      text = await readFile(logFilePath(logDir, day), "utf8");
    } catch {
      continue;
    }

    const lines = text.split("\n").filter((line) => line.trim() !== "");

    for (const line of lines.slice(-FEEDBACK_LOG_LINES_PER_FILE)) {
      let parsed: unknown;

      try {
        parsed = JSON.parse(line);
      } catch {
        unreadableLines += 1;
        continue;
      }

      if (!isLogRecord(parsed)) {
        unreadableLines += 1;
        continue;
      }

      records.push(parsed);
      read += 1;
    }
  }

  return read === 0 && unreadableLines === 0 ? EMPTY_READ : { records, read, unreadableLines };
}

/**
 * The crash records a report lists.
 *
 * Only their facts travel: the name, the time, the kind and the code. A crash
 * record's own stack and payloads stay out of the report, because the reader who
 * needs those attaches the diagnostic bundle instead.
 *
 * @param userData the app's data directory
 * @returns the newest records first, as the crash store keeps them
 */
export function feedbackCrashList(userData: string): readonly FeedbackCrashRecord[] {
  let records: ReturnType<typeof readCrashRecords>;

  try {
    records = readCrashRecords(crashDirFor(userData));
  } catch {
    return [];
  }

  return records.map((record) => {
    const at = new Date(record.at);

    return {
      fileName: crashRecordFileName(Number.isNaN(at.getTime()) ? new Date(0) : at),
      at: Number.isNaN(at.getTime()) ? null : record.at,
      kind: record.kind,
      code: record.code,
    };
  });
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
 * `wx` makes the kernel the arbiter of "this name is free", so two exports in the
 * same millisecond cannot silently replace one another; the second gets the next
 * name. The folder is created when it is missing, which is what makes the
 * documented location exist even on a fresh profile.
 *
 * @param folder the absolute feedback folder
 * @param fileName the name the report builder chose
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

  const extension = path.extname(fileName);
  const base = path.basename(fileName, extension);
  const bytes = Buffer.byteLength(text, "utf8");

  for (let attempt = 1; attempt <= FEEDBACK_WRITE_ATTEMPTS; attempt += 1) {
    const name = attempt === 1 ? fileName : `${base}-${attempt}${extension}`;
    const target = path.join(folder, name);

    try {
      await writeFile(target, text, { encoding: "utf8", flag: "wx" });

      return { path: target, bytes };
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
  }

  throw new Error(
    `no free report name was available in the feedback folder after ${FEEDBACK_WRITE_ATTEMPTS} attempts`,
  );
}

/**
 * Create the folder and answer its path.
 *
 * Used by the "open location" action: the receipt can be pressed before the first
 * export in this profile, and opening a folder that does not exist yet would fail
 * for a reason the reader cannot act on.
 *
 * @param userData the app's data directory
 * @returns the absolute folder path
 * @throws the operating system's error when the folder cannot be created
 */
export async function ensureFeedbackFolder(userData: string): Promise<string> {
  const folder = feedbackFolderOf(userData);

  await mkdir(folder, { recursive: true });

  return folder;
}
