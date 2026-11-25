/**
 * The renderer's voice in the shell's log.
 *
 * Why this exists
 *   Everything a page said used to go to the developer console, which a support
 *   bundle does not collect. A defect that lived entirely in this process therefore
 *   left no trace in the file anyone reads, and three separate fixes were aimed at
 *   the main process because its half was the only half that could be observed
 *   while the fault was here.
 *
 *   It is deliberately not a logging API. The payload is a short code and a bag of
 *   counters; the main process prefixes the code with `renderer.` and may drop
 *   anything it does not like.
 *
 * Why fire and forget
 *   A diagnostic that could delay a frame, or reject on a tearing-down window,
 *   would be worse than the silence it replaces. Nothing depends on the answer, and
 *   a document with no bridge simply says nothing.
 */

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** The longest code the main process will accept, mirrored so we do not send more. */
const MAX_CODE = 64;

/**
 * Say one diagnostic thing to the main process.
 *
 * @param code the event name; anything longer than the cap is dropped here rather
 *   than sent and refused
 * @param detail counters and ids, never message text
 */
export function reportDiagnostic(code: string, detail?: Record<string, unknown>): void {
  // Read at call time. This module is imported by files that run before the
  // preload's surface is installed, and a value captured at import would be the
  // absence rather than the surface.
  const surface = typeof window === "undefined" ? undefined : window.haruyuki;

  if (surface === undefined || code === "" || code.length > MAX_CODE) return;

  void Promise.resolve()
    .then(() => surface.invoke(BRIDGE_CHANNEL_NAMES.diagEvent, { code, detail: detail ?? {} }))
    .catch(() => undefined);
}
