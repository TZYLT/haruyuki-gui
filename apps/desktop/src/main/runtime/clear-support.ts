/**
 * The desktop runtime's `/clear` proof, as one field of its status.
 *
 * Why this is a field of the status rather than a channel of its own
 *   Whether `/clear` may run the shell's create-and-open path is a fact about the
 *   live engine: the backend word from the handshake and the build it reported.
 *   The status channel is where the window already learns what the runtime is, so
 *   the verdict rides beside the phase instead of opening a second stream that
 *   could disagree with it. A page reading one answer and a status reading the
 *   other is exactly the drift this avoids.
 *
 * Why the field is absent rather than `false` before a decision
 *   A window with no runtime has no opinion to publish. Publishing `unsupported`
 *   there would turn "nobody has looked" into "the shell refuses", and the
 *   renderer would have no way to tell the two apart when a start is still in
 *   flight. Absent means no answer, and the transport answers "not supported"
 *   without a reason -- the same state as a runtime that has not reported yet.
 *
 * Why the decision lives here and not in the renderer
 *   The seam compares the engine's own handshake frame, which only the main
 *   process holds. The renderer receives the verdict, never the raw frame, so a
 *   second decision there would be a decision over values it was handed.
 */

import { decideLocalClear } from "./local-backend-clear.js";
import type { EngineHost } from "../supervision/engine-host.js";

/** What the renderer may do with `/clear` right now, in the seam's vocabulary. */
export interface DesktopClearSupport {
  /** Whether the local create-and-open path is proven for the current engine. */
  readonly supported: boolean;
  /** The seam's refusal word, or `null` when supported. */
  readonly reason: string | null;
}

/**
 * The clear field for one runtime status.
 *
 * @param host the live engine host, or `null` before one is attached
 * @returns the status member, absent when there is no engine to decide about
 */
export function desktopClearSupport(
  host: EngineHost | null,
): { readonly clearSupport: DesktopClearSupport } | Record<string, never> {
  const engine = host?.engine;

  if (engine === undefined) return {};

  const verdict = decideLocalClear({
    ready: engine.state === "ready",
    appServerInfo: engine.appServerInfo ?? null,
  });

  return {
    clearSupport: verdict.ok
      ? { supported: true, reason: null }
      : { supported: false, reason: verdict.reason },
  };
}
