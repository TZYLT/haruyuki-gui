/**
 * The subagent-run seam inside a panel.
 *
 * Why a pull and not a subscription
 *   This is the one place in the panel that reads a selector without watching
 *   it, and the reason is a property of the core's wiring rather than a
 *   preference: `entity.subagents` is answered only on demand. The core keeps a
 *   set of selectors it refuses to push -- the run list is one of them, because
 *   its size grows with how much the engine has written rather than with how much
 *   of it is on screen -- and its view emitter returns early for every name in
 *   that set. A `session.subscribe` naming `entity.subagents` is therefore
 *   recorded, believed by the page, and never answered. Mirroring the
 *   queued-count subscription here produces a panel that shows no runs forever
 *   with nothing to report.
 *
 *   The next person to read this will be tempted to "fix" the pull into a
 *   subscription for symmetry with `queue-count-host.tsx`. That change compiles,
 *   passes the obvious test, and silently stops delivering anything. It is a
 *   pull because the core will not push it.
 *
 * Why the reading is re-taken when a turn ends
 *   Nothing corrects a one-shot answer afterwards. A run appears, or changes
 *   status, while the turn that spawned it runs, and the only moment the panel
 *   can know a turn ended without new plumbing is the tab-activity push it
 *   already receives: that view carries `streaming`, and it is folded from the
 *   conversation's open turns, so a true-to-false edge is exactly "the turn the
 *   reader was watching has finished". That edge is the refresh.
 *
 * Why a conversation switch drops the reading
 *   The store clears it, for the same reason it clears the queued count: the
 *   previous conversation's runs are not this one's, and a list left in place
 *   draws another page's delegation while looking exactly like a fresh answer.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";

import type { SubagentEntity } from "@haruyuki/protocol";

import type { SessionViewsStore } from "./session-views.js";

/**
 * The instance id the one-shot subagent reads are asked with.
 *
 * Its own id rather than the page's: a select is one-shot and names no instance
 * in its answer, but the request still carries one, and sharing the page's would
 * make a select's body indistinguishable from a subscription's on the wire.
 */
export const SUBAGENTS_INSTANCE_ID = "panel-subagents";

/**
 * Read the runs of one conversation, re-reading when a turn ends.
 *
 * @param views the store the requests are posted through and the answers land in
 * @param conversationId the conversation on screen, or `null` before one exists
 * @returns the runs, or `undefined` while the host has not been answered
 */
export function usePanelSubagents(
  views: SessionViewsStore | null,
  conversationId: string | null,
): readonly SubagentEntity[] | undefined {
  const subscribe = views?.subscribe ?? (() => () => undefined);

  const running = useSyncExternalStore(subscribe, () => {
    return views?.getSnapshot().tabActivity?.streaming ?? null;
  });

  /** The last edge this component acted on, so one edge is one read. */
  const wasRunning = useRef<boolean | null>(null);

  useEffect(() => {
    // Nothing to read before a conversation exists, or before this host was
    // given a store at all. The core refuses a select that names no
    // conversation as bad params, which would be an error for a question the
    // page had no business asking yet.
    if (conversationId === null || views === null) return;

    views.readSubagents(SUBAGENTS_INSTANCE_ID, conversationId);
  }, [conversationId, views]);

  useEffect(() => {
    const previous = wasRunning.current;

    wasRunning.current = running;

    if (conversationId === null || views === null) return;
    if (running === null) return;

    // The first observation establishes the baseline rather than triggering a
    // read: the mount effect above already took one, and a second would be two
    // requests for one page.
    if (previous === null) return;
    if (previous === running) return;

    // Only the end of a turn is news. A false-to-true edge starts a turn, and a
    // run cannot have been added or finished by a turn that has just begun; the
    // read that edge would cost is one the end of the turn makes anyway.
    if (running) return;

    views.readSubagents(SUBAGENTS_INSTANCE_ID, conversationId);
  }, [conversationId, running, views]);

  return useSyncExternalStore(subscribe, () => views?.getSnapshot().subagents ?? undefined);
}
