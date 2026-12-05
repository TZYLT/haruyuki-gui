/**
 * The production half of "can this host open that search result?".
 *
 * ## What this module is for
 *
 * `./search-hit-open.ts` decides what an open does; this module answers its two
 * questions against the engine the window actually serves. Both are reads owned by
 * the workspace conversation layer: one conversation record by id, one agent record
 * by id, and one conversation's message pages. Reusing those readers is what keeps
 * this path from growing a second idea of what an engine answer means.
 *
 * ## Why the pair is checked in two reads, in this order
 *
 * The agent is checked first because a conversation id is only meaningful inside
 * one agent: `default` is every agent's primary conversation, and an agent the home
 * does not list can never own one. The conversation record then carries its own
 * `agent_id`, which is what refuses a real conversation whose owner is another
 * agent -- the case a hit from a widened search produces.
 *
 * ## Why the primary conversation is not read back
 *
 * The engine cannot read an agent's primary conversation record by id: it is the
 * agent-direct conversation, addressed by the convention `default` and omitted from
 * the listing. A verified agent's `default` is therefore treated as belonging to
 * that agent, and the message page read that follows is what proves the conversation
 * really holds the message.
 *
 * ## Why the reader keeps one feed per pair
 *
 * A read names the pair explicitly, and the shared feed is the one parser of a
 * message page. One feed per conversation keeps that reuse while making two results
 * of different conversations independent, and the generation the feed is built with
 * is the same one that drops a page read after the home moved.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  BUILT_IN_CONVERSATION_ID,
  readAgentRecord,
  readConversationRecord,
  type ConversationActionRuntime,
} from "./workspace-conversation-action-io.js";
import { createConversationFeed, type ConversationFeed } from "./conversation-feed.js";
import type {
  SearchHitLog,
  SearchHitPage,
  SearchHitTarget,
  SearchHitVerification,
} from "./search-hit-open.js";

/** What one verifier needs from the composition root. */
export interface SearchHitVerifierOptions {
  /** The home-fenced command runtime the workspace conversation reads use. */
  readonly runtime: ConversationActionRuntime;
  /** The home the running child serves, read at call time. */
  readonly home: () => string;
  /** Diagnostic sink. */
  readonly log?: SearchHitLog;
}

/**
 * Build the pair check the opener asks before it opens anything.
 *
 * @param options the home-fenced runtime and the current home
 * @returns the verification port
 */
export function createSearchHitVerifier(
  options: SearchHitVerifierOptions,
): (target: SearchHitTarget) => Promise<SearchHitVerification> {
  const log = options.log ?? ((): void => undefined);

  const unreadable = (message: string): SearchHitVerification => ({
    ok: false,
    reason: "unreadable",
    message,
  });

  return async (target) => {
    const home = options.home();
    const agent = await readAgentRecord(options.runtime, home, target.agentId);

    if (agent.kind === "absent") {
      return {
        ok: false,
        reason: "unknown-agent",
        message: "The engine in this home does not list that agent.",
      };
    }

    if (agent.kind !== "found") {
      log("SEARCH_HIT_AGENT_UNREADABLE", { agentId: target.agentId });

      return unreadable("The agent could not be read in this home.");
    }

    // The engine's own primary conversation: the agent check above is the whole of
    // what this home can say about it, and the message read that follows proves the
    // conversation holds the message.
    if (target.conversationId === BUILT_IN_CONVERSATION_ID) return { ok: true };

    const record = await readConversationRecord(options.runtime, home, target.conversationId);

    if (record.kind === "absent") {
      return {
        ok: false,
        reason: "unknown-conversation",
        message: "The engine in this home holds no readable record of that conversation.",
      };
    }

    if (record.kind !== "found") {
      log("SEARCH_HIT_CONVERSATION_UNREADABLE", { conversationId: target.conversationId });

      return unreadable("The conversation could not be read in this home.");
    }

    // A record with no owner cannot be shown to belong to the agent the hit named:
    // opening it would trust the result row's own claim, which is the one thing this
    // check exists to avoid.
    if (record.record.agentId === null) {
      return unreadable("The conversation's record does not name the agent that owns it.");
    }

    if (record.record.agentId !== target.agentId) {
      log("SEARCH_HIT_AGENT_MISMATCH", { conversationId: target.conversationId });

      return {
        ok: false,
        reason: "wrong-agent",
        message: `That conversation belongs to agent ${record.record.agentId}.`,
      };
    }

    if (record.record.hidden === true) {
      return {
        ok: false,
        reason: "unknown-conversation",
        message: "That conversation is hidden, so this host does not open it.",
      };
    }

    return { ok: true };
  };
}

/** What one message reader needs from the composition root. */
export interface SearchHitReaderOptions {
  /** One command to the child serving the current home. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /**
   * The activation a read belongs to.
   *
   * A page that arrives after it moved was produced by a process this window no
   * longer shows, so the feed refuses it instead of handing back another home's
   * messages under the same ids.
   */
  readonly generation?: () => number;
  /** Diagnostic sink. */
  readonly log?: SearchHitLog;
}

/**
 * Build the message reader the opener walks before it opens a panel.
 *
 * @param options the command route and the activation it reads under
 * @returns the page reader
 */
export function createSearchHitReader(
  options: SearchHitReaderOptions,
): (target: SearchHitTarget, before: string | null) => Promise<SearchHitPage> {
  const feeds = new Map<string, ConversationFeed>();

  /**
   * The feed for one pair, built on first use.
   *
   * @param target the pair to read
   * @returns the feed whose `history` reads exactly that pair
   */
  function feedFor(target: SearchHitTarget): ConversationFeed {
    const key = JSON.stringify([target.agentId, target.conversationId]);
    const existing = feeds.get(key);

    if (existing !== undefined) return existing;

    const feed = createConversationFeed({
      invoke: options.invoke,
      target,
      ...(options.generation === undefined ? {} : { generation: options.generation }),
      ...(options.log === undefined ? {} : { log: options.log }),
    });

    feeds.set(key, feed);

    return feed;
  }

  return (target, before) => feedFor(target).history(before, target.conversationId);
}
