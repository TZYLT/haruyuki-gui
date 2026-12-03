/**
 * A page's conversation target is only valid in the engine home it was opened
 * against.
 *
 * A panel keeps the params it was opened with. After a home adoption those ids
 * name another engine's agents, where the same strings can mean a different
 * conversation. The trial window is the same hazard in advance: the child is
 * already serving the candidate home while `activeHome` is still the previous
 * one. Every verb is therefore fenced on the home the child actually serves,
 * not on the last adopted one.
 */

import type { MessageAttachments } from "@haruyuki/core";
import type { SendOutcome } from "@haruyuki/ui";

import type { ConversationFeed, ConversationHistoryReply } from "./conversation-feed.js";

/** What a send reports besides its outcome, when it carried files. */
export type HomeScopedSendOutcome = SendOutcome & { readonly attachmentStored?: boolean };

/** The four verbs a page's chat surface calls. */
export interface HomeScopedChat {
  send(text: string, attachments?: MessageAttachments): Promise<HomeScopedSendOutcome>;
  stop(): void;
  readDraft(): Promise<string | null>;
  writeDraft(text: string): Promise<void>;
}

/**
 * Build the send verb for one opened page.
 *
 * @param home the shell's current engine home
 * @param openedHome the home this page was opened in
 * @param send the page's normal send path
 * @returns a send that refuses once the home has moved
 */
export function createHomeScopedSend(
  home: () => string,
  openedHome: string,
  send: (text: string, attachments?: MessageAttachments) => Promise<HomeScopedSendOutcome>,
): (text: string, attachments?: MessageAttachments) => Promise<HomeScopedSendOutcome> {
  return async (text, attachments) =>
    home() === openedHome
      ? send(text, attachments)
      : {
          kind: "failed",
          reason: "The engine home changed; reopen this conversation.",
        };
}

/**
 * Fence a page's history read to the home the page was opened in.
 *
 * A panel keeps its feed and its target after adoption. The engine's ids are
 * stable strings, so the same agent/conversation pair in the new home is not the
 * old conversation; reading it would silently show one home's history under
 * another home's tab.
 *
 * @param home the home the running child actually serves
 * @param openedHome the home this page was opened in
 * @param feed the page's feed
 * @returns the same feed with a home-fenced `history`
 */
export function createHomeScopedFeed(
  home: () => string,
  openedHome: string,
  feed: ConversationFeed,
): ConversationFeed {
  const stale = (): boolean => home() !== openedHome;
  const staleReply = (): ConversationHistoryReply => ({
    blocks: [],
    hasMore: false,
    cursor: null,
    error: "The engine home changed; reopen this conversation.",
  });

  return {
    get identity() {
      return feed.identity;
    },
    get settled() {
      return feed.settled;
    },
    resolve: () => feed.resolve(),
    adopt: (pair) => feed.adopt(pair),
    history: async (before, conversationId) =>
      stale() ? staleReply() : feed.history(before, conversationId),
    subscribe: (listener) => feed.subscribe(listener),
  };
}

/**
 * Fence all four chat verbs for one opened page.
 *
 * @param home the home the running child actually serves
 * @param openedHome the home this page was opened in
 * @param verbs the page's normal chat path
 * @returns verbs that do nothing once the home has moved
 */
export function createHomeScopedChat(
  home: () => string,
  openedHome: string,
  verbs: HomeScopedChat,
): HomeScopedChat {
  const stale = (): boolean => home() !== openedHome;

  return {
    send: createHomeScopedSend(home, openedHome, (text, attachments) =>
      verbs.send(text, attachments),
    ),
    stop: () => {
      if (!stale()) verbs.stop();
    },
    readDraft: async () => (stale() ? null : verbs.readDraft()),
    writeDraft: async (text) => {
      if (!stale()) await verbs.writeDraft(text);
    },
  };
}
