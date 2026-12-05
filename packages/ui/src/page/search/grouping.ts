/**
 * Grouping search hits by the triple that addresses them.
 *
 * ## Why group instead of listing flat
 *
 * A hit is addressed by agent, conversation and message, and each id alone is
 * ambiguous across the other two. A flat list of snippets would make a reader
 * guess which conversation a line came from, and two identical words in two
 * agents would be indistinguishable. The groups put the attribution above the
 * messages rather than repeating it on every row.
 *
 * ## What the grouping preserves
 *
 * The engine owns ranking, so this function never sorts. Groups keep the order
 * in which their first hit appeared, and hits inside one conversation keep the
 * engine's order untouched. Interleaved results therefore become grouped
 * results, which is the one reordering a grouped view cannot avoid; calling
 * this a ranking would be a second definition of "best" that drifts from the
 * engine's.
 *
 * The function is pure and exported so the grouping rule is testable without
 * rendering a tree.
 */

import type { SearchPageHit } from "./types.js";

/** One conversation's hits inside an agent group. */
export interface SearchConversationGroup {
  /** The conversation every hit below belongs to. */
  readonly conversationId: string;
  /** The conversation's hits, in the engine's order. */
  readonly hits: readonly SearchPageHit[];
}

/** One agent's conversations. */
export interface SearchAgentGroup {
  /** The agent every conversation below belongs to. */
  readonly agentId: string;
  /** The agent's conversations, in first-seen order. */
  readonly conversations: readonly SearchConversationGroup[];
}

/**
 * Group hits by agent, then by conversation, preserving first-seen order.
 *
 * @param hits the decoded, visibility-checked hits
 * @returns the groups to draw, in first-seen order
 */
export function groupSearchHits(hits: readonly SearchPageHit[]): readonly SearchAgentGroup[] {
  const agents = new Map<string, Map<string, SearchPageHit[]>>();

  for (const hit of hits) {
    let conversations = agents.get(hit.agentId);

    if (conversations === undefined) {
      conversations = new Map<string, SearchPageHit[]>();
      agents.set(hit.agentId, conversations);
    }

    const conversationHits = conversations.get(hit.conversationId);

    if (conversationHits === undefined) {
      conversations.set(hit.conversationId, [hit]);
    } else {
      conversationHits.push(hit);
    }
  }

  return Array.from(agents, ([agentId, conversations]) => ({
    agentId,
    conversations: Array.from(conversations, ([conversationId, conversationHits]) => ({
      conversationId,
      hits: conversationHits,
    })),
  }));
}
