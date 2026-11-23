/**
 * The desktop shell's session wiring: an adapter, and nothing more.
 *
 * The behaviour lives in `@haruyuki/core/session/wiring.js` because both shells
 * need all of it, and a second copy would be two answers to "what does a
 * `session.subscribe` turn into". What is left here is the one thing that is
 * genuinely this shell's: the bridge's `send` is the shape core is handed, so
 * the adapter exists to name that decision in one place rather than at the
 * composition root.
 *
 * Why this file still exists at all
 *   The composition root imports from `./session/wiring.js` and the session
 *   tests re-export through it, so deleting it would be a rename of every call
 *   site for no behaviour. Keeping it also gives the desktop a place to say, in
 *   its own vocabulary, which sink it passes — the bridge's producer sink,
 *   never a renderer-bound sender.
 *
 * What it deliberately does not do
 *   It adds no counter, no retry, no filtering and no second copy of the frame
 *   ceiling. The ceiling is `VIEW_FRAME_LIMIT_BYTES` in core, re-exported here
 *   so a desktop test keeps one import path; the constant itself has exactly
 *   one definition and it is not in this file.
 */

import type { Frame } from "@haruyuki/protocol";
import { createSessionWiring as createCoreSessionWiring } from "@haruyuki/core";
import type { SessionFrameSink, SessionWiring, SessionWiringOptions } from "@haruyuki/core";

/**
 * The ceiling, re-exported rather than redeclared.
 *
 * A test that wants to prove "no pushed frame is over the limit" reads the same
 * number production reads, and there is still exactly one definition of it in
 * the repository.
 */
export { VIEW_FRAME_LIMIT_BYTES } from "@haruyuki/core";

/** What the composition root supplies. */
export interface DesktopSessionWiringOptions {
  /** The assembled store; the shell builds it once for the app's lifetime. */
  readonly store: SessionWiringOptions["store"];
  /**
   * The bridge's producer sink, exactly `BridgeWiring.send`.
   *
   * Named here rather than taking the host object so the wiring stays a pure
   * function of its inputs: the host replaces the session behind it on a reload,
   * and this module must not hold the host to stay correct.
   */
  readonly send: SessionFrameSink;
}

export type { SessionFrameSink, SessionWiring, SessionWiringOptions } from "@haruyuki/core";

/**
 * Build the session wiring over the bridge's sink.
 *
 * @param options the store and the bridge's producer sink
 * @returns the control-frame consumer, the change sink and the disposer
 */
export function createSessionWiring(options: DesktopSessionWiringOptions): SessionWiring {
  return createCoreSessionWiring({ store: options.store, send: options.send });
}

/** One frame, as the bridge carries it. Re-exported for the desktop's own tests. */
export type { Frame };
