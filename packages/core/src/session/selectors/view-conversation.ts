/**
 * The facts one conversation row reports about itself: its title, its state in
 * the conversation table, whether it is writing, and the row it contributes to
 * the navigation list.
 *
 * Each fact has an owner elsewhere: the title is the engine's row, the state is
 * the conversation table's answer (an entity stays after its row left the
 * latest list, so presence is not a substitute), and "writing" is either a loop
 * state the assembly projects or, by fallback, an open turn the turn table
 * folded. This module asks those owners and shapes the answer for a row; it
 * never decides order, never counts approvals and never assembles a view.
 *
 * Both collaborator seams are optional. With none injected the facts still
 * answer: state from the snapshot's conversation map, writing from open turns.
 */

import type {
  AgentEntity,
  ConversationEntity,
  ConversationRowView,
  SessionSnapshot,
} from "@haruyuki/protocol";

import type { NavRowSource } from "../nav.js";
import type { BadgeReader } from "./view-badges.js";
import { attempt, readRowState, readText } from "./view-reads.js";

/** The two facts whose owner lives outside the snapshot, when supplied. */
export type ConversationFactDeps = {
  /** Whether one conversation is currently writing. Falls back to its open turns. */
  readonly streamingOf?: ((conversationId: string) => boolean) | undefined;
  /**
   * One conversation's table state (`ok` / `gone` / `unreadable`).
   *
   * A seam rather than a snapshot field because the state is the conversation
   * table's, not the entity's: only the table knows whether a conversation left
   * the list or could not be read.
   */
  readonly conversationStateOf?:
    ((conversationId: string) => ConversationRowView["state"] | null | undefined) | undefined;
};

/** The facts one conversation row is drawn from. */
export interface ConversationFacts {
  /** The conversation title, read off the row the engine sent, or `null`. */
  titleOf(conversation: ConversationEntity | null): string | null;
  /** One conversation's state, from the table that owns it, or the entity's. */
  stateOf(conversationId: string, snapshot: SessionSnapshot): ConversationRowView["state"];
  /**
   * Whether one conversation is writing.
   *
   * Injected when the assembly projects it from the loop state; otherwise a
   * conversation is writing exactly while it still has an open turn, which is
   * the same fact the turn table folds.
   */
  streamingOf(conversationId: string, snapshot: SessionSnapshot): boolean;
  /** The navigation rows for one agent, in the order the agent holds them. */
  navRowsOf(
    agent: AgentEntity,
    snapshot: SessionSnapshot,
    badgeOf: BadgeReader,
  ): readonly NavRowSource[];
}

/**
 * Build the conversation facts over one assembly.
 *
 * @param deps the collaborator seams whose owners live outside the snapshot
 * @returns the facts every conversation-shaped selector reads
 */
export function createConversationFacts(deps: ConversationFactDeps): ConversationFacts {
  const titleOf = (conversation: ConversationEntity | null): string | null => {
    if (conversation === null) {
      return null;
    }

    return readText(attempt(() => conversation.row["title"], null));
  };

  const streamingOf = (conversationId: string, snapshot: SessionSnapshot): boolean => {
    if (deps.streamingOf !== undefined) {
      return attempt(() => deps.streamingOf?.(conversationId) === true, false);
    }

    const conversation = snapshot.conversations.get(conversationId) ?? null;

    if (conversation === null) {
      return false;
    }

    for (const turnRef of conversation.turns) {
      const turn = snapshot.turns.get(turnRef);

      if (turn !== undefined && turn.open === true) {
        return true;
      }
    }

    return false;
  };

  const stateOf = (
    conversationId: string,
    snapshot: SessionSnapshot,
  ): ConversationRowView["state"] => {
    if (deps.conversationStateOf !== undefined) {
      const declared = attempt(
        () => readRowState(deps.conversationStateOf?.(conversationId) ?? null),
        null,
      );

      if (declared !== null) {
        return declared;
      }
    }

    // An entity stays after its row left the latest list, so presence is not a
    // substitute for the table's answer; it is only the fallback when nobody
    // injected one.
    return snapshot.conversations.has(conversationId) ? "ok" : "gone";
  };

  const navRowsOf = (
    agent: AgentEntity,
    snapshot: SessionSnapshot,
    badgeOf: BadgeReader,
  ): readonly NavRowSource[] => {
    const rows: NavRowSource[] = [];

    for (const conversationId of agent.conversations) {
      const conversation = snapshot.conversations.get(conversationId) ?? null;

      rows.push({
        conversationId,
        title: titleOf(conversation),
        state: stateOf(conversationId, snapshot),
        approvals: badgeOf(agent.agentId, conversationId, snapshot).approvals,
        streaming: streamingOf(conversationId, snapshot),
        lastActivityAt: conversation?.lastActivityAt ?? null,
      });
    }

    return rows;
  };

  return { titleOf, stateOf, streamingOf, navRowsOf };
}
