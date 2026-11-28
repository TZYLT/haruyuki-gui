/**
 * The approval seam inside a panel.
 *
 * Why a boundary rather than a prop on the page host
 *   The set comes from a subscription, and the subscription is scoped by the
 *   agent the host resolved. Both facts belong to this document's lifetime, not
 *   to one page instance: a panel draws one page, but the set it draws bars from
 *   is the agent's, and the agent arrives as a message after the first render.
 *
 * Why the answer is a message and not a command
 *   The panel's command route carries envelope-shaped calls, and an approval
 *   answer is not one: the extension host has to read the answer, narrow it and
 *   name the request id it answered. Posting the answer as a message kind lets
 *   that host keep the vocabulary and keeps the capability name out of the
 *   webview, which is the same rule both shells follow for sending.
 *
 * Why nothing is posted before an agent exists
 *   A bar is drawn only from a set the core pushed, and the core only pushes to a
 *   subscription that named an agent. Before one, the set is empty and there is
 *   nothing to answer; the boundary still renders, so the frame is mounted once
 *   rather than remounted when the identity lands.
 */

import { useEffect, useMemo, type ReactElement, type ReactNode } from "react";

import {
  FrameApprovalsProvider,
  type ApprovalAnswer,
  type ApprovalScope,
  type FrameApprovals,
} from "@haruyuki/ui";
import type { ApprovalEntity } from "@haruyuki/protocol";

import { webviewApi } from "./bridge.js";
import type { PanelLiveFeedStore } from "./panel-live-feed.js";
import type { SessionViewsStore } from "./session-views.js";

/**
 * The instance id the approval subscription belongs to.
 *
 * Its own id, not the page's: the core keeps one subscription per instance id,
 * and the tab-activity subscription already owns the page's. Sharing it would
 * make the two replace each other, and the panel would lose whichever answer it
 * asked for second.
 */
export const APPROVALS_INSTANCE_ID = "panel-approvals";

/** Props of {@link PanelApprovalsHost}. */
export interface PanelApprovalsHostProps {
  /** The store the frames are applied to. */
  readonly views: SessionViewsStore;
  /**
   * The agent whose waiting requests this panel shows, or `null` before the host
   * has named one.
   */
  readonly agentId: string | null;
  readonly conversationId?: string | null;
  /**
   * The page's blocks, so an answered call can leave the approval gate at once.
   *
   * Optional because the boundary can be mounted without a live feed in a test,
   * and the bar is worth drawing either way. When it is absent the answer is still
   * sent; the card merely keeps saying it is waiting until a frame arrives, which
   * is the behaviour this callback exists to remove.
   */
  readonly liveFeed?: PanelLiveFeedStore;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Post one answer to the extension host.
 *
 * @param answer the answer as the bar stated it
 * @param scope the request's own agent and conversation
 */
function postAnswer(answer: ApprovalAnswer, scope: ApprovalScope): void {
  webviewApi()?.postMessage({
    kind: "approval.answer",
    answer,
    agentId: scope.agentId,
    conversationId: scope.conversationId,
  });
}

/**
 * Provide the agent's waiting approvals to the page below.
 *
 * @param props the store, the agent and the subtree
 * @returns the provider element
 */
export function PanelApprovalsHost(props: PanelApprovalsHostProps): ReactElement {
  const { views, agentId, conversationId, liveFeed } = props;

  useEffect(() => {
    if (agentId === null) return;

    views.watchApprovals(APPROVALS_INSTANCE_ID, agentId, conversationId ?? undefined);

    // Released on unmount and on an agent change: the core replaces an
    // instance's entry only when it is re-subscribed, so a subscription left open
    // would keep pushing another agent's requests at a panel that moved on.
    return () => {
      views.unwatchApprovals(APPROVALS_INSTANCE_ID);
    };
  }, [agentId, conversationId, views]);

  const value = useMemo<FrameApprovals>(
    () => ({
      get: (): readonly ApprovalEntity[] => views.getSnapshot().pendingApprovals,
      subscribe: (listener) => views.subscribe(listener),
      answer: (answer: ApprovalAnswer, scope: ApprovalScope): void => {
        // The block leaves the approval gate here, before the message is even
        // posted, because the engine sends nothing between an answer and a result:
        // no "started" frame, and a tool that prints nothing sends no interim one.
        // Without this the card keeps saying the reader is still being waited on,
        // for as long as the tool runs -- the same defect the desktop shell had,
        // closed in the same place relative to its own blocks.
        //
        // The call is found through the request the bar answered, which is the only
        // identity the bar holds; the entity carries the call id.
        const requestId = answer.requestId;
        const entity = views
          .getSnapshot()
          .pendingApprovals.find((row) => row.requestId === requestId);

        if (liveFeed !== undefined && entity?.toolCallId != null) {
          liveFeed.applyApprovalAnswer({
            toolCallId: entity.toolCallId,
            approved: answer.kind !== "deny",
          });
        }

        postAnswer(answer, scope);
      },
    }),
    [views, liveFeed],
  );

  return <FrameApprovalsProvider value={value}>{props.children}</FrameApprovalsProvider>;
}
