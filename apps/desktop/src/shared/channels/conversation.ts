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
  conversationCreate: "bridge:control.conversation.create",
  conversationDelete: "bridge:control.conversation.delete",
  conversationUpdate: "bridge:control.conversation.update",
  conversationFork: "bridge:control.conversation.fork",
  conversationSend: "bridge:control.conversation.send",
  conversationModel: "bridge:control.conversation.model",
  topicBoundaries: "bridge:control.topic.boundaries",
  topicSelection: "bridge:control.topic.selection",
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
  /**
   * Writing one conversation's context window.
   *
   * Its own route rather than a generic command call because the capability that
   * writes an agent's settings is one the renderer is not allowed to name: the
   * settings guard refuses it on the command channel, and it must,
   * because that capability rewrites an agent rather than a window. The narrow
   * action in the main process issues it instead, after resolving the pane claim
   * the request presents: a write whose claim does not name the same pair, or
   * does not belong to the sending window, is refused rather than performed.
   *
   * The conversation-update capability -- the other half of the same rule -- is not
   * guarded, and still comes through here rather than the command channel: the
   * store writeback
   * has to happen in the same place as the engine call, and only this route has a
   * handler that does both.
   */
  contextLimit: "bridge:control.context.limit",
} as const);

/**
 * The conversation-history channel, read from the table above.
 *
 * The registrar and the host must use the same string, and a second literal is
 * a second chance to drift. The name is derived rather than restated for the
 * reason `LAYOUT_STATE` is.
 */
export const CONVERSATION_HISTORY_CHANNEL = CONVERSATION_CHANNEL_NAMES.conversationHistory;

export interface ConversationForkRequest {
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

export interface ConversationUpdateRequest extends ConversationForkRequest {
  readonly title: string;
}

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
  /**
   * Whether the page should also carry the engine's reminders.
   *
   * Absent is off, which is what every caller that only draws the conversation
   * asks for: a reminder is the agent's context, and the page's blocks never hold
   * one. A reader that turned the display preference on asks for them here, and
   * the reply gains `reminders` beside its blocks. The flag never changes how many
   * messages are read, so a page that opts in costs the same request.
   */
  readonly includeReminders?: boolean;
}

/**
 * One reminder the page carried, as it crosses to the renderer.
 *
 * The blocks are display text and have already had their reminders cleaned out,
 * so the text cannot be recovered from them: it travels as its own reading. The
 * pair names the message the reminder arrived in, which is the same id that
 * message's blocks carry, so a surface can show the reminder beside its turn.
 */
export interface ConversationReminderReading {
  /** The message the reminder arrived in. */
  readonly messageId: string;
  /** The reminder's text, trimmed and decoded once; never the markers. */
  readonly text: string;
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
  /**
   * The page's reminders, only when the request asked for them.
   *
   * Absent is "this reply did not read them", which is the answer to every request
   * that did not set `includeReminders`. An empty array is the opt-in's other
   * answer: the page was read and carried none. A refusal carries no reading, so
   * the field stays absent beside a non-null `error`.
   */
  readonly reminders?: readonly ConversationReminderReading[];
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

/**
 * What the renderer asks for: one context-window write.
 *
 * The pair is required for the same reason the history request requires it. The
 * window belongs either to the agent or to the conversation, and which one is a
 * fact about this engine's model of a conversation, so the main process decides;
 * it needs both ids to write either.
 *
 * `token` is the claim the pane's own bind channel issued for that pair. The pair
 * alone is an assertion the main process cannot attribute to a pane, because
 * every tab of one window arrives over the same sender; the token names one
 * verified claim, so the route can refuse a write aimed at a conversation the
 * sending pane has not claimed -- or one presented by another window.
 *
 * `tokens` is already judged: the floor and the model ceiling are the page's
 * policy, applied where the reader's words were read. The two flags travel because
 * they are what the write means rather than how it is performed -- a reset is the
 * model's own window, and an override says the reader lifted the floor -- and a
 * main process that dropped them could not tell a reset from a typed number.
 */
export interface ContextLimitWriteRequest {
  /** The engine's conversation id the reader typed into. */
  readonly conversationId: string;
  /** The engine's id for the agent that owns it. */
  readonly agentId: string;
  /** The pane claim that names this pair, as the bind channel issued it. */
  readonly token: string;
  /** The window to write, in tokens. */
  readonly tokens: number;
  /** Whether the number is the model's own default rather than one typed. */
  readonly reset: boolean;
  /** Whether the reader lifted the floor themselves. */
  readonly override: boolean;
}

/**
 * What the main process answers: the window it wrote, or why it wrote none.
 *
 * The reply is the write's own outcome, not a reading: a `tokens` here means both
 * that the engine took the write and that the store was given the same number, so
 * the page can state a window without asking a second question.
 *
 * `reason` is a sentence rather than a code, for the reason every other reply on
 * this route is: the engine's own words are the only thing that can say why it
 * refused, and the renderer has no engine vocabulary to translate a code with. A
 * non-null `reason` always comes with `ok: false`.
 */
export type ContextLimitWriteReply =
  { readonly ok: true; readonly tokens: number } | { readonly ok: false; readonly reason: string };
