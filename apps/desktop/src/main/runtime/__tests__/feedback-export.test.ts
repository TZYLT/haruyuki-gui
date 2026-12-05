/**
 * The report's file half: the folder, the log read and the write.
 *
 * These cases are about the two things a route test cannot see from the outside:
 * a second export in the same millisecond must not overwrite the first report,
 * and the log read must span the documented window while counting the lines it
 * could not parse instead of dropping them silently.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { logFilePath } from "../../log.js";
import {
  feedbackFolderOf,
  ensureFeedbackFolder,
  readFeedbackLog,
  writeFeedbackReport,
} from "../feedback-export.js";

/** The instant every case pins. */
const AT = new Date("2026-12-05T13:45:00.123Z");

/** One report's text; small enough that the byte count is obvious. */
const TEXT = "Haruyuki GUI local feedback report\n";

let root: string;
let logDir: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "feedback-export-"));
  logDir = path.join(root, "logs");
  mkdirSync(logDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the feedback folder", () => {
  it("is the documented name under the app's data directory", () => {
    expect(feedbackFolderOf("/tmp/profile")).toBe(path.join("/tmp/profile", "feedback"));
  });

  it("is created by the reveal path even before the first export", async () => {
    const userData = path.join(root, "profile");

    expect(await ensureFeedbackFolder(userData)).toBe(feedbackFolderOf(userData));
    expect(readdirSync(feedbackFolderOf(userData))).toEqual([]);
  });
});

describe("writing one report", () => {
  it("creates the folder, writes the text and reports the byte count", async () => {
    const written = await writeFeedbackReport(
      path.join(root, "profile", "feedback"),
      "a.txt",
      TEXT,
    );

    expect(written.bytes).toBe(Buffer.byteLength(TEXT, "utf8"));
    expect(readdirSync(path.dirname(written.path))).toEqual(["a.txt"]);
  });

  it("never overwrites an earlier report with the same name", async () => {
    const folder = path.join(root, "profile", "feedback");

    const first = await writeFeedbackReport(folder, "a.txt", "first");
    const second = await writeFeedbackReport(folder, "a.txt", "second");

    expect(first.path).not.toBe(second.path);
    expect(second.path.endsWith("a-2.txt")).toBe(true);
    expect(readdirSync(folder).sort()).toEqual(["a-2.txt", "a.txt"]);
  });
});

describe("reading the shell log", () => {
  it("reads the newest two UTC days and counts unparseable lines", async () => {
    const file = logFilePath(logDir, AT);

    writeFileSync(
      file,
      [
        JSON.stringify({ time: "2026-12-05T13:00:00.000Z", level: "info", event: "shell.start" }),
        "not json at all",
        JSON.stringify({ time: "2026-12-05T13:01:00.000Z", level: "error", event: "shell.failed" }),
        JSON.stringify({ level: "info", event: "shell.missing-time" }),
      ].join("\n"),
      "utf8",
    );

    const read = await readFeedbackLog(logDir, AT);

    expect(read.read).toBe(2);
    expect(read.unreadableLines).toBe(2);
    expect(read.records.map((record) => record.event)).toEqual(["shell.start", "shell.failed"]);
  });

  it("treats a missing directory as nothing to read", async () => {
    const read = await readFeedbackLog(path.join(root, "absent"), AT);

    expect(read).toEqual({ records: [], read: 0, unreadableLines: 0 });
  });
});
