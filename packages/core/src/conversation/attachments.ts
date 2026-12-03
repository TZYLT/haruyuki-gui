/**
 * What a message may carry, and how the host turns it into engine content.
 *
 * Why this is shared rather than a desktop module
 *   The panel and the window accept the same files, refuse the same shapes and
 *   hand the engine the same content parts. The rules -- byte caps, the count
 *   caps, the image long edge read from the header, the text boundary line --
 *   are facts about the wire and about what the two shells already previewed, so
 *   they live once here. A second copy in the other shell would drift on the
 *   first engine or preview change.
 *
 * Why the payload is validated again on this side
 *   The renderer refuses what it already knows is too large, but it is not the
 *   boundary. A host verifies the shapes it is handed: the base64 alphabet and
 *   the round trip, the image's stated edges, the text's encoding, the names.
 *   That check is what keeps "the preview is the body that was sent" true even
 *   when the page is older or broken.
 *
 * Why there is no path anywhere
 *   A reader chooses files; they do not tell an agent where their home directory
 *   is. A record carries a name, a media type, a size and the content, and
 *   nothing else.
 */
export type MessageAttachment =
  | {
      readonly kind: "image";
      readonly name: string;
      readonly mimeType: string;
      readonly dataBase64: string;
    }
  | { readonly kind: "text"; readonly name: string; readonly text: string };

/** The attachments one message carries, and the sender's own name for the send. */
export interface MessageAttachments {
  readonly attachments: readonly MessageAttachment[];
  readonly clientMessageId?: string;
}

const BYTE = 1024;

/** How many images one message may carry. */
export const MAX_IMAGE_COUNT = 4;

/** How large one image may be, in bytes. */
export const MAX_IMAGE_BYTES = 4 * BYTE * BYTE;

/** How large all images of one message may be together, in bytes. */
export const MAX_IMAGE_TOTAL_BYTES = 8 * BYTE * BYTE;

/** How many text files one message may carry. */
export const MAX_TEXT_COUNT = 4;

/** How large all text of one message may be, in decoded bytes. */
export const MAX_TEXT_TOTAL_BYTES = 128 * BYTE;

/** How many attachments one message may carry, of either kind together. */
export const MAX_ATTACHMENT_COUNT = MAX_IMAGE_COUNT + MAX_TEXT_COUNT;

/**
 * The largest long edge an image may have.
 *
 * The engine compares the longer side, not the byte size: a 2500x100 banner is
 * under every byte cap and is still re-encoded to 2000x80 before the message is
 * stored, with no error and no signal to the renderer. The renderer refuses that
 * shape before the reader waits on it; this module refuses it again because the
 * renderer is an optimisation and this is the boundary.
 */
export const MAX_IMAGE_EDGE = 2000;

/** A pixel size an image states about itself. */
interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** The PNG file signature; its IHDR chunk follows it and states the size. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Read a short ASCII tag, refusing to guess past the end of the buffer. */
function asciiAt(buffer: Buffer, offset: number, length: number): string {
  if (offset < 0 || offset + length > buffer.length) return "";

  return buffer.toString("ascii", offset, offset + length);
}

/** The pixel size of a PNG, from its IHDR chunk. */
function pngSize(buffer: Buffer): ImageSize | null {
  if (buffer.length < 24) return null;
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (asciiAt(buffer, 12, 4) !== "IHDR") return null;

  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** The pixel size of a GIF, from its logical screen descriptor. */
function gifSize(buffer: Buffer): ImageSize | null {
  if (buffer.length < 10) return null;

  const header = asciiAt(buffer, 0, 6);

  if (header !== "GIF87a" && header !== "GIF89a") return null;

  return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
}

/**
 * The pixel size of a JPEG, from its first start-of-frame segment.
 *
 * Every segment before the frame header is skipped by its stated length, which
 * is what lets a camera JPEG with an EXIF block and a colour profile be measured
 * without decoding a single pixel.
 */
function jpegSize(buffer: Buffer): ImageSize | null {
  if (buffer.length < 4) return null;
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;

  let offset = 2;

  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) return null;

    const marker = buffer[offset + 1] ?? 0;

    // Stand-alone markers carry no length payload.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    // End of image, or the start of the entropy-coded scan: no frame header was
    // found before it, so the size is not stated where it must be.
    if (marker === 0xd9 || marker === 0xda) return null;

    const length = buffer.readUInt16BE(offset + 2);

    if (length < 2) return null;

    const isFrameHeader =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

    if (isFrameHeader) {
      return {
        width: buffer.readUInt16BE(offset + 7),
        height: buffer.readUInt16BE(offset + 5),
      };
    }

    offset += 2 + length;
  }

  return null;
}

/** The pixel size of a WebP, from whichever of its three headers is present. */
function webpSize(buffer: Buffer): ImageSize | null {
  if (buffer.length < 30) return null;
  if (asciiAt(buffer, 0, 4) !== "RIFF" || asciiAt(buffer, 8, 4) !== "WEBP") return null;

  const chunk = asciiAt(buffer, 12, 4);

  // Extended format: the canvas size is stated as 24-bit values minus one.
  if (chunk === "VP8X") {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  }

  // Lossless: two packed fields after the 0x2f signature.
  if (chunk === "VP8L") {
    if (buffer[20] !== 0x2f) return null;

    const first = buffer[21] ?? 0;
    const second = buffer[22] ?? 0;
    const third = buffer[23] ?? 0;
    const fourth = buffer[24] ?? 0;

    return {
      width: 1 + (((second & 0x3f) << 8) | first),
      height: 1 + (((fourth & 0x0f) << 10) | (third << 2) | ((second & 0xc0) >> 6)),
    };
  }

  // Lossy: a three-byte frame tag, then the start code, then two 14-bit sizes.
  if (chunk === "VP8 ") {
    if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return null;

    return {
      width: (buffer[26] ?? 0) | (((buffer[27] ?? 0) & 0x3f) << 8),
      height: (buffer[28] ?? 0) | (((buffer[29] ?? 0) & 0x3f) << 8),
    };
  }

  return null;
}

/** The pixel size the header states, or `null` when it states none this reads. */
function imageSize(buffer: Buffer, mime: string): ImageSize | null {
  switch (mime) {
    case "image/png":
      return pngSize(buffer);
    case "image/jpeg":
      return jpegSize(buffer);
    case "image/gif":
      return gifSize(buffer);
    case "image/webp":
      return webpSize(buffer);
    default:
      return null;
  }
}

function validImage(buffer: Buffer, mime: string): boolean {
  switch (mime) {
    case "image/png":
      return buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/jpeg":
      return buffer.subarray(0, 3).toString("hex") === "ffd8ff";
    case "image/gif":
      return /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString("ascii"));
    case "image/webp":
      return (
        buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP"
      );
    default:
      return false;
  }
}

/**
 * Whether an image's stated long edge is inside the engine's ceiling.
 *
 * A header this module cannot read is not a size it can vouch for, so it is a
 * refusal: the engine's own resizing would then silently change what the
 * renderer previewed, which is the fact this check exists to prevent.
 */
function imageEdgeFits(buffer: Buffer, mime: string): boolean {
  const size = imageSize(buffer, mime);

  return size !== null && size.width <= MAX_IMAGE_EDGE && size.height <= MAX_IMAGE_EDGE;
}

/** Whether text is well-formed UTF-16, the only shape UTF-8 can carry exactly. */
function wellFormedText(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);

      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
        continue;
      }

      return false;
    }

    if (code >= 0xdc00 && code <= 0xdfff) return false;
  }

  return true;
}

/**
 * Whether text is the plain document the renderer previewed.
 *
 * The renderer decodes strictly and refuses control characters, so a payload
 * that reaches this side with either is not one any accepted file produced; a
 * lone surrogate has no UTF-8 encoding at all and would be replaced on the way
 * to the engine, which would make "the preview is the body" false.
 */
function plainText(text: string): boolean {
  if (!wellFormedText(text)) return false;

  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;

    if (code === 0 || code === 0x7f) return false;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
  }

  return true;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.trim() !== "" &&
    name.length <= 255 &&
    !/[\\/\r\n]/.test(name) &&
    !name.includes(String.fromCharCode(0))
  );
}

export function readMessageAttachments(raw: unknown): MessageAttachments | null {
  if (!record(raw)) return null;
  const attachments = raw["attachments"];
  const clientMessageId = raw["clientMessageId"];
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  if (attachments.length > MAX_ATTACHMENT_COUNT) return null;
  if (
    clientMessageId !== undefined &&
    (typeof clientMessageId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(clientMessageId))
  )
    return null;

  let imageCount = 0;
  let imageBytes = 0;
  let textCount = 0;
  let textBytes = 0;
  const decoded: MessageAttachment[] = [];
  for (const value of attachments as readonly unknown[]) {
    if (!record(value)) return null;
    const { kind, name, text, mimeType, dataBase64 } = value;
    if (!validName(name)) return null;
    if (kind === "text") {
      if (typeof text !== "string" || !plainText(text)) return null;
      textCount += 1;
      textBytes += Buffer.byteLength(text);
      if (textCount > MAX_TEXT_COUNT || textBytes > MAX_TEXT_TOTAL_BYTES) return null;
      decoded.push({ kind, name, text });
      continue;
    }
    if (
      kind !== "image" ||
      typeof mimeType !== "string" ||
      typeof dataBase64 !== "string" ||
      dataBase64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)
    )
      return null;
    const image = Buffer.from(dataBase64, "base64");
    imageCount += 1;
    imageBytes += image.length;
    if (
      imageCount > MAX_IMAGE_COUNT ||
      image.length > MAX_IMAGE_BYTES ||
      imageBytes > MAX_IMAGE_TOTAL_BYTES ||
      image.toString("base64") !== dataBase64 ||
      !validImage(image, mimeType) ||
      !imageEdgeFits(image, mimeType)
    )
      return null;
    decoded.push({ kind, name, mimeType, dataBase64 });
  }
  return { attachments: decoded, ...(clientMessageId === undefined ? {} : { clientMessageId }) };
}

export function messagePayload(text: string, files: MessageAttachments): Record<string, unknown> {
  const content = messageContent(text, files);
  return {
    kind: "create_message",
    image_failure_mode: "strict",
    messages: [
      {
        role: "user",
        content,
        ...(files.clientMessageId === undefined
          ? {}
          : { client_message_id: files.clientMessageId }),
      },
    ],
  };
}

export function messageContent(text: string, files: MessageAttachments) {
  return [
    ...(text.trim() === "" ? [] : [{ type: "text", text }]),
    ...files.attachments.map((file) =>
      file.kind === "image"
        ? {
            type: "image",
            source: { type: "base64", media_type: file.mimeType, data: file.dataBase64 },
          }
        : { type: "text", text: `Attachment: ${file.name}\n\n${file.text}` },
    ),
  ];
}
