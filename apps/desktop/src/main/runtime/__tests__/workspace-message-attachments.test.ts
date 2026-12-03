/**
 * The IPC boundary's own decision about an attachment payload.
 *
 * The renderer refuses an image the engine would silently re-encode, but the
 * renderer is not the boundary: a payload can reach this module without having
 * passed through any panel. These cases therefore drive the main process alone,
 * with headers built by hand, and pin the two facts the boundary has to hold on
 * its own -- the pixel ceiling the engine applies, and the byte, count and text
 * rules the preview promises.
 *
 * The numeric limits here are the same literals the renderer's own boundary test
 * pins; that pairing is what "the two copies must agree" means in practice.
 */

import { describe, expect, it } from "vitest";

import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_COUNT,
  MAX_IMAGE_EDGE,
  MAX_IMAGE_TOTAL_BYTES,
  MAX_TEXT_COUNT,
  MAX_TEXT_TOTAL_BYTES,
  readWorkspaceAttachments,
} from "../workspace-message-attachments.js";

/** A PNG whose header states the size; only the header is ever read. */
function pngBytes(width: number, height: number, totalBytes = 0): Buffer {
  const header = 33;
  const bytes = Buffer.alloc(Math.max(totalBytes, header));

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.set([8, 6, 0, 0, 0], 24);

  return bytes;
}

/**
 * A JPEG whose first start-of-frame segment states the size.
 *
 * A JFIF APP0 segment precedes it, which is the case that makes the reader skip
 * by stated length instead of scanning for a signature.
 */
function jpegBytes(width: number, height: number): Buffer {
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
  ]);
  const frame = Buffer.alloc(19);

  frame.set([0xff, 0xc0, 0x00, 0x11, 0x08], 0);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  frame.set([0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01], 9);

  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, frame]);
}

/** A WebP in its extended format, which states the canvas size minus one. */
function webpVp8xBytes(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30);

  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(22, 4);
  bytes.write("WEBP", 8, "ascii");
  bytes.write("VP8X", 12, "ascii");
  bytes.writeUInt32LE(10, 16);
  bytes.writeUIntLE(width - 1, 24, 3);
  bytes.writeUIntLE(height - 1, 27, 3);

  return bytes;
}

/** A WebP in its lossless format, where the size follows the 0x2f signature. */
function webpVp8lBytes(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30);
  const w = width - 1;
  const h = height - 1;

  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(22, 4);
  bytes.write("WEBP", 8, "ascii");
  bytes.write("VP8L", 12, "ascii");
  bytes.writeUInt32LE(10, 16);
  bytes[20] = 0x2f;
  bytes[21] = w & 0xff;
  bytes[22] = ((w >> 8) & 0x3f) | ((h & 0x03) << 6);
  bytes[23] = (h >> 2) & 0xff;
  bytes[24] = (h >> 10) & 0x0f;

  return bytes;
}

/** A GIF whose logical screen descriptor states the size. */
function gifBytes(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(13);

  bytes.write("GIF89a", 0, "ascii");
  bytes.writeUInt16LE(width, 6);
  bytes.writeUInt16LE(height, 8);
  bytes.set([0x00, 0x00, 0x00], 10);

  return bytes;
}

/** One image payload, base64 exactly as the page would encode it. */
function imagePayload(
  mimeType: string,
  bytes: Buffer,
  name = "image.png",
): { kind: "image"; name: string; mimeType: string; dataBase64: string } {
  return { kind: "image", name, mimeType, dataBase64: bytes.toString("base64") };
}

/** One text payload, as the page hands the previewed body over. */
function textPayload(
  text: string,
  name = "note.txt",
): { kind: "text"; name: string; text: string } {
  return { kind: "text", name, text };
}

/** A message payload around the given parts. */
function message(parts: readonly unknown[]): { attachments: unknown[] } {
  return { attachments: [...parts] };
}

describe("the limits the two layers share", () => {
  it("states the same numbers the renderer's boundary test pins", () => {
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

describe("image pixel limits", () => {
  it("accepts a PNG whose long edge is exactly the ceiling", () => {
    expect(
      readWorkspaceAttachments(message([imagePayload("image/png", pngBytes(2000, 2000))])),
    ).not.toBeNull();
  });

  it("refuses a short, wide PNG whose long edge is over the ceiling", () => {
    // The case a byte rule cannot catch: a 2500x100 banner is a few hundred
    // bytes, and the engine re-encodes it to 2000x80 with no signal.
    expect(
      readWorkspaceAttachments(message([imagePayload("image/png", pngBytes(2500, 100))])),
    ).toBeNull();
    expect(
      readWorkspaceAttachments(message([imagePayload("image/png", pngBytes(2001, 10))])),
    ).toBeNull();
    expect(
      readWorkspaceAttachments(message([imagePayload("image/png", pngBytes(10, 2001))])),
    ).toBeNull();
  });

  it("measures a JPEG by its frame header instead of its byte size", () => {
    expect(
      readWorkspaceAttachments(message([imagePayload("image/jpeg", jpegBytes(2000, 100))])),
    ).not.toBeNull();
    expect(
      readWorkspaceAttachments(message([imagePayload("image/jpeg", jpegBytes(2500, 100))])),
    ).toBeNull();
  });

  it("measures both WebP headers the engine can hand back", () => {
    expect(
      readWorkspaceAttachments(message([imagePayload("image/webp", webpVp8xBytes(2000, 1000))])),
    ).not.toBeNull();
    expect(
      readWorkspaceAttachments(message([imagePayload("image/webp", webpVp8xBytes(2500, 100))])),
    ).toBeNull();
    expect(
      readWorkspaceAttachments(message([imagePayload("image/webp", webpVp8lBytes(2000, 1000))])),
    ).not.toBeNull();
    expect(
      readWorkspaceAttachments(message([imagePayload("image/webp", webpVp8lBytes(2500, 100))])),
    ).toBeNull();
  });

  it("measures a GIF by its logical screen descriptor", () => {
    expect(
      readWorkspaceAttachments(message([imagePayload("image/gif", gifBytes(2000, 1000))])),
    ).not.toBeNull();
    expect(
      readWorkspaceAttachments(message([imagePayload("image/gif", gifBytes(2500, 100))])),
    ).toBeNull();
  });

  it("refuses an image whose header states no size this layer can read", () => {
    const signatureOnly = pngBytes(10, 10).subarray(0, 8);

    expect(
      readWorkspaceAttachments(message([imagePayload("image/png", Buffer.from(signatureOnly))])),
    ).toBeNull();
  });

  it("refuses bytes that do not match the media type they claim", () => {
    expect(
      readWorkspaceAttachments(message([imagePayload("image/jpeg", pngBytes(10, 10))])),
    ).toBeNull();
  });
});

describe("image byte and count limits", () => {
  it("holds the per-image byte limit at exactly four mebibytes", () => {
    expect(
      readWorkspaceAttachments(
        message([imagePayload("image/png", pngBytes(10, 10, MAX_IMAGE_BYTES))]),
      ),
    ).not.toBeNull();
    expect(
      readWorkspaceAttachments(
        message([imagePayload("image/png", pngBytes(10, 10, MAX_IMAGE_BYTES + 1))]),
      ),
    ).toBeNull();
  });

  it("holds the total image budget at exactly eight mebibytes", () => {
    const half = pngBytes(10, 10, MAX_IMAGE_BYTES);

    expect(
      readWorkspaceAttachments(
        message([
          imagePayload("image/png", half, "one.png"),
          imagePayload("image/png", half, "two.png"),
        ]),
      ),
    ).not.toBeNull();
    expect(
      readWorkspaceAttachments(
        message([
          imagePayload("image/png", half, "one.png"),
          imagePayload("image/png", half, "two.png"),
          imagePayload("image/png", pngBytes(10, 10), "three.png"),
        ]),
      ),
    ).toBeNull();
  });

  it("refuses a fifth image", () => {
    const four = [1, 2, 3, 4].map((index) =>
      imagePayload("image/png", pngBytes(10, 10), `shot-${index}.png`),
    );
    const five = [...four, imagePayload("image/png", pngBytes(10, 10), "shot-5.png")];

    expect(readWorkspaceAttachments(message(four))).not.toBeNull();
    expect(readWorkspaceAttachments(message(five))).toBeNull();
  });
});

describe("text parts at the boundary", () => {
  it("accepts plain UTF-8 text and keeps it byte for byte", () => {
    const text = "caf\u00e9\nsecond line\n";
    const parsed = readWorkspaceAttachments(
      message([textPayload(text, "notes.md"), textPayload('{"a":"<b>"}', "data.json")]),
    );

    expect(parsed?.attachments).toEqual([
      { kind: "text", name: "notes.md", text },
      { kind: "text", name: "data.json", text: '{"a":"<b>"}' },
    ]);
  });

  it("refuses a NUL byte or another control character in text", () => {
    expect(readWorkspaceAttachments(message([textPayload("a\u0000b")]))).toBeNull();
    expect(readWorkspaceAttachments(message([textPayload("a\u0001b")]))).toBeNull();
    expect(readWorkspaceAttachments(message([textPayload("a\u007fb")]))).toBeNull();
    // Tab, newline and carriage return are text anybody meant to attach.
    expect(readWorkspaceAttachments(message([textPayload("a\tb\r\nc")]))).not.toBeNull();
  });

  it("refuses a lone surrogate, which has no UTF-8 encoding to preserve", () => {
    expect(readWorkspaceAttachments(message([textPayload("broken \ud800 text")]))).toBeNull();
  });

  it("refuses a fifth text file and text past 128 KiB", () => {
    const four = [1, 2, 3, 4].map((index) => textPayload(`line ${index}\n`, `note-${index}.txt`));

    expect(readWorkspaceAttachments(message(four))).not.toBeNull();
    expect(
      readWorkspaceAttachments(message([...four, textPayload("one more\n", "note-5.txt")])),
    ).toBeNull();
    expect(
      readWorkspaceAttachments(message([textPayload("a".repeat(MAX_TEXT_TOTAL_BYTES))])),
    ).not.toBeNull();
    expect(
      readWorkspaceAttachments(message([textPayload("a".repeat(MAX_TEXT_TOTAL_BYTES + 1))])),
    ).toBeNull();
  });
});
