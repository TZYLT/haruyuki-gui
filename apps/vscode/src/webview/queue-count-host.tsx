/**
 * The queued-turn count seam inside a panel.
 *
 * Why a boundary rather than a prop on the page host
 *   The count comes from a subscription, and the subscription is scoped by the
 *   conversation the host resolved. Both facts belong to this document's
 *   lifetime, not to one page instance: a panel draws one page, but the figure it
 *   draws is the conversation's, and the conversation arrives as a message after
 *   the first render.
 *
 * Why a conversation change clears the count
 *   The store is subscribed per conversation, so "the old figure" and "no figure"
 *   are different states and only the second may be drawn while the new answer is
 *   in flight. The store clears it; this component only names the conversation.
 *
 * Why nothing is posted before a conversation exists
 *   A count is drawn only from an answer the core pushed, and the core refuses a
 *   subscription that names no conversation as bad params. Before one, the store
 *   holds `null` and the page draws nothing; the boundary still renders, so the
 *   frame is mounted once rather than remounted when the identity lands.
 */

import { useEffect, useMemo, type ReactElement, type ReactNode } from "react";

import { FrameQueueCountProvider, type FrameQueueCount } from "@haruyuki/ui";

import type { SessionViewsStore } from "./session-views.js";

/**
 * The instance id the queue-count subscription belongs to.
 *
 * Its own id, not the page's: the core keeps one subscription per instance id,
 * and the tab-activity subscription already owns the page's. Sharing it would
 * make the two replace each other, and the panel would lose whichever answer it
 * asked for second.
 */
export const QUEUE_COUNT_INSTANCE_ID = "panel-queued-count";

/** Props of {@link PanelQueueCountHost}. */
export interface PanelQueueCountHostProps {
  /** The store the frames are applied to. */
  readonly views: SessionViewsStore;
  /**
   * The conversation whose queued turns this panel reports, or `null` before the
   * host has named one.
   */
  readonly conversationId: string | null;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Provide the queued-turn count of one conversation to the page below.
 *
 * @param props the store, the conversation and the subtree
 * @returns the provider element
 */
export function PanelQueueCountHost(props: PanelQueueCountHostProps): ReactElement {
  const { views, conversationId } = props;

  useEffect(() => {
    if (conversationId === null) return;

    views.watchQueueCount(QUEUE_COUNT_INSTANCE_ID, conversationId);

    // Released on unmount and on a conversation change: the core replaces an
    // instance's entry only when it is re-subscribed, so a subscription left open
    // would keep pushing another conversation's count at a panel that moved on.
    // The null arm above needs no release of its own -- a conversation becoming
    // unknown runs this cleanup first.
    return () => {
      views.unwatchQueueCount(QUEUE_COUNT_INSTANCE_ID);
    };
  }, [conversationId, views]);

  const value = useMemo<FrameQueueCount>(
    () => ({
      get: (): number | null => views.getSnapshot().queuedCount,
      subscribe: (listener) => views.subscribe(listener),
    }),
    [views],
  );

  return <FrameQueueCountProvider value={value}>{props.children}</FrameQueueCountProvider>;
}
