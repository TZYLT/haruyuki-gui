/**
 * The export flow's byte-for-byte contract.
 *
 * This suite is about the file, not about the topic: which bytes reach the
 * writer, what the confirmation names before the write, what a cancellation
 * leaves behind, and what the receipt reports after the read-back. The paged
 * body that produces the text is proved in the data plane's own tests, and a
 * failure here never has to be explained by a page boundary.
 */

import { describe, expect, it, vi } from "vitest";

import {
  TOPIC_EXPORT_LABELS,
  createTopicExporter,
  topicExportFileName,
  type TopicExportDeps,
  type TopicExportRequest,
} from "../topic-export.js";

/** A long body with multi-byte characters and no trailing newline. */
const TEXT = [
  "Topic: deployment notes",
  "user · 2026-12-01 10:00 UTC · 3 messages · session local-conv-1",
  "The topic ends at the newest message of the session.",
  "",
  "1. user:",
  "重复的中文内容，用来验证字节数而不是字符数。",
  "2. assistant:",
  "result: 42 ✓",
].join("\n");

/** A harness that records exactly what the flow asked the writer to do. */
function harness(overrides: Partial<TopicExportDeps> = {}): {
  readonly deps: TopicExportDeps;
  readonly written: Array<{ target: string; text: string }>;
  readonly confirmed: Array<{ message: string; buttons: readonly string[] }>;
  readonly reported: string[];
} {
  const written: Array<{ target: string; text: string }> = [];
  const confirmed: Array<{ message: string; buttons: readonly string[] }> = [];
  const reported: string[] = [];
  const deps: TopicExportDeps = {
    showSaveDialog: async () => ({ canceled: false, filePath: "C:\\tmp\\topic-3-deploy.md" }),
    confirm: async (options) => {
      confirmed.push({ message: options.message, buttons: options.buttons });

      return { response: 0 };
    },
    exists: async () => false,
    write: async (target, data) => {
      written.push({ target, text: data.toString("utf8") });
    },
    sizeOf: async () => {
      const last = written[written.length - 1];

      return last === undefined ? null : Buffer.byteLength(last.text, "utf8");
    },
    report: async (options) => {
      reported.push(options.message);
    },
    ...overrides,
  };

  return { deps, written, confirmed, reported };
}

/** One export request naming the same facts a reading would. */
function request(overrides: Partial<TopicExportRequest> = {}): TopicExportRequest {
  return {
    completeText: TEXT,
    title: "Deploy 检查",
    markerNumber: 3,
    conversationId: "local-conv-1",
    ...overrides,
  };
}

describe("the suggested file name", () => {
  it("numbers the export and slugifies the title without a directory part", () => {
    expect(topicExportFileName(request())).toBe("topic-3-deploy.md");
    expect(topicExportFileName(request({ title: "", markerNumber: 7 }))).toBe("topic-7-topic.md");
    expect(topicExportFileName(request({ title: "../../escape" }))).toBe("topic-3-escape.md");
  });
});

describe("exporting a rebuilt topic", () => {
  it("writes the complete text byte for byte and reports the measured size", async () => {
    const test = harness();
    const outcome = await createTopicExporter(test.deps)(request());

    expect(outcome).toEqual({
      ok: true,
      path: "C:\\tmp\\topic-3-deploy.md",
      bytes: Buffer.byteLength(TEXT, "utf8"),
      overwritten: false,
    });

    // The file's content is the text exactly: no added newline, no encoding change.
    expect(test.written).toHaveLength(1);
    expect(test.written[0]?.text).toBe(TEXT);
    expect(Buffer.from(test.written[0]?.text ?? "", "utf8").equals(Buffer.from(TEXT, "utf8"))).toBe(
      true,
    );
  });

  it("names the absolute target, that it overwrites, and the byte count before writing", async () => {
    const test = harness({ exists: async () => true });
    const outcome = await createTopicExporter(test.deps)(request());
    const bytes = Buffer.byteLength(TEXT, "utf8");

    expect(outcome.ok).toBe(true);
    expect(test.confirmed).toHaveLength(1);
    expect(test.confirmed[0]?.message).toContain("C:\\tmp\\topic-3-deploy.md");
    expect(test.confirmed[0]?.message).toContain("already exists and will be replaced");
    expect(test.confirmed[0]?.message).toContain(bytes.toLocaleString("en-US"));
    expect(test.confirmed[0]?.buttons).toEqual([
      TOPIC_EXPORT_LABELS.writeButton,
      TOPIC_EXPORT_LABELS.cancelButton,
    ]);
  });

  it("does not call the write when the save dialog is cancelled", async () => {
    const write = vi.fn();
    const confirm = vi.fn();
    const test = harness({
      showSaveDialog: async () => ({ canceled: true }),
      write,
      confirm,
    });

    const outcome = await createTopicExporter(test.deps)(request());

    expect(outcome).toMatchObject({ ok: false, code: "cancelled" });
    expect(write).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(test.written).toHaveLength(0);
  });

  it("does not call the write when the confirmation is declined", async () => {
    const write = vi.fn();
    const test = harness({ confirm: async () => ({ response: 1 }), write });

    const outcome = await createTopicExporter(test.deps)(request());

    expect(outcome).toMatchObject({ ok: false, code: "cancelled" });
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses a relative target without writing anything", async () => {
    const write = vi.fn();
    const confirm = vi.fn();
    const test = harness({
      showSaveDialog: async () => ({ canceled: false, filePath: "topic.md" }),
      write,
      confirm,
    });

    const outcome = await createTopicExporter(test.deps)(request());

    expect(outcome).toMatchObject({ ok: false, code: "invalid-target" });
    expect(write).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("fails the export when the file's size after writing does not match", async () => {
    const test = harness({ sizeOf: async () => 12 });

    const outcome = await createTopicExporter(test.deps)(request());

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("write-failed");
    expect(outcome.detail).toContain("12");
    expect(outcome.detail).toContain(String(Buffer.byteLength(TEXT, "utf8")));
    // The write itself did happen; the failure reports the real state and never
    // claims success or deletes the file.
    expect(test.written).toHaveLength(1);
    expect(test.reported).toHaveLength(0);
  });

  it("reports the actual bytes on disk after a successful write", async () => {
    const test = harness();

    await createTopicExporter(test.deps)(request());

    expect(test.reported).toHaveLength(1);
    expect(test.reported[0]).toContain(String(Buffer.byteLength(TEXT, "utf8")));
    expect(test.reported[0]).toContain("C:\\tmp\\topic-3-deploy.md");
  });
});
