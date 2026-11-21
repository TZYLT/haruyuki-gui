/**
 * Which agent and conversation the shell shows, and where that answer is kept.
 *
 * The conversation page can read history only if it names a pair the engine knows, and
 * nothing on the boot path may invent one: an agent id belongs to the engine, and a
 * conversation the engine does not have answers with an error rather than an empty page.
 * `agent.list` and `conversation.list` are the engine's own answers to the question, so
 * this module is the one place that asks them and the one place that reads the replies.
 *
 * Which conversation
 *   The engine's agent-direct conversation is named `default`: a history read scopes it
 *   with the agent's id (`conversation_id: "default"` plus `query.agent_id`), and the
 *   generated fixture home stores its transcript under exactly that id. That id is a
 *   convention of the engine, not a row: the conversation listing returns an agent's
 *   *named* conversations and leaves the default one out, so a pair chosen from the
 *   list's rows could only ever be some conversation other than the default. The list is
 *   still asked -- an agent whose conversations cannot be listed is not one the shell can
 *   read history for -- but the answer is the id above, and a failed list is recorded as
 *   "no conversation".
 *
 * Why the first agent, and not a remembered one
 *   The runtime state remembers the app version, an external engine and an engine home;
 *   it remembers no agent. The first agent the engine lists is the only honest choice
 *   left -- adding a remembered agent, or a "preferred" one, would be a preference the
 *   user never stated and a second place that decides what the shell shows. When a user
 *   action does choose an agent, that choice is a different feature and a different
 *   store; it must not appear here as a fallback.
 *
 * Why a failure is recorded, not retried
 *   There is one attempt per ready engine. A retry loop would turn a broken engine into
 *   a busy status channel, and a retry after the engine answered "no agents" would be
 *   asking a question whose answer is already final. So "no pair" is a value: the status
 *   says so, the page says history is unavailable, and a new attempt happens only when a
 *   new engine becomes ready.
 *
 * Why the pair is remembered here as well as published
 *   A window created later has to paint the pair on its first frame, before it can ask
 *   the status channel, and the boot URL is built by a caller that knows nothing about
 *   the engine. This module's memory is that one value; the status channel and the boot
 *   URL read the same cell instead of resolving the engine twice.
 */

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { RuntimeConversation } from "../../shared/runtime.js";

/** The engine's id for an agent's primary conversation (agent-direct mode). */
const DEFAULT_CONVERSATION_ID = "default";

/**
 * One command, as the runtime issues it.
 *
 * Structural rather than the command service's own type: the runtime needs one call
 * shape, and the composition root is the only place that knows which client answers it.
 */
export type ConversationCommandInvoker = (call: CommandCall) => Promise<CommandReply>;

/**
 * The agent the shell should show, read from an `agent.list` reply.
 *
 * The first row is the choice. Skipping a row because it looks malformed and using the
 * next one would be a second selection rule; a reply whose first row cannot be read is
 * reported as unread, which is what it is.
 *
 * @param reply the command's answer, untrusted
 * @returns the agent id, or `null` when the reply names no usable agent
 */
export function firstListedAgent(reply: CommandReply): string | null {
  const data = answeredData(reply);
  const agents = data?.["agents"];

  if (!Array.isArray(agents) || agents.length === 0) return null;

  const first: unknown = agents[0];

  if (!isRecord(first)) return null;

  const id = first["id"];

  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * Map the two replies to the pair the shell shows.
 *
 * @param agentsReply the `agent.list` answer
 * @param conversationsReply the `conversation.list` answer for that agent
 * @returns the pair, or `null` when either answer rules one out
 */
export function mapConversationIdentity(
  agentsReply: CommandReply,
  conversationsReply: CommandReply,
): RuntimeConversation | null {
  const agentId = firstListedAgent(agentsReply);

  if (agentId === null) return null;

  // The reply's rows are not the pair (see the module note), so the second answer is read
  // for whether it answered at all: an engine that cannot list this agent's conversations
  // is not one whose history the page should be told to read.
  if (listedConversations(conversationsReply) === null) return null;

  return { agentId, conversationId: DEFAULT_CONVERSATION_ID };
}

/**
 * Ask the engine which agent and conversation to show.
 *
 * @param invoke the one command client the shell has
 * @returns the pair, or `null` when the engine names no agent or the question failed
 */
export async function resolveShellConversation(
  invoke: ConversationCommandInvoker,
): Promise<RuntimeConversation | null> {
  const agentsReply = await ask(invoke, "agent.list", {});

  if (agentsReply === null) return null;

  const agentId = firstListedAgent(agentsReply);

  if (agentId === null) return null;

  const conversationsReply = await ask(invoke, "conversation.list", {
    query: { agent_id: agentId },
  });

  if (conversationsReply === null) return null;

  return mapConversationIdentity(agentsReply, conversationsReply);
}

/** The pair a later window can hand its renderer, before it can ask anything. */
let remembered: RuntimeConversation | null = null;

/**
 * Remember the pair the runtime settled on.
 *
 * `null` is a real answer ("the engine named none") and replaces an earlier pair: the
 * next window must not paint a conversation the current engine does not have.
 *
 * @param pair the settled pair, or `null` when there is none
 */
export function rememberShellConversation(pair: RuntimeConversation | null): void {
  remembered = pair;
}

/** @returns the pair the runtime last settled on, or `null` when it settled on none */
export function currentShellConversation(): RuntimeConversation | null {
  return remembered;
}

/** One command, with a thrown call counted as an unanswered one. */
async function ask(
  invoke: ConversationCommandInvoker,
  capability: string,
  body: Record<string, unknown>,
): Promise<CommandReply | null> {
  try {
    return await invoke({ capability, body });
  } catch {
    // The dispatcher reports failures as values, so a throw here means a caller or a
    // wiring bug. It is still one more way the question went unanswered, and a status
    // channel is not the place to raise it: `null` records "no conversation".
    return null;
  }
}

/** The rows a `conversation.list` reply carries, or `null` when it did not answer one. */
function listedConversations(reply: CommandReply): readonly unknown[] | null {
  const data = answeredData(reply);
  const conversations = data?.["conversations"];

  return Array.isArray(conversations) ? conversations : null;
}

/** A reply's payload, or `null` when the reply did not answer. */
function answeredData(reply: CommandReply): Record<string, unknown> | null {
  if (!reply.ok || reply.completion !== "answered") return null;

  return isRecord(reply.data) ? reply.data : null;
}

/** Narrow an unknown to a plain record, without trusting its prototype. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
