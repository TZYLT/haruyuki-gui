/**
 * How big a pushed frame may be: the one copy of that answer.
 *
 * The control channel carries one frame per message and never batches, so a
 * frame over this ceiling has nowhere to go. It cannot be split, because a
 * frame is the unit the sequencer numbers and the renderer matches; and it must
 * not be cut, because a half-drawn list is a page that is wrong without saying
 * so, while the same value is still one `session.select` away in full.
 *
 * The number therefore decides a user-visible outcome: a `session.view` that
 * carries a pending approval and measures over the ceiling is **dropped, not
 * truncated**, so the approval never appears and nothing says why. Two shells
 * each carrying their own copy of the number is how one of them quietly starts
 * dropping frames the other still sends, which is why the definition lives here
 * and every producer imports it.
 *
 * Measuring, not estimating
 *   The size is taken from the bytes that would actually be sent, not from the
 *   shape of the value. A turn with hundreds of blocks is small in description
 *   and large in fact, and the envelope's own fields grow with a selector's
 *   params, so an estimate of the body alone would be a second, quieter answer
 *   to "how big". UTF-8 bytes are what the channel carries; a UTF-16 string
 *   length would under-count every non-ASCII body.
 *
 * Nothing here reads a clock, opens a socket or imports a host API: the module
 * is arithmetic over a serialized frame, so both shells and a plain Node test
 * can share it.
 */

import type { Frame } from "@haruyuki/protocol";

/**
 * The largest a frame may be, in UTF-8 bytes, **envelope included**, and the
 * test is `<=`.
 *
 * Read those three properties together, because each one alone is misread:
 *
 * - **A whole frame**, not its payload. The `t`, `reqId`, `instanceId` and
 *   `params` around a body are bytes the channel carries, so a body sized to
 *   exactly {@link VIEW_FRAME_LIMIT_BYTES} does **not** fit.
 * - **Inclusive.** A frame of exactly this many bytes still travels; only one
 *   byte more is refused. The comparison is `bytes <= VIEW_FRAME_LIMIT_BYTES`,
 *   never `<`, and an implementation that flips it drops a frame that used to
 *   arrive.
 * - **The channel's number**, not this package's choice; it is named here so
 *   the one place that measures and the tests that pin it read the same value.
 */
export const VIEW_FRAME_LIMIT_BYTES = 16 * 1024;

/**
 * The number of UTF-8 bytes one frame occupies on the wire, or `null` when the
 * frame cannot be serialized at all.
 *
 * `null` is its own answer rather than a zero or a throw. A frame holding a
 * cycle, a `BigInt` or an object with a throwing `toJSON` cannot be carried by
 * any channel, so a caller that only asked "does this fit" must not be told
 * "yes" by a silent zero, and must not be taken down by the measurement itself:
 * this runs inside a store's publish callback, where a throw would cost the
 * subscription rather than the one frame.
 *
 * @param frame the frame to measure, already assembled
 * @returns its serialized size in bytes, or `null` when it cannot be serialized
 */
export function frameByteLength(frame: Frame): number | null {
  let serialized: string;

  try {
    serialized = JSON.stringify(frame);
  } catch {
    return null;
  }

  // `JSON.stringify` can return `undefined` for a value it cannot represent at
  // the root (a bare function, a symbol). `Frame` is always an object, so this
  // is defence rather than a case the type admits.
  if (typeof serialized !== "string") return null;

  return Buffer.byteLength(serialized, "utf8");
}

/**
 * Whether one assembled frame may be pushed on the control channel.
 *
 * A frame that cannot be serialized is refused for the same reason an oversized
 * one is: neither can travel, and the one-shot select that carries the same
 * value has no ceiling.
 *
 * @param frame the frame to judge
 * @returns `true` when it fits the channel and can be serialized
 */
export function fitsControlChannel(frame: Frame): boolean {
  const bytes = frameByteLength(frame);

  return bytes !== null && bytes <= VIEW_FRAME_LIMIT_BYTES;
}
