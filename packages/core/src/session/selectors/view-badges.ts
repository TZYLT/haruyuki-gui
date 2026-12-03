/**
 * The badge arithmetic: what one conversation's badge reads as, and what one
 * agent's conversations add up to.
 *
 * A badge is two figures a page displays as one: the unread turns a watcher
 * missed, and the approvals still waiting on a decision. The counter that owns
 * the unread half lives outside the snapshot, so its answer is a seam; when it
 * has not been wired, the waiting approvals are still counted from the snapshot
 * and the unread half reads as zero. That is the one place a missing count
 * becomes a number, and it is deliberate: a display default, where "nothing
 * unread" is the safe reading, and a hidden badge would also hide the live
 * approvals.
 *
 * This module does not decide how a page draws a badge, and does not cap the
 * figure - it reports the capped form as a flag beside the number.
 */

import type { AgentBadge, SessionSnapshot } from "@haruyuki/protocol";

import { UNREAD_CAP, type UnreadBadge } from "../unread.js";
import { attempt, readCount, readId } from "./view-reads.js";

/**
 * The badge figures one conversation reports, as its owner computed them.
 *
 * A number and a flag rather than one pre-capped figure: the page draws the
 * number and the capped form from the same reading, and a second cap applied
 * downstream could disagree with this one.
 */
export type BadgeReading = {
  readonly unread: number;
  readonly approvals: number;
  readonly badge: number;
  readonly badgeCapped: boolean;
};

/**
 * The counter's answer for one agent's conversation, as the store injects it.
 *
 * `null` stands for an agent the caller could not name. No badge may be read
 * off a conversation id alone: every agent calls its primary conversation
 * `default`, and merging those readings is the bug this seam exists to stop.
 */
export type BadgeSeam = (
  agentId: string | null,
  conversationId: string,
) => Partial<UnreadBadge> | null | undefined;

/** One agent's conversation's figures, read against one snapshot. */
export type BadgeReader = (
  agentId: string | null,
  conversationId: string,
  snapshot: SessionSnapshot,
) => BadgeReading;

/**
 * Pending approvals for one agent's conversation, as the snapshot holds them.
 *
 * Scoped by the pair for the same reason as the seam above: an approval row
 * names its agent, and one agent's waiting request is not another's.
 */
function countPendingApprovals(
  agentId: string | null,
  conversationId: string,
  snapshot: SessionSnapshot,
): number {
  if (agentId === null) {
    return 0;
  }

  let pending = 0;

  for (const rows of snapshot.approvals.values()) {
    for (const row of rows) {
      if (readId(attempt(() => row.agentId, null)) !== agentId) {
        continue;
      }

      if (readId(attempt(() => row.conversationId, null)) === conversationId) {
        if (attempt(() => row.state, null) === "pending") {
          pending += 1;
        }
      }
    }
  }

  return pending;
}

/**
 * Build the badge reader over one optional counter.
 *
 * @param seam the unread counter's answer for one conversation, when wired
 * @returns the reader every view row shares
 */
export function createBadgeReader(seam: BadgeSeam | undefined): BadgeReader {
  return (agentId, conversationId, snapshot) => {
    const injected =
      seam === undefined ? null : attempt(() => seam(agentId, conversationId) ?? null, null);

    // Deliberately zero, not "unknown": see the module note. The badge is a
    // display default, where "no unread" is the safe reading, and a hidden badge
    // would also hide the pending approvals counted from the snapshot.
    const unread = readCount(injected?.unread) ?? 0;
    const approvals =
      readCount(injected?.approvals) ?? countPendingApprovals(agentId, conversationId, snapshot);
    const badge = readCount(injected?.badge) ?? unread + approvals;

    return {
      unread,
      approvals,
      badge,
      badgeCapped:
        typeof injected?.badgeCapped === "boolean" ? injected.badgeCapped : badge > UNREAD_CAP,
    };
  };
}

/** Every agent's badge totals, in the order the agents first appeared. */
export function agentBadgesOf(
  snapshot: SessionSnapshot,
  badgeOf: BadgeReader,
): readonly AgentBadge[] {
  const badges: AgentBadge[] = [];

  for (const agent of snapshot.agents.values()) {
    let unread = 0;
    let approvals = 0;

    for (const conversationId of agent.conversations) {
      const figures = badgeOf(agent.agentId, conversationId, snapshot);

      unread += figures.unread;
      approvals += figures.approvals;
    }

    badges.push(
      Object.freeze({
        agentId: agent.agentId,
        unread,
        approvals,
        unreadCapped: unread > UNREAD_CAP,
      }),
    );
  }

  return Object.freeze(badges);
}
