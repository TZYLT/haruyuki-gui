/**
 * The stores the shell owns for the window's lifetime.
 *
 * Why they are module scope
 *   Each one is written by the bridge before any component mounts: the live feed
 *   takes content frames, the approval and queue sets take selector answers, and a
 *   store a component built for itself would never see the reply to its own
 *   question. They are built once, beside the sources they read.
 *
 * Why they share one file
 *   The order in this file is the order the window needs them: the layout the frame
 *   shows, the conversation pair everything below is scoped by, then the per-scope
 *   stores. Reading them together is how a reviewer checks that the tree subscribes
 *   to stores that already exist rather than building a second copy.
 */

import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

import type { ConversationIdentity } from "./conversation-feed-host.js";
import type { RuntimeDraftHome } from "../shared/runtime.js";
import { DEFAULT_LAYOUT } from "./default-layout.js";
import { reportDiagnostic } from "./diagnostics.js";
import { createLiveFeedStore } from "./live-feed-store.js";

/**
 * The latest layout the frame should show.
 *
 * A tiny external store rather than React state because the value arrives from
 * the bridge before the frame mounts (and again after every save); a frame that
 * subscribed through props would need the whole Shell to re-render for a
 * revision bump.
 *
 * Exported as a live binding for the same reason it was a module local in the
 * entry point: its readers already treat it as one current value, and a getter
 * would only add a call to every read.
 */
export let layoutView: { readonly doc: LayoutDoc; readonly revision: number } = {
  doc: DEFAULT_LAYOUT,
  revision: 0,
};
const layoutListeners = new Set<() => void>();
let layoutReceiver = publishLayout;

export function receiveLayout(doc: LayoutDoc, revision: number): void {
  layoutReceiver(doc, revision);
}

export function installLayoutReceiver(receiver: typeof publishLayout): () => void {
  layoutReceiver = receiver;
  return () => {
    if (layoutReceiver === receiver) layoutReceiver = publishLayout;
  };
}

/** Replace the view and wake the frame; identical docs only move the revision. */
export function publishLayout(doc: LayoutDoc, revision: number): void {
  layoutView = { doc, revision };
  for (const listener of layoutListeners) listener();
}

/** @param listener called after each layout push @returns unsubscribe */
export function subscribeLayout(listener: () => void): () => void {
  layoutListeners.add(listener);

  return () => {
    layoutListeners.delete(listener);
  };
}

/**
 * The conversation pair the runtime resolved, once the status channel reports it.
 *
 * A tiny external store, like `layoutView`, because the status arrives after mount and
 * the subtree that reads history is an already-built element: a prop threaded from above
 * would make every route re-render to carry two strings. `undefined` means no ready
 * status has arrived, so the boot URL's pair (if any) still stands; `null` is the
 * runtime's settled answer that there is no conversation to read.
 */
export let runtimeConversationIdentity: ConversationIdentity | null | undefined = undefined;
const runtimeConversationListeners = new Set<() => void>();

/** Replace the pair and wake the feed host. */
export function publishRuntimeConversation(identity: ConversationIdentity | null): void {
  runtimeConversationIdentity = identity;
  for (const listener of runtimeConversationListeners) listener();
}

/** @param listener called after each pair update @returns unsubscribe */
export function subscribeRuntimeConversation(listener: () => void): () => void {
  runtimeConversationListeners.add(listener);

  return () => {
    runtimeConversationListeners.delete(listener);
  };
}

/**
 * The engine home a draft belongs to, as the status channel last reported it.
 *
 * `null` means no ready runtime has named one yet. The renderer cannot derive
 * this itself -- the token is the main process's answer about the home the
 * running engine was started with -- and it is what keeps two homes' slots and
 * two homes' disk keys apart.
 */
export let runtimeDraftHome: RuntimeDraftHome | null = null;
const runtimeDraftHomeListeners = new Set<() => void>();

/** Replace the scope and wake every draft page. */
export function publishRuntimeDraftHome(scope: RuntimeDraftHome | null): void {
  runtimeDraftHome = scope;
  for (const listener of runtimeDraftHomeListeners) listener();
}

/** @param listener called after each scope update @returns unsubscribe */
export function subscribeRuntimeDraftHome(listener: () => void): () => void {
  runtimeDraftHomeListeners.add(listener);

  return () => {
    runtimeDraftHomeListeners.delete(listener);
  };
}

/**
 * The id the shared page layer registers the conversation page under.
 *
 * The default layout in this folder already names it, and the frame resolves it
 * through the registry by the same string; the alternative is importing the page
 * definition into a store module, which would make a store depend on a component
 * tree for one constant.
 */
const CONVERSATION_PAGE_ID = "conversation";

/**
 * Put the window's conversation pair on the conversation page's tabs.
 *
 * Why the layout document, and not the open call
 *   The conversation page is restored from the saved document as well as opened
 *   by a click, and only the document reaches both. The page takes its instance
 *   identity and its live subscription from these params, so the pair has to be
 *   there before the frame builds a panel -- which is the render that hands the
 *   frame its document.
 *
 * Why only a tab that names no conversation
 *   An explicit id belongs to whoever opened the tab: a second pane may show a
 *   conversation that is not the window's, and the page contract says that id
 *   wins over the window. Overwriting it here would erase the opener's choice
 *   and make the params precedence a lie. A tab that has none is the default
 *   pane, which follows the window by design.
 *
 * Why the filled tab is marked
 *   The pair is a cached value, not the tab's identity: the tab follows the window,
 *   and the page has to be able to tell it apart from an opener that pinned a
 *   conversation. `followsWindow` is that statement. Without it the restored tab
 *   would key on a concrete conversation while a fresh "whatever the window shows"
 *   request keys on the window, and the request would open a duplicate of a tab
 *   that is already there.
 *
 * Why the rest of the props are kept
 *   `split` and `splitOf` belong to the opener, not to the window; only the pair
 *   and the marker are added.
 *
 * @param doc the layout document the frame is about to render
 * @param pair the conversation the window is bound to, or null before one exists
 * @returns the document with the missing pairs filled in; the same reference
 *   when there is no pair or no conversation tab needs one
 */
export function fillConversationParams(
  doc: LayoutDoc,
  pair: ConversationIdentity | null,
): LayoutDoc {
  if (pair === null) return doc;

  const fillTab = (tab: LayoutTab): LayoutTab => {
    if (tab.pageId !== CONVERSATION_PAGE_ID) return tab;

    const existing = tab.props?.["conversationId"];

    if (typeof existing === "string" && existing !== "") return tab;

    return {
      ...tab,
      props: {
        ...(tab.props ?? {}),
        conversationId: pair.conversationId,
        agentId: pair.agentId,
        followsWindow: true,
      },
    };
  };

  const fillNode = (node: LayoutNode): LayoutNode => {
    if (node.type === "panel") {
      const tabs = node.tabs.map(fillTab);

      return tabs.some((tab, index) => tab !== node.tabs[index]) ? { ...node, tabs } : node;
    }

    const children = node.children.map(fillNode);

    return children.some((child, index) => child !== node.children[index])
      ? { ...node, children }
      : node;
  };

  const root = fillNode(doc.root);

  return root === doc.root ? doc : { ...doc, root };
}

/**
 * The props a tab gets from the window rather than from whoever opened it.
 *
 * The pair is resolved at runtime from the runtime's own answer, and the marker
 * says the tab follows the window. A copy in the saved document can therefore only
 * be a copy of what the previous window knew. Restoring it would make a tab show
 * the conversation a window was bound to last time even after this window has bound
 * another, and the marker would name a window that no longer exists.
 */
const DERIVED_TAB_PROPS: readonly string[] = ["conversationId", "agentId", "followsWindow"];

/**
 * Props that carry a one-shot request rather than a layout choice.
 *
 * The context page asks the conversation page for a compaction preview through
 * its params: the panel is that page's own state, and a page cannot reach
 * another page's store. The request is answered once and spent, so the document
 * must not carry it -- a restored tab would otherwise ask the engine for a
 * preview on every start, which nobody asked for.
 */
const TRANSIENT_TAB_PROPS: readonly string[] = ["compaction"];

/**
 * Remove the window's derived conversation props, on the way in or out of the file.
 *
 * One rule with two callers: the read path drops what a previous window left in the
 * document (ignoring it, not refusing the document, so an older file still opens),
 * and the save path never writes it. What stays is the opener's own choice --
 * `split` and `splitOf` -- which is not derivable, so it has to survive a restart or
 * the second pane comes back as a plain one.
 *
 * The whole group goes rather than just the conversation: an `agentId` beside no
 * conversation names an owner for a conversation that is not in the document, and
 * the marker says "follows the window", which is true of the window that wrote it
 * and not of the next one.
 *
 * A one-shot request is not a choice either. It is dropped from every conversation
 * tab, following the window or pinned, because replaying it after a restart would
 * ask the engine for something the reader did not.
 *
 * @param doc the layout document, filled or not
 * @returns the document without derived props; the same reference when it carries
 *   none, so a save does not hand the frame a document that merely looks new
 */
export function stripDerivedConversationParams(doc: LayoutDoc): LayoutDoc {
  const stripTab = (tab: LayoutTab): LayoutTab => {
    if (tab.pageId !== CONVERSATION_PAGE_ID || tab.props === undefined) return tab;

    const derived = tab.props["followsWindow"] !== false;
    let stripped = false;
    const props: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(tab.props)) {
      if (TRANSIENT_TAB_PROPS.includes(key) || (derived && DERIVED_TAB_PROPS.includes(key))) {
        stripped = true;
        continue;
      }

      props[key] = value;
    }

    if (!stripped) return tab;

    if (Object.keys(props).length === 0) {
      const bare = { ...tab };

      delete bare.props;

      return bare;
    }

    return { ...tab, props };
  };

  const stripNode = (node: LayoutNode): LayoutNode => {
    if (node.type === "panel") {
      const tabs = node.tabs.map(stripTab);

      return tabs.some((tab, index) => tab !== node.tabs[index]) ? { ...node, tabs } : node;
    }

    const children = node.children.map(stripNode);

    return children.some((child, index) => child !== node.children[index])
      ? { ...node, children }
      : node;
  };

  const root = stripNode(doc.root);

  return root === doc.root ? doc : { ...doc, root };
}

/**
 * The live conversation: the frames the engine is still sending.
 *
 * Built once per document, beside the identity it reads, so the bridge can write
 * into it before any component has mounted and the page can subscribe to it
 * afterwards.
 */
export const liveFeed = createLiveFeedStore(
  () => runtimeConversationIdentity?.conversationId ?? null,
  reportDiagnostic,
);

/**
 * Each mounted conversation owns its frame readers. The window bridge forwards
 * control replies to them, and each reader applies only its own scope.
 */
const conversationFrames = new Set<(payload: string) => void>();

export function subscribeConversationFrames(receive: (payload: string) => void): () => void {
  conversationFrames.add(receive);
  return () => {
    conversationFrames.delete(receive);
  };
}

export function deliverConversationFrame(payload: string): void {
  for (const receive of conversationFrames) receive(payload);
}
