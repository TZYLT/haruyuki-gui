/**
 * The `/clear` verdict the window last received, and the reader its commands use.
 *
 * Why a store instead of a prop
 *   The verdict is a fact about the live engine, not about one pane: the same
 *   answer holds for every conversation a window draws. It arrives on the status
 *   channel, which the runtime gate already watches, so publishing it there keeps
 *   one reader for the status and one place a command surface asks. Threading it
 *   through the pane props instead would make each pane re-derive a fact none of
 *   them can observe.
 *
 * Why the default is refusal
 *   Before any status arrives nothing has been proven, and a permission point that
 *   defaulted to permission would run the create-and-open path on a shell that has
 *   never looked at its engine. Absence is answered as "not supported" with no
 *   reason, which is exactly how the shared table reads an unproven backend.
 */

import type { RuntimeStatus } from "../shared/runtime.js";

/** What the renderer may do with `/clear` right now. */
export interface ClearSupportFact {
  /** Whether the local create-and-open path is proven for the live engine. */
  readonly supported: boolean;
  /** The seam's refusal word, for the log; `null` when supported. */
  readonly reason: string | null;
}

/**
 * Read the clear field off one status answer.
 *
 * A failed status carries no runtime to decide about, so it publishes nothing;
 * the previous verdict is kept rather than replaced, because the failure page's
 * answer is a restart and the engine that comes back re-publishes its own proof.
 *
 * @param status the answer this window received, or `undefined` when unreadable
 * @returns the verdict, or `null` when the answer carried none
 */
export function clearSupportOfStatus(status: RuntimeStatus | undefined): ClearSupportFact | null {
  if (status === undefined || status.phase === "failed") return null;

  return status.clearSupport ?? null;
}

/** The last verdict published, or `null` before one. */
let current: ClearSupportFact | null = null;

/**
 * Record one status answer's verdict.
 *
 * @param fact the verdict, or `null` when the status carried none
 */
export function publishClearSupport(fact: ClearSupportFact | null): void {
  current = fact;
}

/**
 * Whether `/clear` may run here, as last published.
 *
 * @returns `true` only for a published positive verdict
 */
export function clearSupportNow(): boolean {
  return current?.supported === true;
}

/**
 * The reason behind the last refusal, for a log line.
 *
 * @returns the seam's word, or `null` when supported or unanswered
 */
export function clearRefusalNow(): string | null {
  return current?.reason ?? null;
}
