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
import {
  createWorkspaceAgentLayoutController,
  type WorkspaceAgentLayoutFence,
} from "./workspace-agent-layout.js";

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
interface LayoutReceiver {
  acceptsSnapshot(revision: number): boolean;
  receive: typeof publishLayout;
}
let layoutReceiver: LayoutReceiver | null = null;
/** The shell's persist verb, once it has one; the controller never reaches the bridge. */
let layoutSave: ((doc: LayoutDoc) => void) | null = null;

/**
 * Install the shell's layout write so an activation or a migration can land.
 *
 * The controller is built where the document is read, before the window that
 * owns the writer mounts. A callback rather than a captured writer keeps the
 * dependency pointing one way: the store asks to save, the shell decides how.
 *
 * @param save persists one sanitized document
 * @returns a disposer that only removes this save
 */
export function installWorkspaceAgentLayoutSave(save: (doc: LayoutDoc) => void): () => void {
  layoutSave = save;

  return () => {
    if (layoutSave === save) layoutSave = null;
  };
}

/**
 * The per-agent layout controller.
 *
 * The active agent's layout stays in `layoutView.doc`; the rest travel in its
 * `extras`. The controller adds the home dimension, the activation generation
 * and the write fence, so a document written for one agent cannot land in the
 * layout the window has switched to since.
 */
const agentLayouts = createWorkspaceAgentLayoutController({
  initialDoc: layoutView.doc,
  initialRevision: layoutView.revision,
  defaultDoc: DEFAULT_LAYOUT,
  home: () => runtimeDraftHome?.home ?? null,
  conversation: () => {
    const pair = runtimeConversationIdentity;

    if (pair === null || pair === undefined) return null;

    // The pair is attributed to the home that was standing when it was published.
    // A status that names a new home publishes that home first, so a pair can
    // only be handed to the layout of the home it belongs to: two homes allocate
    // their own agent ids, and the same id under the previous home is a different
    // agent whose conversation this one must never borrow.
    if (
      runtimeConversationHome !== null &&
      runtimeDraftHome !== null &&
      runtimeConversationHome !== runtimeDraftHome.home
    ) {
      return null;
    }

    return { agentId: pair.agentId, conversationId: pair.conversationId };
  },
  sanitize: stripDerivedConversationParams,
  liveTabProps: { carry: carryTransientTabProps, clear: clearTransientTabProps },
  onChange(doc, revision) {
    layoutView = { doc, revision };
    for (const listener of layoutListeners) listener();
  },
  onSaveRequest(doc) {
    if (deferringSaveRequest) {
      pendingSaveRequest = doc;
      return;
    }

    layoutSave?.(doc);
  },
});

let deferringSaveRequest = false;
let pendingSaveRequest: LayoutDoc | null = null;

/**
 * Adopt a document the layout store pushed, then hand the same view to the
 * writer that installed a receiver.
 *
 * Reject stale echoes before the controller can wake subscribers. For a
 * snapshot the writer accepts, resolve the home and agent first, then give
 * the writer the adopted view. Hold any home-mismatch save until the writer
 * has the new revision.
 *
 * @param doc the document the layout channel delivered
 * @param revision its revision
 */
export function receiveLayout(doc: LayoutDoc, revision: number): void {
  if (layoutReceiver !== null && !layoutReceiver.acceptsSnapshot(revision)) return;

  deferringSaveRequest = true;
  pendingSaveRequest = null;

  try {
    agentLayouts.receive(doc, revision);
  } finally {
    deferringSaveRequest = false;
  }

  const view = agentLayouts.view();

  layoutReceiver?.receive(view.doc, view.revision);

  if (pendingSaveRequest !== null) {
    const toSave = pendingSaveRequest;
    pendingSaveRequest = null;
    layoutSave?.(toSave);
  }
}

/**
 * Install the layout receiver the channel's pushes go through.
 *
 * @param receiver the writer that owns the pending edits
 * @returns a disposer that only removes this receiver
 */
export function installLayoutReceiver(receiver: LayoutReceiver): () => void {
  layoutReceiver = receiver;

  return () => {
    if (layoutReceiver === receiver) layoutReceiver = null;
  };
}

/** Replace the view and wake the frame; an in-process write joins the active agent. */
export function publishLayout(doc: LayoutDoc, revision: number): void {
  agentLayouts.publish(doc, revision);
}

/** The fence a write produced by this render must carry. */
export function workspaceAgentLayoutFence(): WorkspaceAgentLayoutFence {
  return agentLayouts.fence();
}

/** The agent whose layout the document's root holds, or null before one is keyed. */
export function activeWorkspaceAgentId(): string | null {
  return agentLayouts.activeAgentId();
}

/** The canonical home the root was keyed under, or null before one is active. */
export function activeWorkspaceAgentHome(): string | null {
  return agentLayouts.activeHome();
}

/**
 * Point the workspace at one agent.
 *
 * An automatic move: a runtime pair or a directory read that names an agent may
 * suggest one, but it never outranks a choice the reader made in the header.
 *
 * @param agentId the agent the caller wants shown
 * @returns the new view, or null when nothing moved yet
 */
export function activateWorkspaceAgentLayout(agentId: string | null): LayoutDoc | null {
  return agentLayouts.activate(agentId);
}

/**
 * Point the workspace at one agent because the reader chose it.
 *
 * @param agentId the agent the header row named
 * @returns the new view, or null when the workspace was already there
 */
export function selectWorkspaceAgentLayout(agentId: string | null): LayoutDoc | null {
  return agentLayouts.select(agentId);
}

/**
 * Store one frame write when its fence still describes the active workspace.
 *
 * @param next the document the frame produced
 * @param fence the home, agent and generation that produced it
 * @returns the merged view, or null when the write belongs to another workspace
 */
export function commitWorkspaceAgentLayout(
  next: LayoutDoc,
  fence: WorkspaceAgentLayoutFence,
): LayoutDoc | null {
  return agentLayouts.commit(next, fence);
}

/**
 * Drop the one-shot props from the live document.
 *
 * Called by the page that answered the request: the compaction panel is the
 * conversation page's own state, and the params that asked for it belong to this
 * mount only. The saved document never carried them -- the save path strips them
 * and the controller stores sanitized entries -- so this is purely the live
 * half, and it never asks for a save.
 *
 * @returns the cleaned live document, or `null` when there was nothing to drop
 */
export function consumeTransientConversationParams(): LayoutDoc | null {
  return agentLayouts.clearLiveTabProps();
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
/**
 * The engine home the published pair belongs to.
 *
 * A status that names a home and a pair describes one engine: the pair is that
 * home's conversation. Remembering which home was standing when the pair was
 * published is what keeps two homes' agent ids apart, because the id alone
 * cannot tell them apart.
 */
export let runtimeConversationHome: string | null = null;
const runtimeConversationListeners = new Set<() => void>();

/** Replace the pair and wake the feed host. */
export function publishRuntimeConversation(identity: ConversationIdentity | null): void {
  const previous = runtimeConversationIdentity;
  const previousHome = runtimeConversationHome;
  const homeNow = runtimeDraftHome?.home ?? null;

  // A ready status can be pushed more than once for the same pair -- at startup,
  // after the first send, when the home comes up. The value has not changed, so
  // neither the feed nor the workspace may be rebuilt for it: notifying would
  // reset the scroll and the pages a reader is using, and activating would drag
  // a reader who switched agents back to the pair the run started with. A pair
  // that names the same ids under a *different* home is not the same answer,
  // because the home is the other half of its identity.
  if (
    identity !== null &&
    previous !== null &&
    previous !== undefined &&
    previous.agentId === identity.agentId &&
    previous.conversationId === identity.conversationId &&
    previousHome === homeNow
  ) {
    return;
  }

  runtimeConversationHome = homeNow;
  runtimeConversationIdentity = identity;

  // The runtime's pair is the window's own statement of which agent it is
  // bound to, so it is also the statement that moves the layout to that agent's
  // workspace. A settled "no conversation" names no agent and moves nothing.
  //
  // When the key did not move -- the same agent kept its workspace -- the pair
  // still changed, so the live view has to be rebuilt from it; otherwise a tab
  // that follows the window keeps painting the conversation it held before.
  if (identity !== null && agentLayouts.activate(identity.agentId) === null) {
    agentLayouts.refresh();
  }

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

  // The home token is the first half of every agent layout key. A run that has
  // not named a home yet cannot key one, so activation is deferred; the moment a
  // home is activated is the moment the layout it will present can be chosen.
  agentLayouts.setHome(scope?.home ?? null);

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

/** Options of {@link stripDerivedConversationParams}. */
export interface StripConversationParamsOptions {
  /**
   * Keep the one-shot request props.
   *
   * The live document is what a page answers its request from; only the save
   * path drops the request. A caller that saves leaves this unset.
   */
  readonly keepTransient?: boolean;
}

/** Collect one tab's one-shot props, if it carries any. */
function transientPropsOf(node: LayoutNode, into: Map<string, Record<string, unknown>>): void {
  if (node.type === "split") {
    for (const child of node.children) transientPropsOf(child, into);

    return;
  }

  for (const tab of node.tabs) {
    const props = tab.props;

    if (props === undefined) continue;

    const carried: Record<string, unknown> = {};

    for (const key of TRANSIENT_TAB_PROPS) {
      if (Object.hasOwn(props, key)) carried[key] = props[key];
    }

    if (Object.keys(carried).length > 0) into.set(tab.tabId, carried);
  }
}

/** Apply one tab-level transform to every tab of a tree, keeping shared references. */
function mapTabs(node: LayoutNode, transform: (tab: LayoutTab) => LayoutTab): LayoutNode {
  if (node.type === "split") {
    const children = node.children.map((child) => mapTabs(child, transform));

    return children.some((child, index) => child !== node.children[index])
      ? { ...node, children }
      : node;
  }

  const tabs = node.tabs.map(transform);

  return tabs.some((tab, index) => tab !== node.tabs[index]) ? { ...node, tabs } : node;
}

/**
 * Re-attach the one-shot props a frame wrote onto the live document.
 *
 * The controller stores a sanitized entry so the request never reaches the file;
 * this is how the same write keeps the request in the document the frame paints.
 * Tabs are matched by id, because the rebuild may have re-filled a derived pair
 * or a title without touching the tab's identity.
 *
 * @param shown the rebuilt live document
 * @param source the document the frame wrote
 * @returns `shown` with the request props, or the same reference when there is none
 */
export function carryTransientTabProps(shown: LayoutDoc, source: LayoutDoc): LayoutDoc {
  const carried = new Map<string, Record<string, unknown>>();

  transientPropsOf(source.root, carried);

  if (carried.size === 0) return shown;

  const root = mapTabs(shown.root, (tab) => {
    const extra = carried.get(tab.tabId);

    return extra === undefined ? tab : { ...tab, props: { ...(tab.props ?? {}), ...extra } };
  });

  return root === shown.root ? shown : { ...shown, root };
}

/**
 * Remove the one-shot props from the live document.
 *
 * The page that answered the request has spent it; a remount, a restore or a
 * later frame write must not ask again.
 *
 * @param doc the live document
 * @returns the document without the request; the same reference when it carried none
 */
export function clearTransientTabProps(doc: LayoutDoc): LayoutDoc {
  const root = mapTabs(doc.root, (tab) => {
    if (tab.props === undefined) return tab;

    const props: Record<string, unknown> = {};
    let removed = false;

    for (const [key, value] of Object.entries(tab.props)) {
      if (TRANSIENT_TAB_PROPS.includes(key)) {
        removed = true;
        continue;
      }

      props[key] = value;
    }

    if (!removed) return tab;

    if (Object.keys(props).length === 0) {
      const bare = { ...tab };

      delete bare.props;

      return bare;
    }

    return { ...tab, props };
  });

  return root === doc.root ? doc : { ...doc, root };
}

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
 * ask the engine for something the reader did not. The live document is the
 * exception: the page answers the request from there, so the caller that paints
 * it asks for {@link StripConversationParamsOptions.keepTransient}, and only the
 * save path performs the drop.
 *
 * @param doc the layout document, filled or not
 * @param options whether the live document's one-shot request props are kept
 * @returns the document without derived props; the same reference when it carries
 *   none, so a save does not hand the frame a document that merely looks new
 */
export function stripDerivedConversationParams(
  doc: LayoutDoc,
  options?: StripConversationParamsOptions,
): LayoutDoc {
  const keepTransient = options?.keepTransient === true;
  const stripTab = (tab: LayoutTab): LayoutTab => {
    if (tab.pageId !== CONVERSATION_PAGE_ID || tab.props === undefined) return tab;

    const derived = tab.props["followsWindow"] !== false;
    let stripped = false;
    const props: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(tab.props)) {
      const transient = TRANSIENT_TAB_PROPS.includes(key);

      if (
        (transient && !keepTransient) ||
        (!transient && derived && DERIVED_TAB_PROPS.includes(key))
      ) {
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

  const stripNode = (node: LayoutNode): LayoutNode => mapTabs(node, stripTab);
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
