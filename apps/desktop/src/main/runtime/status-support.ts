/**
 * The two status shapes a start publishes, and the rule for pushing them.
 *
 * Why the ready status is still stored rather than pushed
 *   A failed start already pushes its failure, and the failure page's own answer is
 *   a restart, so the renderer keeps asking `status` while the runtime is not ready.
 *   Pushing readiness as well would be a second stream for a fact the status
 *   channel already carries, and the poll cannot be dropped anyway -- a window
 *   created after the engine came up has no other way to hear the current answer.
 *   `publishReady` therefore stays silent, and that is also why the pair it would
 *   carry is not worth sending: the pair is cleared before it is published, so a
 *   push from there would wipe the one a window got from its boot URL.
 *
 * What is pushed, and why
 *   Exactly the changes a window can no longer poll for, because its watch stops at
 *   the first settled answer: a pair a ready transition resolved, a pair a send
 *   bound after that answer went out, and a restart starting. All three send
 *   `statusValue` itself on `RUNTIME_CHANGED_CHANNEL`, so a pushed answer and an
 *   asked one cannot disagree.
 *
 * The shapes are built here rather than inside the controller so the two places
 * that publish them cannot drift: a field added to one edge is added once.
 */

import type { RuntimeConversation, RuntimeStatus } from "../../shared/runtime.js";

/** What a start edge knows when it publishes. */
export interface StatusEdge {
  readonly appVersion: string;
  readonly source: "bundled" | "external" | "path";
  readonly engineVersion: string | undefined;
  /** Whatever the live host's `/clear` proof says right now, if anything. */
  readonly clearSupport?: { readonly supported: boolean; readonly reason: string | null };
}

/**
 * The status a restart publishes while the new engine is coming up.
 *
 * A restart is neither ready nor failed, so nothing else would tell the window:
 * its watch stopped on the ready answer it already had. The status carries no
 * pair, so the window keeps the pair it shows.
 *
 * @param edge the facts of the transition
 * @returns the starting status
 */
export function startingStatusOf(edge: StatusEdge): RuntimeStatus {
  return {
    phase: "starting",
    appVersion: edge.appVersion,
    source: edge.source,
    ...(edge.engineVersion === undefined ? {} : { engineVersion: edge.engineVersion }),
    ...(edge.clearSupport === undefined ? {} : { clearSupport: edge.clearSupport }),
  };
}

/**
 * The status a ready engine publishes, with whichever pair is known at this moment.
 *
 * @param edge the facts of the transition
 * @param conversation the pair the shell shows, or `null` when none is settled
 * @param externalNotice the notice a recovered external pick leaves behind
 * @returns the ready status
 */
export function readyStatusOf(
  edge: StatusEdge,
  conversation: RuntimeConversation | null,
  externalNotice?: string,
): RuntimeStatus {
  return {
    phase: "ready",
    appVersion: edge.appVersion,
    source: edge.source,
    ...(edge.engineVersion === undefined ? {} : { engineVersion: edge.engineVersion }),
    ...(externalNotice === undefined ? {} : { externalNotice }),
    conversation,
    ...(edge.clearSupport === undefined ? {} : { clearSupport: edge.clearSupport }),
  };
}
