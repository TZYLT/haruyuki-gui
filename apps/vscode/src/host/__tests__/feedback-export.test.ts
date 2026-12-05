/**
 * The editor shell's feedback folder and the one write that puts a report in it.
 *
 * The cases run against a real temporary directory, because the two facts they pin
 * are the file system's own: that the folder is created on a fresh profile, and
 * that a second write to the same name does not replace the first report. A mocked
 * `fs` would prove neither.
 *
 * The last case is the failure the dispatcher turns into a receipt: an operating
 * system refusal reaches the caller as a throw, never as a silent success.
 */

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FEEDBACK_FOLDER_NAME } from "@haruyuki/core";

import {
  ensureFeedbackFolder,
  feedbackAppFactsOf,
  feedbackFolderOf,
  writeFeedbackReport,
} from "../feedback-export.js";

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "haruyuki-feedback-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("feedbackFolderOf", () => {
  it("puts the folder under the extension's own storage root", () => {
    expect(feedbackFolderOf(root)).toBe(join(root, FEEDBACK_FOLDER_NAME));
  });
});

describe("writeFeedbackReport", () => {
  it("creates the folder, writes the exact text and reports its bytes", async () => {
    const folder = feedbackFolderOf(root);
    const text = "Haruyuki GUI local feedback report\ngenerated: 2026-01-01T00:00:00.000Z\n";
    const written = await writeFeedbackReport(folder, "feedback-2026-01-01.txt", text);

    expect(written.path).toBe(join(folder, "feedback-2026-01-01.txt"));
    expect(written.bytes).toBe(Buffer.byteLength(text, "utf8"));
    expect(await readFile(written.path, "utf8")).toBe(text);
    expect((await stat(written.path)).size).toBe(written.bytes);
  });

  it("never replaces a report that is already there", async () => {
    const folder = feedbackFolderOf(root);
    const first = await writeFeedbackReport(folder, "feedback-2026-01-01.txt", "first report\n");
    const second = await writeFeedbackReport(folder, "feedback-2026-01-01.txt", "second report\n");

    expect(second.path).not.toBe(first.path);
    expect(second.path.endsWith("feedback-2026-01-01-2.txt")).toBe(true);
    expect(await readFile(first.path, "utf8")).toBe("first report\n");
    expect(await readFile(second.path, "utf8")).toBe("second report\n");
  });

  it("keeps stepping to a free name while the first ones are taken", async () => {
    const folder = feedbackFolderOf(root);

    await writeFeedbackReport(folder, "report.txt", "one\n");
    await writeFeedbackReport(folder, "report.txt", "two\n");
    const third = await writeFeedbackReport(folder, "report.txt", "three\n");

    expect(third.path.endsWith("report-3.txt")).toBe(true);
    expect(await readFile(join(folder, "report.txt"), "utf8")).toBe("one\n");
  });

  it("reports the operating system's refusal instead of a success", async () => {
    // A regular file where the folder belongs is the cheapest reproducible
    // refusal: the directory cannot be created, so no report may be claimed.
    await writeFile(join(root, FEEDBACK_FOLDER_NAME), "not a directory", "utf8");

    await expect(
      writeFeedbackReport(feedbackFolderOf(root), "feedback-2026-01-01.txt", "report\n"),
    ).rejects.toMatchObject({ code: expect.stringMatching(/EEXIST|ENOTDIR|EPERM|EACCES/) });
  });
});

describe("ensureFeedbackFolder", () => {
  it("creates the folder before the first report and answers its path", async () => {
    const folder = await ensureFeedbackFolder(root);

    expect(folder).toBe(join(root, FEEDBACK_FOLDER_NAME));
    expect((await stat(folder)).isDirectory()).toBe(true);
  });
});

describe("feedbackAppFactsOf", () => {
  it("names both versions and the runtime the report was written by", () => {
    const facts = feedbackAppFactsOf({
      appVersion: "0.1.0",
      editorVersion: "1.144.0",
      locale: "zh-cn",
      versions: { electron: "45.3.2", node: "24.0.0" },
      platform: "win32",
      arch: "x64",
    });

    expect(facts).toEqual({
      version: "0.1.0 (VS Code 1.144.0)",
      electron: "45.3.2",
      node: "24.0.0",
      platform: "win32",
      arch: "x64",
      locale: "zh-cn",
    });
  });

  it("says a runtime version is not stated rather than inventing one", () => {
    const facts = feedbackAppFactsOf({
      appVersion: "0.1.0",
      editorVersion: "1.144.0",
      locale: "en",
      versions: {},
      platform: "linux",
      arch: "arm64",
    });

    expect(facts.electron).toBe("not stated");
    expect(facts.node).toBe("not stated");
  });
});
