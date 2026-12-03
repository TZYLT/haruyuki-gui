// @vitest-environment jsdom
/**
 * The attachment rules, checked at their boundaries.
 *
 * Every limit is asserted twice: at exactly the limit (which must pass) and one
 * step past it (which must be refused with a reason). A test that only proved "a
 * huge file is refused" would stay green if the comparison were widened to `>=`,
 * which is the bug this file exists to catch.
 *
 * The materialisation assertions read the record and the part side by side,
 * because the promise is that they are the same bytes: the image data URL the
 * thumbnail would draw is asserted to be the data URL the wire carries, and the
 * text the preview draws is asserted to be the text between the boundary line.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { AttachmentKey } from "../drafts/conversation-attachments.js";
import {
  MAX_IMAGE_BYTES,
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

/** The same conversation id under a second agent: the case that must not share. */
const OTHER_AGENT: AttachmentKey = { agentId: "agent-b", conversationId: "default" };

/** Words for the tray, in the shape a page would inject. */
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
  visionNotice: (support) => {
    if (support === "supported") return "The model reads images";
    if (support === "unsupported") return "The model does not read images";

    return "Attached";
  },
};

/**
 * A PNG header stating the given size, padded to the requested length.
 *
 * Only the header is meaningful: the dimension rule reads the IHDR chunk, and a
 * test that needed real pixel data would be testing a decoder this module does
 * not have.
 */
function pngBytes(width: number, height: number, totalBytes = 0): Uint8Array<ArrayBuffer> {
  const header = 33;
  const bytes = new Uint8Array(Math.max(totalBytes, header));
  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);

  return bytes;
}

/** One PNG file. */
function pngFile(name: string, width: number, height: number, totalBytes = 0): File {
  return new File([pngBytes(width, height, totalBytes)], name, { type: "image/png" });
}

/** One text file, UTF-8 encoded. */
function textFile(name: string, text: string): File {
  return new File([text], name, { type: "text/plain" });
}

/** One file of raw bytes with a chosen media type. */
function bytesFile(name: string, bytes: readonly number[], type: string): File {
  const buffer = new ArrayBuffer(bytes.length);

  new Uint8Array(buffer).set(bytes);

  return new File([buffer], name, { type });
}

/** Render the tray for one conversation's state. */
function renderTray(
  attachments: ReturnType<
    ReturnType<typeof createConversationAttachments>["snapshot"]
  >["attachments"],
  notices: Parameters<typeof ConversationAttachmentTray>[0]["notices"] = [],
): void {
  render(
    <ConversationAttachmentTray attachments={attachments} notices={notices} labels={LABELS} />,
  );
}

describe("image limits", () => {
  it("accepts four images and refuses the fifth with a visible reason", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const first = await attachments.addFiles(KEY, [
      pngFile("shot-1.png", 10, 10),
      pngFile("shot-2.png", 11, 10),
      pngFile("shot-3.png", 12, 10),
      pngFile("shot-4.png", 13, 10),
    ]);

    expect(first.accepted).toHaveLength(4);
    expect(first.rejected).toEqual([]);

    const fifth = await attachments.addFiles(KEY, [pngFile("shot-5.png", 14, 10)]);

    expect(fifth.accepted).toEqual([]);
    expect(fifth.rejected).toHaveLength(1);
    expect(fifth.rejected[0]?.code).toBe("image-count-exceeded");
    expect(fifth.rejected[0]?.limit).toBe(4);
    expect(fifth.rejected[0]?.fileName).toBe("shot-5.png");

    const state = attachments.snapshot(KEY);

    expect(state.attachments).toHaveLength(4);

    renderTray(state.attachments, state.notices);

    expect(screen.getByText("Reason image-count-exceeded")).toBeTruthy();
  });

  it("holds the per-image byte limit at exactly four mebibytes", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const exact = await attachments.addFiles(KEY, [pngFile("exact.png", 10, 10, MAX_IMAGE_BYTES)]);

    expect(exact.accepted).toHaveLength(1);
    expect(exact.accepted[0]?.byteSize).toBe(MAX_IMAGE_BYTES);

    const tooLarge = await attachments.addFiles(KEY, [
      pngFile("over.png", 10, 10, MAX_IMAGE_BYTES + 1),
    ]);

    expect(tooLarge.accepted).toEqual([]);
    expect(tooLarge.rejected[0]?.code).toBe("image-too-large");
    expect(tooLarge.rejected[0]?.limit).toBe(MAX_IMAGE_BYTES);
  });

  it("holds the total image budget at exactly eight mebibytes", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const exact = await attachments.addFiles(KEY, [
      pngFile("half-1.png", 10, 10, MAX_IMAGE_BYTES),
      pngFile("half-2.png", 10, 10, MAX_IMAGE_BYTES),
    ]);

    expect(exact.accepted).toHaveLength(2);
    expect(exact.rejected).toEqual([]);

    const over = await attachments.addFiles(KEY, [pngFile("third.png", 10, 10)]);

    expect(over.accepted).toEqual([]);
    expect(over.rejected[0]?.code).toBe("image-total-exceeded");
    expect(over.rejected[0]?.limit).toBe(MAX_IMAGE_TOTAL_BYTES);
  });

  it("refuses an image whose long edge exceeds the engine's ceiling", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const exact = await attachments.addFiles(KEY, [
      pngFile("wide.png", MAX_IMAGE_EDGE, MAX_IMAGE_EDGE),
    ]);

    expect(exact.accepted).toHaveLength(1);

    // The case a byte rule cannot catch: a short, wide banner is a few hundred
    // bytes and the engine still re-encodes it, because the long edge is what it
    // measures.
    const banner = await attachments.addFiles(KEY, [pngFile("banner.png", 2500, 100)]);

    expect(banner.accepted).toEqual([]);
    expect(banner.rejected[0]?.code).toBe("image-dimensions-exceeded");
    expect(banner.rejected[0]?.limit).toBe(MAX_IMAGE_EDGE);

    const tooWide = await attachments.addFiles(KEY, [pngFile("wider.png", MAX_IMAGE_EDGE + 1, 10)]);

    expect(tooWide.accepted).toEqual([]);
    expect(tooWide.rejected[0]?.code).toBe("image-dimensions-exceeded");
    expect(tooWide.rejected[0]?.limit).toBe(MAX_IMAGE_EDGE);

    const tooTall = await attachments.addFiles(KEY, [
      pngFile("taller.png", 10, MAX_IMAGE_EDGE + 1),
    ]);

    expect(tooTall.accepted).toEqual([]);
    expect(tooTall.rejected[0]?.code).toBe("image-dimensions-exceeded");
  });

  it("refuses an image whose size its own header does not state", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const unreadable = await attachments.addFiles(KEY, [
      bytesFile("broken.png", [0x89, 0x50, 0x4e, 0x47], "image/png"),
    ]);

    expect(unreadable.accepted).toEqual([]);
    expect(unreadable.rejected[0]?.code).toBe("image-dimensions-unreadable");
  });

  it("refuses a media type outside the image whitelist", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const vector = await attachments.addFiles(KEY, [
      bytesFile("drawing.svg", [0x3c, 0x73, 0x76, 0x67], "image/svg+xml"),
    ]);

    expect(vector.accepted).toEqual([]);
    expect(vector.rejected[0]?.code).toBe("image-type-unsupported");

    const other = await attachments.addFiles(KEY, [
      bytesFile("archive.bin", [0x41, 0x42], "application/octet-stream"),
    ]);

    expect(other.accepted).toEqual([]);
    expect(other.rejected[0]?.code).toBe("file-type-unsupported");
  });
});

describe("text limits", () => {
  it("accepts exactly four text files and refuses the fifth", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const files = [1, 2, 3, 4].map((index) => textFile(`note-${index}.txt`, `line ${index}\n`));
    const accepted = await attachments.addFiles(KEY, files);

    expect(accepted.accepted).toHaveLength(MAX_TEXT_COUNT);
    expect(accepted.rejected).toEqual([]);

    const over = await attachments.addFiles(KEY, [textFile("note-5.txt", "one more\n")]);

    expect(over.accepted).toEqual([]);
    expect(over.rejected[0]?.code).toBe("text-count-exceeded");
  });

  it("holds the decoded text budget at exactly 128 KiB", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const exact = await attachments.addFiles(KEY, [
      textFile("exact.txt", "a".repeat(MAX_TEXT_TOTAL_BYTES)),
    ]);

    expect(exact.accepted).toHaveLength(1);
    expect(exact.accepted[0]?.byteSize).toBe(MAX_TEXT_TOTAL_BYTES);

    const over = await attachments.addFiles(KEY, [textFile("over.txt", "b")]);

    expect(over.accepted).toEqual([]);
    expect(over.rejected[0]?.code).toBe("text-total-exceeded");
    expect(over.rejected[0]?.limit).toBe(MAX_TEXT_TOTAL_BYTES);
  });

  it("refuses invalid UTF-8 instead of repairing it", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const invalid = await attachments.addFiles(KEY, [
      bytesFile("invalid.txt", [0x61, 0xff, 0xfe, 0x62], "text/plain"),
    ]);

    expect(invalid.accepted).toEqual([]);
    expect(invalid.rejected[0]?.code).toBe("text-not-utf8");
  });

  it("refuses a NUL byte and other binary control bytes", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const nul = await attachments.addFiles(KEY, [
      bytesFile("nul.txt", [0x61, 0x00, 0x62], "text/plain"),
    ]);

    expect(nul.accepted).toEqual([]);
    expect(nul.rejected[0]?.code).toBe("text-binary");

    const control = await attachments.addFiles(KEY, [
      bytesFile("control.txt", [0x61, 0x01, 0x62], "text/plain"),
    ]);

    expect(control.accepted).toEqual([]);
    expect(control.rejected[0]?.code).toBe("text-binary");
  });

  it("keeps multi-byte UTF-8 exactly as decoded", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const text = "caf\u00e9 creme\nsecond line\n";
    const accepted = await attachments.addFiles(KEY, [textFile("cafe.txt", text)]);

    expect(accepted.accepted).toHaveLength(1);

    const record = attachedText(attachments.snapshot(KEY).attachments, "cafe.txt");

    expect(record.text).toBe(text);

    attachments.confirm(KEY, record.id);

    const parts = attachments.contentParts(KEY);

    expect(parts.ok).toBe(true);

    if (!parts.ok) return;

    expect(parts.parts[0]).toEqual({
      kind: "text",
      name: "cafe.txt",
      mimeType: "text/plain",
      text,
    });
  });

  it("refuses an empty file of either kind", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const emptyText = await attachments.addFiles(KEY, [
      new File([], "empty.txt", { type: "text/plain" }),
    ]);

    expect(emptyText.rejected[0]?.code).toBe("file-empty");

    const emptyImage = await attachments.addFiles(KEY, [
      new File([], "empty.png", { type: "image/png" }),
    ]);

    expect(emptyImage.rejected[0]?.code).toBe("file-empty");
  });
  it("hands over a name the IPC boundary will not refuse", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const accepted = await attachments.addFiles(KEY, [
      new File(["body\n"], "notes/secret.txt", { type: "text/plain" }),
    ]);

    expect(accepted.accepted).toHaveLength(1);
    expect(accepted.accepted[0]?.name).toBe("notes secret.txt");
  });
});

describe("materialisation", () => {
  it("hands over the image bytes as bare base64 the IPC boundary accepts", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    await attachments.addFiles(KEY, [pngFile("shot.png", 12, 9)]);
    attachments.confirm(KEY, attachmentId(attachments.snapshot(KEY).attachments, "shot.png"));

    const parts = attachments.contentParts(KEY);

    expect(parts.ok).toBe(true);

    if (!parts.ok) return;

    const record = attachments.snapshot(KEY).attachments[0];

    expect(record?.kind).toBe("image");

    if (record?.kind !== "image") return;

    const payload = parts.parts[0];

    expect(payload).toEqual({
      kind: "image",
      name: "shot.png",
      mimeType: "image/png",
      dataBase64: expect.stringMatching(/^[A-Za-z0-9+/]+={0,2}$/),
    });

    if (payload?.kind !== "image") return;

    // The thumbnail's data URL and the wire value are two views of one encoding.
    const prefix = "data:image/png;base64,";

    expect(record.dataUrl.startsWith(prefix)).toBe(true);
    expect(record.dataUrl.slice(prefix.length)).toBe(payload.dataBase64);

    const decoded = Uint8Array.from(atob(payload.dataBase64), (character) =>
      character.charCodeAt(0),
    );

    expect([...decoded]).toEqual([...pngBytes(12, 9)]);

    // The IPC boundary accepts bare base64 only; a data URL there is refused.
    expect(JSON.stringify(payload)).not.toContain("data:");
    expect(payload).not.toHaveProperty("dataUrl");
    expect(payload).not.toHaveProperty("source");
  });

  it("hands over exactly the previewed text and adds no boundary line", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    const text = "alpha\nbeta\n";
    await attachments.addFiles(KEY, [textFile("notes.txt", text)]);
    attachments.confirm(KEY, attachmentId(attachments.snapshot(KEY).attachments, "notes.txt"));

    const parts = attachments.contentParts(KEY);

    expect(parts.ok).toBe(true);

    if (!parts.ok) return;

    const record = attachedText(attachments.snapshot(KEY).attachments, "notes.txt");
    const payload = parts.parts[0];

    // The main process owns the "Attachment: <name>" boundary, so the payload is
    // the body alone -- one prefix in the message, not two.
    expect(payload).toEqual({ kind: "text", name: "notes.txt", mimeType: "text/plain", text });

    if (payload?.kind !== "text") return;

    expect(payload.text).toBe(text);
    expect(payload.text.startsWith("ATTACHED FILE")).toBe(false);

    render(<ConversationAttachmentTray attachments={[record]} labels={LABELS} />);

    await userEvent.click(screen.getByRole("button", { name: "Show full text" }));

    expect(screen.getByTestId("attachment-text-preview").textContent).toBe(payload.text);
  });

  it("refuses to prepare a send while a text file is unconfirmed, and proceeds after confirmation", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    await attachments.addFiles(KEY, [textFile("notes.txt", "secret\n")]);

    const blocked = attachments.contentParts(KEY);

    expect(blocked.ok).toBe(false);

    if (blocked.ok) return;

    expect(blocked.notice.code).toBe("text-unconfirmed");
    expect(blocked.notice.fileName).toBe("notes.txt");

    attachments.confirm(KEY, attachmentId(attachments.snapshot(KEY).attachments, "notes.txt"));

    const allowed = attachments.contentParts(KEY);

    expect(allowed.ok).toBe(true);
  });

  it("confirms a text file and takes the confirmation back", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);

    await attachments.addFiles(KEY, [textFile("notes.txt", "body\n")]);

    const id = attachmentId(attachments.snapshot(KEY).attachments, "notes.txt");

    attachments.confirm(KEY, id);
    expect(attachments.contentParts(KEY).ok).toBe(true);

    attachments.confirm(KEY, id, false);
    expect(attachments.contentParts(KEY).ok).toBe(false);
  });
});

describe("conversation identity and retention", () => {
  it("keeps two agents' default conversations apart", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);
    attachments.retain(OTHER_AGENT);

    await attachments.addFiles(KEY, [textFile("mine.txt", "agent a\n")]);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(1);
    expect(attachments.snapshot(OTHER_AGENT).attachments).toHaveLength(0);

    await attachments.addFiles(OTHER_AGENT, [textFile("theirs.txt", "agent b\n")]);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(1);
    expect(attachments.snapshot(OTHER_AGENT).attachments).toHaveLength(1);
    expect(attachments.snapshot(KEY).attachments[0]?.name).toBe("mine.txt");
    expect(attachments.snapshot(OTHER_AGENT).attachments[0]?.name).toBe("theirs.txt");
  });

  it("clears on the last release and does not resurrect the old list", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);
    await attachments.addFiles(KEY, [textFile("old.txt", "old\n")]);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(1);

    attachments.release(KEY);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
    expect(attachments.snapshot(KEY).notices).toHaveLength(0);

    attachments.retain(KEY);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);

    await attachments.addFiles(KEY, [textFile("new.txt", "new\n")]);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(1);
    expect(attachments.snapshot(KEY).attachments[0]?.name).toBe("new.txt");
  });

  it("treats a repeated retain as the same request", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);
    attachments.retain(KEY);

    await attachments.addFiles(KEY, [textFile("once.txt", "one\n")]);

    attachments.release(KEY);

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);

    // A second release for a key nobody retains must not throw or clear another
    // conversation.
    attachments.release(KEY);
    attachments.release(OTHER_AGENT);
  });

  it("notifies only the conversation that changed", async () => {
    const attachments = createConversationAttachments();
    const mine: string[] = [];
    const theirs: string[] = [];

    attachments.retain(KEY);
    attachments.retain(OTHER_AGENT);
    attachments.subscribe(KEY, () => mine.push("changed"));
    attachments.subscribe(OTHER_AGENT, () => theirs.push("changed"));

    await attachments.addFiles(KEY, [textFile("mine.txt", "a\n")]);

    expect(mine).toHaveLength(1);
    expect(theirs).toHaveLength(0);
  });
});

describe("send receipts", () => {
  it("clears the list only on a confirmed receipt", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);
    await attachments.addFiles(KEY, [textFile("notes.txt", "body\n")]);
    attachments.confirm(KEY, attachmentId(attachments.snapshot(KEY).attachments, "notes.txt"));

    attachments.settleSend(KEY, { kind: "confirmed" });

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
    expect(attachments.snapshot(KEY).notices).toHaveLength(0);
  });

  it("keeps the list and shows a reason for rejected, failed and unknown receipts", async () => {
    for (const [kind, code] of [
      ["rejected", "send-rejected"],
      ["failed", "send-failed"],
      ["unknown", "send-unknown"],
    ] as const) {
      const attachments = createConversationAttachments();

      attachments.retain(KEY);
      await attachments.addFiles(KEY, [textFile(`kept-${kind}.txt`, "body\n")]);

      attachments.settleSend(KEY, { kind, reason: "the channel closed" });

      const state = attachments.snapshot(KEY);

      expect(state.attachments).toHaveLength(1);
      expect(state.attachments[0]?.name).toBe(`kept-${kind}.txt`);
      expect(state.notices).toHaveLength(1);
      expect(state.notices[0]?.code).toBe(code);
      expect(state.notices[0]?.detail).toBe("the channel closed");

      render(
        <ConversationAttachmentTray
          attachments={state.attachments}
          notices={state.notices}
          labels={LABELS}
        />,
      );

      expect(screen.getByText(`Reason ${code}`)).toBeTruthy();
      expect(screen.getByText(`kept-${kind}.txt`)).toBeTruthy();
    }
  });

  it("records no receipt for a conversation holding nothing", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);
    attachments.settleSend(KEY, { kind: "unknown", reason: "no reply" });

    expect(attachments.snapshot(KEY).attachments).toHaveLength(0);
    expect(attachments.snapshot(KEY).notices).toHaveLength(0);
  });

  it("dismisses the reasons without touching the list", async () => {
    const attachments = createConversationAttachments();

    attachments.retain(KEY);
    await attachments.addFiles(KEY, [textFile("notes.txt", "body\n")]);
    attachments.settleSend(KEY, { kind: "failed", reason: "engine refused" });

    expect(attachments.snapshot(KEY).notices).toHaveLength(1);

    attachments.dismissNotices(KEY);

    expect(attachments.snapshot(KEY).notices).toHaveLength(0);
    expect(attachments.snapshot(KEY).attachments).toHaveLength(1);
  });
});

/** The record whose name matches, which is how a reader identifies a file. */
function attachedText(
  attachments: ReturnType<
    ReturnType<typeof createConversationAttachments>["snapshot"]
  >["attachments"],
  name: string,
) {
  const found = attachments.find((attachment) => attachment.name === name);

  if (found === undefined || found.kind !== "text") {
    throw new Error(`no text attachment named ${name}`);
  }

  return found;
}

/** The id of the attachment with that name. */
function attachmentId(
  attachments: ReturnType<
    ReturnType<typeof createConversationAttachments>["snapshot"]
  >["attachments"],
  name: string,
): string {
  const found = attachments.find((attachment) => attachment.name === name);

  if (found === undefined) throw new Error(`no attachment named ${name}`);

  return found.id;
}
