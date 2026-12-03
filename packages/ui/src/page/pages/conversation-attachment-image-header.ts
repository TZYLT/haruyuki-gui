/**
 * How an image states its own pixel size, read without decoding a pixel.
 *
 * Why this is a module of its own
 *   The attachment rules decide what a message may carry; reading four container
 *   headers is a narrower fact that needs no `File`, no translation and no state.
 *   Keeping the two apart leaves each module one responsibility, and the only
 *   caller that needs the bytes is the rule that refuses an image the engine
 *   would silently re-encode.
 */
import type { ImageMediaType } from "../drafts/conversation-attachments.js";

/** The pixel size an image states about itself, read from its header. */
export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

/** Read a short ASCII tag out of a byte array. */
function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

/** Read a 24-bit little-endian integer, as WebP's extended header stores sizes. */
function uint24At(bytes: Uint8Array, offset: number): number {
  const low = bytes[offset] ?? 0;
  const middle = bytes[offset + 1] ?? 0;
  const high = bytes[offset + 2] ?? 0;

  return low | (middle << 8) | (high << 16);
}

/** The pixel size of a PNG, from its IHDR chunk. */
function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null;

  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return null;
  }

  if (asciiAt(bytes, 12, 4) !== "IHDR") return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** The pixel size of a GIF, from its logical screen descriptor. */
function gifDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 10) return null;

  const header = asciiAt(bytes, 0, 6);

  if (header !== "GIF87a" && header !== "GIF89a") return null;

  const width = (bytes[6] ?? 0) | ((bytes[7] ?? 0) << 8);
  const height = (bytes[8] ?? 0) | ((bytes[9] ?? 0) << 8);

  return { width, height };
}

/**
 * The pixel size of a JPEG, from its first start-of-frame segment.
 *
 * The markers before the frame header are skipped by their stated length, which
 * is what lets a camera JPEG with EXIF and a colour profile be measured without
 * decoding any pixels.
 */
function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 4) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  let offset = 2;

  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;

    const marker = bytes[offset + 1] ?? 0;

    // Stand-alone markers carry no length payload.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    // End of image, or the start of the entropy-coded scan: no frame header was
    // found before it, so the size is not stated where it must be.
    if (marker === 0xd9 || marker === 0xda) return null;

    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);

    if (length < 2) return null;

    const isFrameHeader =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

    if (isFrameHeader) {
      const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);

      return { width, height };
    }

    offset += 2 + length;
  }

  return null;
}

/** The pixel size of a WebP, from whichever of its three headers is present. */
function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 30) return null;
  if (asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WEBP") return null;

  const chunk = asciiAt(bytes, 12, 4);

  // Extended format: the canvas size is stated as 24-bit values minus one.
  if (chunk === "VP8X") {
    return { width: 1 + uint24At(bytes, 24), height: 1 + uint24At(bytes, 27) };
  }

  // Lossless: two packed fields after the 0x2f signature.
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return null;

    const first = bytes[21] ?? 0;
    const second = bytes[22] ?? 0;
    const third = bytes[23] ?? 0;
    const fourth = bytes[24] ?? 0;

    return {
      width: 1 + (((second & 0x3f) << 8) | first),
      height: 1 + (((fourth & 0x0f) << 10) | (third << 2) | ((second & 0xc0) >> 6)),
    };
  }

  // Lossy: a three-byte frame tag, then the start code, then two 14-bit sizes.
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;

    return {
      width: (bytes[26] ?? 0) | (((bytes[27] ?? 0) & 0x3f) << 8),
      height: (bytes[28] ?? 0) | (((bytes[29] ?? 0) & 0x3f) << 8),
    };
  }

  return null;
}

/**
 * Read an image's pixel size from its header.
 *
 * @param bytes the image's own bytes
 * @param mediaType the type the file claims
 * @returns the size, or `null` when the header does not state one this module
 *   can read -- which is a refusal, not an unknown size to be guessed at
 */
export function readImageDimensions(
  bytes: Uint8Array,
  mediaType: ImageMediaType,
): ImageDimensions | null {
  switch (mediaType) {
    case "image/png":
      return pngDimensions(bytes);
    case "image/jpeg":
      return jpegDimensions(bytes);
    case "image/gif":
      return gifDimensions(bytes);
    case "image/webp":
      return webpDimensions(bytes);
  }
}
