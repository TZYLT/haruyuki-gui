/**
 * One pane, one command transport.
 *
 * Why a merge exists at all
 *   The page reads a single `commands` slot: it knows which path the reader
 *   typed, and asks that slot whether this pane can run it. The session verbs
 *   and the agent verbs are two transports, built from two different modules,
 *   but the page must not learn that -- a second slot would mean two availability
 *   checks and two receipt stores for one binding, and a path that one slot
 *   advertised while the other refused would draw a command that fails on Enter.
 *   This module is the one place the two are combined.
 *
 * Why the session transport owns the key and the words
 *   The slot's `scopeKey` and runtime words describe the binding, not the verb
 *   family: a receipt filed under one pane is one receipt whichever path
 *   produced it. The session transport is the one that already composes that key
 *   from the host's confirmed binding, so the merge keeps it rather than
 *   inventing a second spelling.
 *
 * Why a path is dispatched to the transport that advertises it
 *   An unknown path is not the other transport's to refuse: each module answers
 *   only for the paths it advertised, and forwarding a path to a transport that
 *   does not support it would turn one module's "not offered here" into another
 *   module's unreachable default branch. The union of the two availability sets
 *   is therefore resolved path by path.
 */

import type { ConversationCommandTransport } from "@haruyuki/ui";

/**
 * Combine the session verbs and the agent verbs into one transport slot.
 *
 * @param session the session-command transport, when this pane has one
 * @param agent the agent-command transport, when this pane has one
 * @returns the transport the page reads, or `undefined` when neither exists
 */
export function mergeConversationCommandTransports(
  session: ConversationCommandTransport | undefined,
  agent: ConversationCommandTransport | undefined,
): ConversationCommandTransport | undefined {
  if (session === undefined) return agent;
  if (agent === undefined) return session;

  return {
    scopeKey: session.scopeKey,
    ...(session.runtimeWords === undefined ? {} : { runtimeWords: session.runtimeWords }),
    supports: (path) => session.supports(path) || agent.supports(path),
    run: (path, args) => (session.supports(path) ? session.run(path, args) : agent.run(path, args)),
  };
}
