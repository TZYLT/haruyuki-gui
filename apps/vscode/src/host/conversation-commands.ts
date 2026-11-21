/**
 * The capability names the panel's conversation feed asks the engine for.
 *
 * They are spelled once, here, because this host is the side that issues the
 * calls: the panel knows a message kind, never a capability. A command name in a
 * second file would be a second place that decides what the panel reads, and
 * those two answers would drift the first time the engine renamed one.
 *
 * The names live in one small module rather than inside the code that uses them
 * because a name that equals a real capability is only allowed in a file the
 * repository's capability gate lists by path; keeping them together means that
 * list stays short and every addition is a one-line review.
 *
 * What does not belong here
 *   The two names the send path writes with -- starting a runtime and putting a
 *   message into it -- are deliberately absent, because a capability name may only
 *   appear in the module that issues the call. Those two calls are issued by
 *   `conversation-send.ts`, so their names live there; a name added here without a
 *   call site in this file would be exactly the sprawl this module exists to
 *   prevent.
 */

/** Lists the agents an engine knows; the first row is the one the panel shows. */
export const AGENT_LIST = "agent.list";

/** Lists one agent's conversations, asked to learn whether the engine can. */
export const CONVERSATION_LIST = "conversation.list";

/** Pages one conversation's messages, newest first, for the history feed. */
export const MESSAGE_LIST = "message.list";
