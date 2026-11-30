/**
 * The conversation half of the bridge contract: the channel names and the
 * payloads that cross them.
 *
 * The payloads are parsed in the main process rather than in the renderer,
 * because the parsers live in a Node package the renderer may only type-import.
 */

import type { Block } from "@haruyuki/protocol";

/**
 * The conversation routes: history, the conversation listing, sending, topic
 * boundaries, compaction, approvals, drafts, and the pane-binding claim.
 *
 * One declaration per channel, so a name the allowlist carries and a name a
 * registrar registers can only be the same string.
 */
export const CONVERSATION_CHANNEL_NAMES = Object.freeze({
  conversationHistory: "bridge:control.conversation.history",
  conversationList: "bridge:control.conversation.list",
  conversationSend: "bridge:control.conversation.send",
  topicBoundaries: "bridge:control.topic.boundaries",
  compaction: "bridge:control.compaction.invoke",
  approvalAnswer: "bridge:control.approval.answer",
  draftRead: "bridge:control.draft.read",
  draftWrite: "bridge:control.draft.write",
  /**
   * Claiming, releasing and checking one pane's conversation binding.
   *
   * `event.sender` names a window, not a pane: every tab and every split leaf in
   * one renderer arrives over the same `WebContents`, so a request that must act
   * on "the conversation this pane shows" has nothing to name it by. This channel
   * is that name. A pane claims the pair it is showing, the main process verifies
   * the pair against what the engine reports and returns an opaque token, and a
   * later request presents the token instead of the pair.
   *
   * Why the pair is not simply echoed back
   *   A token the renderer must present is a value the renderer cannot forge for
   *   another pane: it names one claim record, and that record was written when
   *   this window's generation was current. An echoed pair would be an assertion,
   *   and the main process would have no way to tell one pane's assertion from
   *   another's.
   *
   * Why it is a channel rather than a field on a command call
   *   The command envelope is shared with every other caller and with the panel
   *   shell; a binding field there would be a public protocol change for a
   *   desktop-only need. This channel carries the binding, and the command call
   *   keeps its shape.
   */
  conversationBind: "bridge:control.conversation.bind",
} as const);

/**
 * The conversation-history channel, read from the table above.
 *
 * The registrar and the host must use the same string, and a second literal is
 * a second chance to drift. The name is derived rather than restated for the
 * reason `LAYOUT_STATE` is.
 */
export const CONVERSATION_HISTORY_CHANNEL = CONVERSATION_CHANNEL_NAMES.conversationHistory;

/**
 * What the renderer asks for: one page of one conversation's history.
 *
 * The pair is required because the engine owns both ids and neither has a
 * defensible default here. `before` is the cursor the previous page returned and
 * is absent for the newest page; `limit` is absent when the caller accepts the
 * main process's page size.
 */
export interface ConversationHistoryRequest {
  /** The engine's id for the agent whose conversation is read. */
  readonly agentId: string;
  /** The engine's conversation id. */
  readonly conversationId: string;
  /** The oldest message id the renderer already holds; absent asks for the newest page. */
  readonly before?: string;
  /** How many messages one page carries; absent uses the main process's page size. */
  readonly limit?: number;
}

/**
 * What the main process answers: the page, or the reason there is none.
 *
 * Parsed blocks rather than wire messages, because `@haruyuki/core` is a Node
 * package and the renderer may import it for types only -- a value import
 * breaks the whole bundle before React renders. The parse therefore happens on
 * the main side and this shape is what crosses the bridge.
 *
 * `error` is a sentence, not a code: the engine's own text is the only thing
 * that can say why a conversation was refused, and the renderer has no engine
 * vocabulary to translate a code with. A non-null `error` always comes with an
 * empty page, so a consumer never has to decide which half to trust.
 */
export interface ConversationHistoryReply {
  /** The page's blocks, oldest first. */
  readonly blocks: readonly Block[];
  /** Whether the engine says an older page exists. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, to pass as the next `before`; `null` at the end. */
  readonly cursor: string | null;
  /** Why no page could be read, or `null` when one was. */
  readonly error: string | null;
}

/**
 * What the renderer asks for: the topic boundaries of one conversation.
 *
 * The pair is required for the same reason the history request requires it: the
 * engine owns both ids, and on the implicit `default` conversation it refuses a
 * request that does not name the owning agent -- the backend resolves a listed
 * conversation's owner itself, but the default one is keyed per agent and is
 * never listed, so a request without the agent's id answers "not found".
 */
export interface TopicBoundariesRequest {
  /** The engine's id for the agent that owns the conversation. */
  readonly agentId: string;
  /** The engine's conversation id. */
  readonly conversationId: string;
}

/**
 * What the main process answers: the boundaries, or the reason there are none.
 *
 * Only the two fields a divider is drawn from cross the bridge. The engine's
 * answer carries far more per block -- token counts, index ranges, absorbed
 * titles -- and none of it is drawn, so none of it travels: a wider payload is a
 * wider thing for the renderer to narrow, and the divisions are the main
 * process's parse to make.
 *
 * `error` is a sentence rather than a code, for the reason the history reply's is:
 * the engine's own text is the only thing that can say why a listing was refused,
 * and the renderer has no engine vocabulary to translate a code with. A non-null
 * `error` always comes with no boundaries.
 */
export interface TopicBoundariesReply {
  /** Where each named topic ends, oldest first. */
  readonly boundaries: readonly { boundaryMessageId: string; title: string | null }[];
  /** Why no boundaries could be read, or `null` when they were. */
  readonly error: string | null;
}
