/**
 * The conversation feed's half of the panel channel.
 *
 * The channel already carries several message families (frames, command replies,
 * status, the display preference), and this module adds three more rather than a
 * second channel: a webview has exactly one inbound edge and one outbound handle,
 * and a parallel wire would be a second handshake to keep in step. The three new
 * kinds are the identity the panel should show, one page of history, and the
 * reminders of the conversation it is showing.
 *
 * Why the reminder reading is answered here
 *   It is one more question about the same binding: the feed is the link's own, the
 *   switch is the shell's stored display preference, and both are already in reach
 *   of this module. A separate family would need the same feed and the same switch
 *   passed to it a second time.
 *
 * Why the identity is published from two places
 *   A resolution can settle while the document is listening (the first run: the
 *   panel announces itself, then the child starts) or before it exists (a panel
 *   rebuilt over a running core). The feed's subscription covers the first, and
 *   `publish()` on the document's announcement covers the second. Both read the
 *   same feed cell, so the two paths cannot disagree about what the identity is.
 *
 * Why an invalid request is answered rather than thrown away
 *   The panel is a browser context, so a request may be anything at all. A
 *   message that names this family and carries an unusable field is refused; when
 *   it still carries a usable request id, the refusal is sent back as the error
 *   arm of a history reply, because a page waiting on that id would otherwise
 *   keep its control disabled forever. A request with no usable id has nobody to
 *   answer, so its refusal is a log line.
 */

import type { ConversationFeed, ConversationHistoryReply } from "./conversation-feed.js";
import {
  conversationRemindersAnswer,
  conversationRemindersDisabled,
  readConversationRemindersRequest,
  systemRemindersShown,
  type ConversationRemindersPublished,
} from "./conversation-reminders.js";
import {
  conversationHistoryRequestOf,
  conversationIdentityMessage,
  type ConversationHistoryPublished,
  type ConversationIdentityPublished,
  type PanelMessageLog,
} from "./panel-messages.js";

/** One message this family posts into the panel. */
export type ConversationChannelMessage =
  ConversationIdentityPublished | ConversationHistoryPublished | ConversationRemindersPublished;

/** What the composition root needs from one document's channel. */
export interface ConversationChannel {
  /** Post the identity, when a resolution has settled; otherwise posts nothing. */
  publish(): void;

  /**
   * Take one message from the panel.
   *
   * A history request is answered asynchronously; every other message family is
   * ignored, because this module owns one kind and guessing at another is how two
   * readers start disagreeing.
   *
   * @param raw one message from the panel, unvalidated
   */
  receive(raw: unknown): void;

  /** Stop answering and stop publishing. Idempotent. */
  dispose(): void;
}

/**
 * Build the channel for one panel document.
 *
 * @param options the feed, the panel's post function and the diagnostic sink
 * @returns the channel the composition root hands the document's messages to
 */
export function createConversationChannel(options: {
  readonly feed: Pick<ConversationFeed, "settled" | "identity" | "history" | "subscribe">;
  readonly post: (message: ConversationChannelMessage) => void;
  readonly log?: PanelMessageLog;
}): ConversationChannel {
  const log = options.log ?? ((): void => undefined);

  let disposed = false;

  /**
   * @param message one message of this family
   */
  function deliver(message: ConversationChannelMessage): void {
    if (disposed) return;

    options.post(message);
  }

  function publish(): void {
    // Before a resolution settles there is no answer to publish. An empty
    // identity would tell the page "this engine has no conversation" while the
    // question is still open, and the page would leave its loading state for one
    // it cannot come back from on its own.
    if (!options.feed.settled) return;

    // Which identity went out, so "the page never learned the conversation" can
    // be told apart from "the page was told and did not draw it".
    options.log?.("CONVERSATION_PUBLISHED", {
      agentId: options.feed.identity?.agentId ?? null,
    });

    deliver(conversationIdentityMessage(options.feed.identity));
  }

  /**
   * Read one page and answer the id that asked for it.
   *
   * @param requestId the panel's correlation id
   * @param before the page's upper bound, or `null` for the newest page
   * @param conversationId the conversation to read, or `null` for this panel's own
   */
  async function answer(
    requestId: string,
    before: string | null,
    conversationId: string | null,
  ): Promise<void> {
    let reply: ConversationHistoryReply;

    try {
      reply = await options.feed.history(before, conversationId);
    } catch (error) {
      // The feed promises a failure arm rather than a rejection; if that ever
      // regresses, the page still gets an answer instead of a control that never
      // re-enables.
      reply = {
        blocks: [],
        hasMore: false,
        cursor: null,
        error: error instanceof Error ? error.message : "the history request failed",
      };
    }

    deliver({ kind: "conversation.history", requestId, ...reply });
  }

  /**
   * Read the newest page's reminders and answer the id that asked for them.
   *
   * The stored switch is read first: when it is off nothing is fetched, and the
   * answer says so -- which is what lets the document tell "the reader has this
   * off" from "this turn carried no reminder". The pair is the binding at the
   * moment of the request; the feed itself refuses a read whose binding moved
   * before the answer landed, and the document drops any answer that names
   * another pair.
   *
   * @param requestId the document's correlation id
   */
  async function answerReminders(requestId: string): Promise<void> {
    const pair = options.feed.identity;

    if (!systemRemindersShown()) {
      deliver(conversationRemindersDisabled(requestId, pair));

      return;
    }

    let reply: ConversationHistoryReply;

    try {
      reply = await options.feed.history(null, null, { includeReminders: true });
    } catch (error) {
      // The feed promises a failure arm rather than a rejection; if that ever
      // regresses, the document still gets an answer instead of a request that
      // never settles.
      reply = {
        blocks: [],
        hasMore: false,
        cursor: null,
        error: error instanceof Error ? error.message : "the reminders could not be read",
      };
    }

    deliver(conversationRemindersAnswer(requestId, pair, reply));
  }

  function receive(raw: unknown): void {
    if (disposed) return;

    const reading = conversationHistoryRequestOf(raw);

    if (reading === null) {
      // Not a history request. The reminder question is the other family this
      // channel answers; every other message is somebody else's and is ignored,
      // because guessing at another module's kind is how two readers disagree.
      receiveReminders(raw);

      return;
    }

    if (reading.kind === "refused") {
      log("PANEL_CONVERSATION_HISTORY_REFUSED", { reason: reading.reason });

      if (reading.requestId !== null) {
        deliver({
          kind: "conversation.history",
          requestId: reading.requestId,
          blocks: [],
          hasMore: false,
          cursor: null,
          error: reading.reason,
        });
      }

      return;
    }

    void answer(reading.requestId, reading.before, reading.conversationId);
  }

  function receiveReminders(raw: unknown): void {
    const request = readConversationRemindersRequest(raw);

    if (request === null) return;

    void answerReminders(request.requestId);
  }

  // A settlement that lands while this document is listening is posted at once;
  // one that already landed is re-published when the document announces itself.
  const off = options.feed.subscribe(publish);

  return {
    publish,
    receive,

    dispose(): void {
      if (disposed) return;

      disposed = true;
      off();
    },
  };
}
