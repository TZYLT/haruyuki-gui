/**
 * The chats one controller keeps, and which page target each of them serves.
 *
 * Why this is its own module
 *   The composition root is at the size this repository allows a file, and this
 *   is the only part of it that builds a page's chat rather than wiring a seam.
 *   Kept apart, the sharing rules are readable on their own: the window's own
 *   conversation has exactly one chat, a page pinned to another conversation
 *   gets one keyed by its pair, and every one of them is replaced together when
 *   the child it was bound to goes away.
 *
 * Why a reset is one verb instead of a reassignment and a clear
 *   The window's chat and the map of pinned ones are two halves of one fact: a
 *   failed child, an adopted home and a teardown each end every bind this
 *   controller made. A caller that updated one half and forgot the other would
 *   leave a page sending into the child that just died. The three sites call
 *   `reset`, so they cannot disagree about what "forget the chats" means.
 *
 * Why the window's pair is compared before a cached chat is reused
 *   A page following the window must share the window's chat; two senders for
 *   one pair would race one bind and start one runtime twice. A page pinned to
 *   another conversation must not share it, because its verbs act on that pair
 *   alone. The comparison is by value because the ids cross a seam and the same
 *   pair arrives as a fresh object each time.
 */

import type { ConversationIdentity } from "./conversation-feed.js";
import type { PanelCommandInvoker, PanelSendOptions } from "./conversation-send.js";
import { createPanelSender } from "./conversation-send.js";
import { abortPanelTurn } from "./panel-abort.js";
import { createPanelChat, type PanelChat } from "./panel-chat.js";
import type { PanelDrafts } from "./panel-drafts.js";
import type { PageTarget } from "./page-target.js";

/**
 * What one controller's chats are built from.
 *
 * Every member already exists by the time the first chat is built: the child's
 * invoker, the created-agent marker, the home fence and the draft store are the
 * controller's own, and the feed supplies the pair. Nothing here is a second
 * reading of a fact the composition root already holds.
 */
export interface ControllerChatDeps {
  /** The child's command invoker, issued the way every panel sender issues it. */
  readonly invoke: PanelCommandInvoker;
  /** The created-agent marker, shared by every chat in this controller. */
  readonly firstTier?: PanelSendOptions["firstTier"];
  /** The stored-tier readback a bind verifies with when the engine stated none. */
  readonly verifyMode?: PanelSendOptions["verifyMode"];
  /** The home and generation a bind belongs to, checked before the engine call. */
  readonly fence?: PanelSendOptions["fence"];
  /** The window's feed: the pair it shows, and the acceptance of one it created. */
  readonly conversation: {
    readonly identity: ConversationIdentity | null;
    adopt(pair: ConversationIdentity): void;
  };
  /** The home the running child actually serves, read at every use. */
  readonly servedHome: () => string;
  /** The draft store shared with the desktop shell's file format. */
  readonly drafts: PanelDrafts;
  /** Diagnostic sink: codes and counts only, never draft text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The verbs the composition root calls, and the reset a lost child owes. */
export interface ControllerChats {
  /** The chat one page target sends through; the window's own when it follows it. */
  chatFor(target: PageTarget | null): PanelChat;
  /** Replace the window's chat and forget every pinned one. */
  reset(): void;
}

/**
 * Build the chats over one controller's seams.
 *
 * @param deps the controller's invoker, fences, feed and draft store
 * @returns the lookup and the reset, both safe to call at any point
 */
export function createControllerChats(deps: ControllerChatDeps): ControllerChats {
  const log = (code: string, detail?: Record<string, unknown>): void => deps.log(code, detail);

  function makeChat(target: PageTarget | null): PanelChat {
    return createPanelChat({
      sender: createPanelSender({
        invoke: deps.invoke,
        ...(deps.firstTier === undefined ? {} : { firstTier: deps.firstTier }),
        ...(deps.verifyMode === undefined ? {} : { verifyMode: deps.verifyMode }),
        ...(deps.fence === undefined ? {} : { fence: deps.fence }),
      }),
      // Read at the call rather than captured: the feed settles its pair after
      // this chat exists, and a pin follows the window until it is confirmed.
      knownPair: () => target ?? deps.conversation.identity,
      boundHome: {
        capture: () => deps.servedHome(),
        current: (token) => token === deps.servedHome(),
      },
      // Only the window's own chat adopts a created pair back into the feed; a
      // pinned page must not move the window onto the conversation it opened.
      ...(target !== null ? {} : { adopt: deps.conversation.adopt }),
      abort: (conversationId, agentId) => abortPanelTurn(deps.invoke, conversationId, log, agentId),
      drafts: deps.drafts,
      draftScope: ({ agentId }) => ({ home: deps.servedHome(), agentId }),
      log,
    });
  }

  let primary = makeChat(null);
  const pinned = new Map<string, PanelChat>();

  return {
    chatFor(target) {
      const window = deps.conversation.identity;

      if (
        target === null ||
        (target.agentId === window?.agentId && target.conversationId === window.conversationId)
      ) {
        return primary;
      }

      const key = JSON.stringify([target.agentId, target.conversationId]);
      const chat = pinned.get(key) ?? makeChat(target);

      pinned.set(key, chat);

      return chat;
    },
    reset() {
      primary = makeChat(null);
      pinned.clear();
    },
  };
}
