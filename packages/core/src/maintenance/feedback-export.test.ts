/**
 * The local feedback report: masking, format and the receipt's description.
 *
 * The cases are the ones that would make the report unsafe or dishonest:
 *
 * - a credential of any shape, a secret-named key and an absolute path must not
 *   survive, and a word that merely looks like one (`tokenizer`) must;
 * - the header, the four sections and the summary counts must say exactly what
 *   the caller handed in, including the records the byte budget dropped;
 * - the file name must be legal on every filesystem the shells ship to.
 *
 * The red case for the credential guard is the positive assertion below: it
 * fails the moment masking is removed, because the fake token would appear in
 * the report.
 */

import { describe, expect, it } from "vitest";

import {
  FEEDBACK_FOLDER_NAME,
  FEEDBACK_MAX_LOG_BYTES,
  FEEDBACK_PRIVACY_NOTE,
  FEEDBACK_TRUNCATED_MARKER,
  createFeedbackReport,
  describeFeedbackContent,
  feedbackLogLine,
  feedbackReportFileName,
  isFeedbackSecretKey,
  maskFeedbackText,
  type FeedbackCrashRecord,
  type FeedbackLogRecord,
  type FeedbackReportInput,
} from "./feedback-export.js";

/** A token shaped like a provider key; `redactDiagnosticText` must catch it. */
const FAKE_TOKEN = "sk-live-0123456789abcdef";

/** A fixed instant, so the name and header are comparable. */
const AT = new Date("2026-12-05T13:45:00.123Z");

/** A log record whose detail carries a credential and an absolute path. */
function record(overrides: Partial<FeedbackLogRecord> = {}): FeedbackLogRecord {
  return {
    time: "2026-12-05T13:00:00.000Z",
    level: "info",
    event: "shell.start",
    detail: { home: "C:\\Users\\ana\\haruyuki" },
    ...overrides,
  };
}

/** One crash record, as the caller lists it. */
function crash(): FeedbackCrashRecord {
  return {
    fileName: "crash-2026-12-05T12-00-00-000Z.json",
    at: "2026-12-05T12:00:00.000Z",
    kind: "engine",
    code: "ENGINE_CRASHED",
  };
}

/** The input one report is built from, with the cases' own overrides. */
function inputOf(overrides: Partial<FeedbackReportInput> = {}): FeedbackReportInput {
  return {
    generatedAt: AT,
    app: {
      version: "0.7.0",
      electron: "39.0.0",
      node: "24.11.0",
      platform: "win32",
      arch: "x64",
      locale: "zh-CN",
    },
    engine: {
      version: "0.7.0",
      protocolVersion: "0.7.0",
      backend: "haruyuki",
      watchdog: "ok",
      degradations: [],
    },
    scope: { agentId: "agent-ada", conversationId: "conv-1", home: "dh-1", generation: 2 },
    log: { records: [record()], read: 1 },
    crashRecords: [crash()],
    ...overrides,
  };
}

describe("the credential fence", () => {
  it("removes a provider-shaped token instead of writing it to the report", () => {
    const report = createFeedbackReport(
      inputOf({
        log: {
          records: [record({ detail: { url: `https://api.example.com/v1?key=${FAKE_TOKEN}` } })],
          read: 1,
        },
      }),
    );

    // The red case: this assertion fails as soon as masking stops running.
    expect(report.text).not.toContain(FAKE_TOKEN);
    expect(report.text).toContain("[redacted]");
  });

  it("masks an absolute user path and keeps the rest of the line readable", () => {
    const masked = maskFeedbackText("wrote C:\\Users\\ana\\haruyuki\\logs\\shell.jsonl ok");

    expect(masked).not.toContain("ana");
    expect(masked).toContain("<path>");
    expect(masked).toContain("ok");
  });

  it("masks a secret-named JSON value and leaves a look-alike word alone", () => {
    const masked = maskFeedbackText('{"runToken":"plainvalue","tokenizer":"fast"}');

    expect(masked).toContain('"runToken":"[redacted]"');
    expect(masked).toContain('"tokenizer":"fast"');
    expect(masked).not.toContain("plainvalue");
  });

  it("masks an assigned secret value", () => {
    const masked = maskFeedbackText("--runToken=plainvalue api_key=another");

    expect(masked).not.toContain("plainvalue");
    expect(masked).not.toContain("another");
    expect(masked).toContain("--runToken=[redacted]");
  });

  it("keeps a metric that merely contains a secret word", () => {
    expect(isFeedbackSecretKey("tokens_per_second")).toBe(false);
    expect(maskFeedbackText("tokens_per_second=42")).toContain("42");
  });

  it("masks the bearer value and keeps the scheme", () => {
    const masked = maskFeedbackText("Authorization: Bearer abcdefghijklmnop");

    expect(masked).not.toContain("abcdefghijklmnop");
    expect(masked).toContain("Bearer");
  });
});

describe("one log line", () => {
  it("carries time, level, event and the masked JSON detail", () => {
    const line = feedbackLogLine(record({ level: "error", event: "shell.failed" }));

    expect(line).toContain("2026-12-05T13:00:00.000Z error shell.failed");
    expect(line).toContain("<path>");
  });

  it("states a detail it cannot serialise rather than dropping it", () => {
    const cyclic: Record<string, unknown> = {};

    cyclic["self"] = cyclic;

    expect(feedbackLogLine(record({ detail: cyclic }))).toContain("{unserialisable detail}");
  });
});

describe("the report's format", () => {
  it("names the file by the instant, legally on every filesystem", () => {
    const name = feedbackReportFileName(AT);

    expect(name).toBe("feedback-2026-12-05T13-45-00-123Z.txt");
    expect(name).not.toContain(":");
  });

  it("states the app, engine and scope facts in the header", () => {
    const { text } = createFeedbackReport(inputOf());

    expect(text).toContain("Haruyuki GUI local feedback report");
    expect(text).toContain("generated: 2026-12-05T13:45:00.123Z");
    expect(text).toContain("app: 0.7.0 (Electron 39.0.0, Node 24.11.0, win32 x64, locale zh-CN)");
    expect(text).toContain("engine: version 0.7.0, protocol 0.7.0, backend haruyuki");
    expect(text).toContain("scope: agent agent-ada, conversation conv-1");
    expect(text).toContain(FEEDBACK_PRIVACY_NOTE);
  });

  it("says an engine it could not read is absent instead of inventing one", () => {
    const { text } = createFeedbackReport(inputOf({ engine: null }));

    expect(text).toContain("engine: no engine facts were readable");
  });

  it("counts errors, warnings and renderer breadcrumbs, and repeats them in a section", () => {
    const report = createFeedbackReport(
      inputOf({
        log: {
          records: [
            record({ time: "2026-12-05T13:00:00.000Z", level: "error", event: "shell.failed" }),
            record({ time: "2026-12-05T13:01:00.000Z", level: "warn", event: "shell.slow" }),
            record({ time: "2026-12-05T13:02:00.000Z", event: "renderer.page.bounds" }),
          ],
          read: 3,
        },
      }),
    );

    expect(report.summary).toMatchObject({
      logRecords: 3,
      errors: 1,
      warnings: 1,
      rendererEntries: 1,
      crashRecords: 1,
      omittedRecords: 0,
    });
    expect(report.text).toContain("Renderer diagnostics (1)");
    expect(report.text).toContain("renderer.page.bounds");
    expect(report.text).toContain("Crash records (1)");
    expect(report.text).toContain("ENGINE_CRASHED");
  });

  it("keeps the newest records inside the byte budget and counts the rest", () => {
    const long = "x".repeat(1024);
    const records = Array.from({ length: 200 }, (_value, index) =>
      record({
        time: `2026-12-05T13:${String(index % 60).padStart(2, "0")}:00.000Z`,
        event: `shell.${index}`,
        detail: { note: long },
      }),
    );
    const report = createFeedbackReport(inputOf({ log: { records, read: records.length } }));

    expect(report.summary.logRecords).toBeLessThan(records.length);
    expect(report.summary.omittedRecords).toBe(records.length - report.summary.logRecords);
    expect(report.text).toContain("records were older than the report's window");
    expect(report.text).toContain(`shell.${records.length - 1}`);
  });

  it("bounds one huge record instead of letting it fill or escape the budget", () => {
    const huge = record({ detail: { note: "x".repeat(FEEDBACK_MAX_LOG_BYTES) } });
    const report = createFeedbackReport(inputOf({ log: { records: [huge], read: 1 } }));

    expect(report.summary.logRecords).toBe(1);
    expect(report.text).toContain(FEEDBACK_TRUNCATED_MARKER);
    expect(report.summary.bytes).toBeLessThan(FEEDBACK_MAX_LOG_BYTES);
  });

  it("states empty sections instead of leaving them blank", () => {
    const report = createFeedbackReport(
      inputOf({ log: { records: [], read: 0 }, crashRecords: [] }),
    );

    expect(report.text).toContain("- no shell log records were readable");
    expect(report.text).toContain("- none recorded in the kept window");
    expect(report.text).toContain("- none recorded");
    expect(report.summary.bytes).toBeGreaterThan(0);
  });

  it("reports its own byte count", () => {
    const report = createFeedbackReport(inputOf());

    expect(report.summary.bytes).toBe(Buffer.byteLength(report.text, "utf8"));
  });
});

describe("the receipt's content description", () => {
  it("names the counts, the masking rule and what is absent", () => {
    const report = createFeedbackReport(inputOf());
    const text = describeFeedbackContent(report.summary);

    expect(text).toContain("1 shell log records (0 error, 0 warning, 0 renderer breadcrumb)");
    expect(text).toContain("1 crash record");
    expect(text).toContain("masked: credentials and absolute paths");
    expect(text).toContain("no transcript text");
  });

  it("says so when there was nothing to collect", () => {
    const text = describeFeedbackContent({
      logRecords: 0,
      errors: 0,
      warnings: 0,
      rendererEntries: 0,
      crashRecords: 0,
      omittedRecords: 0,
      unreadableLines: 0,
      bytes: 10,
    });

    expect(text).toContain("no shell log records");
    expect(text).toContain("no crash records");
  });
});

describe("the folder name", () => {
  it("is the one folder the shell documents", () => {
    expect(FEEDBACK_FOLDER_NAME).toBe("feedback");
  });
});
