// @vitest-environment jsdom
/**
 * The attachment contract between the page and the IPC boundary.
 *
 * Three promises are checked here, each one a bug a reader reported:
 *
 *   - the text formats the file control offers are the formats the validator
 *     accepts, and what is accepted is the file's own bytes decoded as UTF-8 --
 *     a `.md`, a `.json` and a `.yaml` must arrive as plain text, never as a
 *     refused "unsupported type", and never executed as markup;
 *   - a batch that was still reading its files when the last view released the
 *     conversation must not write back: a released list is cleared, not revived;
 *   - a confirmed send clears the reasons that were on screen when it started,
 *     while keeping attachments and reasons that arrived while it was in flight.
 *
 * The numeric limits are pinned as literals because the main process pins the
 * same vector in its own test; a change on one side alone fails both.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AttachmentKey } from "../drafts/conversation-attachments.js";
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_COUNT,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_TOTAL_BYTES,
  MAX_TEXT_COUNT,
  MAX_TEXT_TOTAL_BYTES,
  createConversationAttachments,
} from "./conversation-attachments.js";
import {
  ConversationAttachmentTray,
  type ConversationAttachmentTrayLabels,
} from "./conversation-attachment-tray.js";

/** One conversation of one agent. */
const KEY: AttachmentKey = { agentId: "agent-a", conversationId: "default" };

/** A second conversation, used to prove a release does not touch it. */
const OTHER: AttachmentKey = { agentId: "agent-a", conversationId: "other" };

/** The minimum the tray needs to render. */
const LABELS: ConversationAttachmentTrayLabels = {
  heading: "Attachments",
  remove: "Remove",
  showFullText: "Show full text",
  hideFullText: "Hide full text",
  confirmText: "I have read this file",
  confirmedText: "Confirmed",
  dismissNotices: "Dismiss reasons",
  imageAlt: (name) => `Image ${name}`,
  formatSize: (bytes) => `${bytes} bytes`,
  describeNotice: (notice) => `Reason ${notice.code}`,
  visionNotice: () => "Attached",
};

/** One text file of the given media type, UTF-8 encoded. */
function textFile(name: string, body: string, type = "text/plain"): File {
  return new File([body], name, { type });
}

/** One file of raw bytes with a chosen media type. */
function bytesFile(name: string, bytes: readonly number[], type: string): File {
  const buffer = new Uint8Array(bytes);

  return new File([buffer], name, { type });
}

/** A PNG header stating the given size, so an image is accepted quickly. */
function pngFile(name: string, width: number, height: number): File {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);

  return new File([bytes], name, { type: "image/png" });
}

describe("the limits both layers pin", () => {
  it("states the same numbers the main process states", () => {
    expect([
      MAX_IMAGE_COUNT,
      MAX_IMAGE_BYTES,
      MAX_IMAGE_TOTAL_BYTES,
      MAX_TEXT_COUNT,
      MAX_TEXT_TOTAL_BYTES,
      MAX_IMAGE_EDGE,
    ]).toEqual([4, 4 * 1024 * 1024, 8 * 1024 * 1024, 4, 128 * 1024, 2000]);
  });
});

describe("the text formats the file control offers", () => {
  /** The shapes a picker hands over for the kinds the selector offers. */
  const CASES: readonly (readonly [string, string, string])[] = [
    ["notes.txt", "text/plain", "plain body\n"],
    ["readme.md", "text/markdown", "# Title\n\nBody\n"],
    ["data.json", "application/json", '{"a":"<script>alert(1)</script>"}'],
    ["config.yaml", "", "key: value\n"],
    ["settings.yml", "application/yaml", "a: 1\n"],
    ["run.log", "text/plain", "line one\nline two\n"],
  ];

  for (const [name, type, body] of CASES) {
    it(`accepts ${name} (${type === "" ? "no media type" : type}) as its own text`, async () => {
      const attachments = createConversationAttachments();

      attachments.retain(KEY);

      const result = await attachments.addFiles(KEY, [textFile(name, body, type)]);

      expect(result.rejected).toEqual([]);
      expect(result.accepted).toHaveLength(1);

      const record = result.accepted[0];

      expect(record?.kind).toBe("text");

      if (record?.kind !== "text") return;

      // The preview is the body that is sent: the decoded characters are kept
      // exactly, and a structured format is handed over as plain text.
      expect(record.text).toBe(body);
      expect(record.mediaType).toBe("text/plain");

      attachments.confirm(KEY, record.id);

      const parts = attachments.contentParts(KEY);

      expect(parts.ok).toBe(true);

      if (!parts.ok) return;

      expect(parts.parts).toEqual([{ kind: "text", name, mimeType: "text/plain", text: body }]);
    });
  }

  it("draws a structured file as literal text, not as markup", async () => {
    const attachments = createConversationAttachments();
    const body = '{"a":"<script>alert(1)</script>"}';

    attachments.retain(KEY);

    const result = await attachments.addFiles(KEY, [
      textFile("data.json", body, "application/json"),
    ]);
    const record = result.accepted[0];

    if (record === undefined) throw new Error("the JSON file was not accepted");

    render(<ConversationAttachmentTray attachments={[record]} labels={LABELS} />);

    await userEvent.click(screen.getByRole("button", { name: "Show full text" }));

    // `textContent` is the assertion: nothing parsed the file into the DOM.
    const preview = screen.getByTestId("attachment-text-preview");

    expect(preview.textContent).toBe(body);
    expect(preview.querySelector("script")).toBeNull();
  });
});

describe("text the boundary must still refuse", () => {
  it("refuses a binary file even when its extension says markdown", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const nul = await attachments.addFiles(KEY, [
      bytesFile("notes.md", [0x61, 0x00, 0x62], "text/markdown"),
    ]);

    expect(nul.accepted).toEqual([]);
    expect(nul.rejected[0]?.code).toBe("text-binary");

    // A PNG renamed to a text extension is not text: its first byte is not valid
    // UTF-8, so it must not be shown as a document and sent as one.
    const disguised = await attachments.addFiles(KEY, [
      bytesFile("photo.md", [0x89, 0x50, 0x4e, 0x47], "text/markdown"),
    ]);

    expect(disguised.accepted).toEqual([]);
    expect(disguised.rejected[0]?.code).toBe("text-not-utf8");
  });

  it("refuses invalid UTF-8 in a JSON file", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const invalid = await attachments.addFiles(KEY, [
      bytesFile("data.json", [0x7b, 0xff, 0xfe, 0x7d], "application/json"),
    ]);

    expect(invalid.accepted).toEqual([]);
    expect(invalid.rejected[0]?.code).toBe("text-not-utf8");
  });

  it("refuses a type neither the selector nor the text rule offers", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const pdf = await attachments.addFiles(KEY, [
      bytesFile("report.pdf", [0x25, 0x50, 0x44, 0x46], "application/pdf"),
    ]);

    expect(pdf.accepted).toEqual([]);
    expect(pdf.rejected[0]?.code).toBe("file-type-unsupported");
  });

  it("refuses a text file over the whole text budget", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const over = await attachments.addFiles(KEY, [
      textFile("huge.log", "a".repeat(MAX_TEXT_TOTAL_BYTES + 1), "text/plain"),
    ]);

    expect(over.accepted).toEqual([]);
    expect(over.rejected[0]?.code).toBe("text-total-exceeded");
  });
});

describe("a release during an in-flight batch", () => {
  it("does not write back when the release lands while a file is being read", async () => {
    // A real batch starts its own life before it reads anything, and the release
    // that matters lands in the middle of that read -- the window a disk read
    // occupies. A synchronous release cannot enter it: it always lands before the
    // batch's start check. This reader holds the read open until the test says so.
    let pendingReader: DeferredFileReader | null = null;

    /** Read through a call, so the compiler does not freeze the value above. */
    const currentReader = (): DeferredFileReader | null => pendingReader;

    class DeferredFileReader {
      result: ArrayBuffer | null = null;
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;

      constructor() {
        pendingReader = this;
      }

      /** Does nothing on purpose: `finish` is the only completion. */
      readAsArrayBuffer(): void {
        return;
      }

      finish(bytes: Uint8Array): void {
        this.result = bytes.buffer as ArrayBuffer;
        this.onload?.();
      }
    }

    vi.stubGlobal("FileReader", DeferredFileReader);

    try {
      const attachments = createConversationAttachments();

      attachments.retain(KEY);

      const pending = attachments.addFiles(KEY, [textFile("late.txt", "late\n")]);

      // Let the batch leave its start check and begin the read, so only the
      // check that runs after the read can notice the release.
      for (let tick = 0; tick < 20 && currentReader() === null; tick += 1) {
        await Promise.resolve();
      }

      expect(currentReader()).not.toBeNull();

      attachments.release(KEY);

      const reader = currentReader();

      if (reader === null) throw new Error("the batch never began reading");

      reader.finish(new TextEncoder().encode("late\n"));

      const settled = await pending;

      // Nothing is written, nothing is reported as accepted, and the closed view
      // does not get a list back when it is shown again.
      expect(settled).toEqual({ accepted: [], rejected: [] });
      expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
      expect(attachments.snapshot(KEY).notices).toHaveLength(0);

      attachments.retain(KEY);

      expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not write back a batch that was still reading when the last view released", async () => {
    const attachments = createConversationAttachments();
    let notifications = 0;

    attachments.retain(KEY);
    attachments.subscribe(KEY, () => {
      notifications += 1;
    });

    const pending = attachments.addFiles(KEY, [textFile("late.txt", "late\n")]);

    // The panel goes away before the file finishes being read: the release is the
    // last word for this conversation.
    attachments.release(KEY);

    const settled = await pending;

    expect(settled.accepted).toEqual([]);
    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
    expect(attachments.snapshot(KEY).notices).toHaveLength(0);

    // Only the release itself was a change; the finished batch wrote nothing.
    expect(notifications).toBe(1);

    // A view that shows the conversation again must not inherit the stale batch.
    attachments.retain(KEY);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
  });

  it("does not revive a released list when the same conversation is shown again", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const pending = attachments.addFiles(KEY, [pngFile("late.png", 10, 10)]);

    attachments.release(KEY);
    attachments.retain(KEY);

    await pending;

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);

    // A batch started after the release (a genuinely new view) still lands.
    await attachments.addFiles(KEY, [textFile("new.txt", "new\n")]);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(1);
  });

  it("leaves another conversation's batch alone", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);
    attachments.retain(OTHER);

    const pending = attachments.addFiles(OTHER, [textFile("theirs.txt", "theirs\n")]);

    attachments.release(KEY);
    await pending;

    expect(attachments.snapshot(OTHER).attachments).toHaveLength(1);
  });
});

describe("a confirmed receipt clears only what it carried", () => {
  it("removes the reasons on screen when the send started", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const added = await attachments.addFiles(KEY, [pngFile("shot.png", 10, 10)]);
    const sent = added.accepted.map((attachment) => attachment.id);

    attachments.settleSend(KEY, { kind: "unknown", reason: "no reply" });

    const before = attachments.snapshot(KEY);

    expect(before.notices.map((notice) => notice.code)).toEqual(["send-unknown"]);

    // The retry is confirmed: the file went, and so did the old reason.
    attachments.settleSend(
      KEY,
      { kind: "confirmed" },
      { attachmentIds: sent, notices: before.notices },
    );

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
    expect(attachments.snapshot(KEY).notices).toHaveLength(0);
  });

  it("keeps an attachment and a reason that arrived while the send was in flight", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const added = await attachments.addFiles(KEY, [pngFile("shot.png", 10, 10)]);
    const sent = added.accepted.map((attachment) => attachment.id);

    attachments.settleSend(KEY, { kind: "unknown", reason: "no reply" });

    const before = attachments.snapshot(KEY);

    // The reader drops two more files while the first send is still waiting for
    // its receipt: one fits, one is a banner the engine would re-encode.
    await attachments.addFiles(KEY, [
      pngFile("late.png", 12, 12),
      pngFile("banner.png", 2500, 100),
    ]);

    attachments.settleSend(
      KEY,
      { kind: "confirmed" },
      { attachmentIds: sent, notices: before.notices },
    );

    const state = attachments.snapshot(KEY);

    expect(state.attachments.map((attachment) => attachment.name)).toEqual(["late.png"]);
    expect(state.notices.map((notice) => notice.code)).toEqual(["image-dimensions-exceeded"]);
  });
});
