/**
 * The approval seam, mounted where the conversation's agent is known.
 *
 * Why a boundary rather than a value threaded from the shell
 *   The set is scoped by agent, and the agent is only known once the runtime has
 *   resolved the conversation: it arrives on the status channel after the shell
 *   has already rendered. A boundary that reads the same store the page reads
 *   means one component re-renders when the pair settles instead of the whole
 *   route, and the frame never sees the pair at all.
 *
 * Why the subscription lives here and not in the store
 *   Whether an agent is being shown is a fact about this window's tree, not about
 *   the bridge. The store holds and publishes a set with no subscription at all
 *   (a test does exactly that), and this component is the one place that decides
 *   which agent the set is for.
 *
 * Why the store is passed in rather than built here
 *   The bridge writes into the store before any component exists: the first
 *   `session.view` can arrive while the shell is still mounting. A store built in
 *   this component would be written into by nobody, and the frames would land on
 *   the module-scope instance and never reach a bar.
 */

import { useEffect, useMemo, type ReactElement, type ReactNode } from "react";

import { FrameApprovalsProvider, type FrameApprovals } from "@haruyuki/ui";

import type { ApprovalsStore } from "./approvals.js";

/**
 * The instance id the window's subscriptions belong to.
 *
 * One subscription per window: the core replaces an instance's entry when it is
 * re-subscribed, and a second id would leave a second entry answering the same
 * selector -- two frames per change, racing to set the same set.
 */
export const APPROVALS_INSTANCE_ID = "window-approvals";

/** Props of {@link ApprovalsHost}. */
export interface ApprovalsHostProps {
  /** The window's store; written into by the bridge, published here. */
  readonly store: ApprovalsStore;
  /**
   * The agent whose waiting requests are shown, or `null` before one is known.
   *
   * `null` releases the subscription: there is nothing to scope a request to, and
   * a subscription with no agent id is refused by the core as bad params.
   */
  readonly agentId: string | null;
  readonly conversationId?: string | null;
  /** The subtree that draws the bars. */
  readonly children: ReactNode;
}

/**
 * Provide the approvals of one agent to the pages below.
 *
 * @param props the store, the agent and the subtree
 * @returns the provider element
 */
export function ApprovalsHost({
  store,
  agentId,
  conversationId,
  children,
}: ApprovalsHostProps): ReactElement {
  useEffect(() => {
    if (agentId === null) {
      store.unwatch();

      return;
    }

    store.watch(agentId, conversationId ?? undefined);

    // Releasing on unmount stops the core from pushing frames at a window that is
    // gone. An agent change is the store's own business: `watch` cancels the
    // previous subscription before it opens the new one.
    return () => {
      store.unwatch();
    };
  }, [agentId, conversationId, store]);

  const value = useMemo<FrameApprovals>(
    () => ({
      get: () => store.get(),
      subscribe: (listener) => store.subscribe(listener),
      answer: (answer, scope) => store.answer(answer, scope),
    }),
    [store],
  );

  return <FrameApprovalsProvider value={value}>{children}</FrameApprovalsProvider>;
}
