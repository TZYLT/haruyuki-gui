/**
 * The panel's reminder reading: the message this family posts, and the switch
 * that decides whether it is read at all.
 *
 * ## Why the host decides
 *
 * The panel is a browser context. Where the display preference lives -- this
 * extension's own state -- is not reachable from a document, and the reminder
 * text only exists in the engine's answer, which only this process can ask for.
 * So the document asks one question ("read the reminders of the conversation this
 * panel shows") and the host reads the switch first: with it off, the answer says
 * so and the history channel is never touched, which is what keeps the agent's
 * environment text out of a panel nobody asked to show it in.
 *
 * ## Why the switch is bound rather than imported
 *
 * The stored preference is created by the entry that owns `context.globalState`,
 * next to the command that writes it. This module is imported by the page link,
 * which the composition root builds before it knows whether a preference store
 * exists at all, so the value is handed in once at activation and read at the
 * moment a document asks. No binding means off: a build without the switch must
 * not read reminder text, and the default is already the off state.
 *
 * ## Why the answer names the pair
 *
 * The read belongs to one conversation. The document stamps its own pair, and the
 * page drops an answer that names another one -- so a panel that moved between the
 * request and the answer cannot draw the conversation it left. The host keeps no
 * copy of the document's pair: the feed it reads from is the one the link bound.
 */

import type { ConversationIdentity, ConversationHistoryReply } from "./conversation-feed.js";
import type { SystemReminderPreferenceHost } from "./system-reminder-preference.js";

/** Document to host: read the reminders of the conversation this panel shows. */
export const CONVERSATION_REMINDERS_REQUEST_KIND = "conversation.reminders.request";

/** Host to document: the reading, or the reason there is none. */
export const CONVERSATION_REMINDERS_ANSWER_KIND = "conversation.reminders.answer";

/**
 * One request, as this host narrows it.
 *
 * Only the correlation id crosses: the pair is the link's own binding, and a
 * document that could name a conversation could read one the panel does not show.
 */
export interface ConversationRemindersRequest {
  readonly kind: typeof CONVERSATION_REMINDERS_REQUEST_KIND;
  readonly requestId: string;
}

/**
 * One answer, as the document reads it.
 *
 * `enabled` is the switch the host read, not a request the document made: a page
 * that painted the block from its own intent would show text the store refused.
 * `agentId` and `conversationId` are the pair the reading was made for, or `null`
 * when the engine named no conversation; a document drops a reading whose pair is
 * not the one on screen.
 */
export interface ConversationRemindersPublished {
  readonly kind: typeof CONVERSATION_REMINDERS_ANSWER_KIND;
  /** The id the request carried, so the document can match the answer. */
  readonly requestId: string;
  /** Whether the reader's stored preference is on. */
  readonly enabled: boolean;
  /**
   * Present only when {@link enabled} is the build's default, not a stored value.
   *
   * Absent means the store answered, which is what every answer said before this
   * field existed; `false` says nothing was ever stored, so the switch the panel
   * draws is the default rather than a choice the reader made. Omitted rather
   * than sent as `true` for the same reason the other readings omit what they do
   * not have: an absent member is "no news", not a claim.
   */
  readonly known?: false;
  /** The agent the reading was made for, or `null` when none was known. */
  readonly agentId: string | null;
  /** The conversation the reading was made for, or `null` when none was known. */
  readonly conversationId: string | null;
  /** The latest turn's reminders, in message order. Empty when there is none. */
  readonly reminders: readonly { readonly messageId: string; readonly text: string }[];
  /** Why the reminders could not be read, or `null` when they were. */
  readonly error: string | null;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The stored switch, once the entry that owns it has been built.
 *
 * `null` is the documented off state: a link that answers before the binding, or
 * a build that has no store, reads no reminder text.
 */
let boundPreference: SystemReminderPreferenceHost | null = null;

/**
 * Hand this module the shell's preference host.
 *
 * @param host the host the command and the page link share, or `null` to unbind
 */
export function bindSystemReminderPreference(host: SystemReminderPreferenceHost | null): void {
  boundPreference = host;
}

/**
 * Whether the reader has asked to see engine reminders.
 *
 * Read at the moment a document asks, never captured: the reader can toggle the
 * switch from the command while a panel is open, and the next question must see
 * the stored value it just wrote.
 *
 * @returns the stored switch; off when nothing is bound
 */
export function systemRemindersShown(): boolean {
  return boundPreference?.read() ?? false;
}

/**
 * Whether the store behind {@link systemRemindersShown} answered with a value.
 *
 * Read immediately after that call: `read` is what tells the host the store was
 * consulted, so asking this first would report the state before the question.
 *
 * @returns whether the switch is a stored value rather than the default
 */
export function systemRemindersKnown(): boolean {
  // A host that does not distinguish a stored value from its default is read as
  // having stated its answer, which is what its `read` meant before this field
  // existed. Only an explicit `false` says the value is the default.
  return boundPreference?.known !== false;
}

/**
 * Read one request, strictly.
 *
 * @param raw one message from the document, unvalidated
 * @returns the request, or `null` when this message is not one this family takes
 */
export function readConversationRemindersRequest(
  raw: unknown,
): ConversationRemindersRequest | null {
  if (!isRecord(raw)) return null;
  if (raw["kind"] !== CONVERSATION_REMINDERS_REQUEST_KIND) return null;

  const requestId = raw["requestId"];

  if (typeof requestId !== "string" || requestId === "") return null;

  return { kind: CONVERSATION_REMINDERS_REQUEST_KIND, requestId };
}

/**
 * The trailing group of one message's reminders.
 *
 * The page arrives oldest first and its reminders keep that order, so the last
 * message that carried any is the group at the end. The block the footer draws is
 * one message's reminder set, which is why only that group is handed over.
 *
 * @param reminders every reminder the page carried, in page order
 * @returns the reminders of the newest message that carried one
 */
export function latestReminderGroup(
  reminders: readonly { readonly messageId: string; readonly text: string }[],
): readonly { readonly messageId: string; readonly text: string }[] {
  const last = reminders[reminders.length - 1];

  if (last === undefined) return [];

  let start = reminders.length - 1;

  while (start > 0 && reminders[start - 1]?.messageId === last.messageId) {
    start -= 1;
  }

  return reminders.slice(start);
}

/**
 * Build the answer one page read produces.
 *
 * @param requestId the id the request carried
 * @param pair the pair the read was made for, or `null` when none was known
 * @param reply the history read's answer
 * @returns the message the document reads
 */
export function conversationRemindersAnswer(
  requestId: string,
  pair: ConversationIdentity | null,
  reply: ConversationHistoryReply,
): ConversationRemindersPublished {
  return {
    kind: CONVERSATION_REMINDERS_ANSWER_KIND,
    requestId,
    enabled: true,
    ...(systemRemindersKnown() ? {} : { known: false as const }),
    agentId: pair?.agentId ?? null,
    conversationId: pair?.conversationId ?? null,
    reminders: reply.error === null ? latestReminderGroup(reply.reminders ?? []) : [],
    error: reply.error,
  };
}

/**
 * Build the answer a switch that is off produces.
 *
 * @param requestId the id the request carried
 * @param pair the pair the document draws, or `null` when none is known
 * @returns the message the document reads, carrying no reminder text
 */
export function conversationRemindersDisabled(
  requestId: string,
  pair: ConversationIdentity | null,
): ConversationRemindersPublished {
  return {
    kind: CONVERSATION_REMINDERS_ANSWER_KIND,
    requestId,
    enabled: false,
    ...(systemRemindersKnown() ? {} : { known: false as const }),
    agentId: pair?.agentId ?? null,
    conversationId: pair?.conversationId ?? null,
    reminders: [],
    error: null,
  };
}
