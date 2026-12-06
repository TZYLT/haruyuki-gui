/**
 * The context page's desktop half: the per-tab reading, its subscription, and the
 * usage section the usage channels feed.
 *
 * Why a boundary rather than props threaded from the shell
 *   The page is mounted inside the frame, and `PageProps` is the signed page
 *   contract: a page that needed its own figures as props would force the frame,
 *   and with it every page, to carry them. The shared page therefore reads its
 *   figures from a context, and the frame already offers the seam that mounts one
 *   per instance -- `pageScope` receives the page id, the instance id and the
 *   instance's params, so two context tabs get two readings instead of sharing
 *   whichever one was rendered last.
 *
 * Why the conversation is resolved here
 *   A context tab that names no conversation follows the window, and the window's
 *   pair is not known when the shell first renders: it arrives on the status
 *   channel. Reading the same store the conversation pages read is what makes a
 *   follows-the-window tab move when the window does, while a tab opened with an
 *   explicit conversation id keeps it -- the page contract says the id wins.
 *
 * Why the scope is the pair
 *   The engine gives every agent an implicit conversation called `default`, so
 *   the id alone does not name a conversation: two agents' `default` are two
 *   conversations under one id. A tab opened from a pane therefore carries the
 *   pair, and `contextScopeOf` reads it; two agents' `default` panels read their
 *   own agent, and only the implicit id requires the owner to tell them apart.
 *
 * Why the usage section is scoped by the pair, not by the window
 *   The engine's usage aggregate is per agent, not per conversation, so the
 *   figure this page draws is the agent's cumulative usage. The page contract
 *   has no grain row of its own; the meaning lives in `usage-presentation.ts`,
 *   and the copy keys it names are the locale owner's. A tab that pins a
 *   conversation belonging to an agent this window is not showing cannot name
 *   that agent from the page params, so the section stays hidden rather than
 *   drawing the window agent's total under the pinned conversation. That rule is
 *   the same one `contextScopeOf` applies to the conversation itself.
 *
 *   The reading itself crosses one read channel and one refresh channel, both
 *   answered by the main process from the store's held state. `never-read` draws
 *   the page's "no reading" arm, `read` draws the total, and `failed` carries the
 *   engine's own sentence to the page's error arm with its retry.
 *
 *   What the total is made of, and which grain it is stated in, is not decided
 *   here: `usage-presentation.ts` owns that one decision, including the copy
 *   keys, so a change of meaning is one edit rather than three.
 *
 *   The same `contextScopeOf` rule decides where the compaction entry may exist:
 *   the delivered panel is the conversation page's own state, so the entry asks
 *   that page through the frame's open action rather than starting anything
 *   here. A tab whose scope names no owner is offered no entry, because naming
 *   that conversation without its owner would bind the opened page to the
 *   window's pair.
 *
 * Why an implicit conversation's reading needs evidence
 *   `view.context` is asked for one conversation id, and its answer names no
 *   agent. For a named id that is enough: the engine allocates those once for
 *   the home, so the id itself names one owner. The implicit id is the
 *   exception -- every agent has a `default`, and they are different
 *   conversations under one id -- so a reading about `default` cannot say which
 *   agent it belongs to. Drawing it under whichever pair this tab happens to
 *   show would print one agent's token count under another's conversation, and
 *   a wrong number looks exactly like a right one.
 *
 *   The one evidence the renderer can trust is the engine's own agent
 *   directory: when it names exactly one agent, `default` is that agent's
 *   conversation and nothing else. The directory is therefore subscribed on the
 *   same control channel while a tab reads the implicit id, and only its live
 *   answer counts -- a directory that later reports a second agent withdraws the
 *   proof and the reading goes back to the page's "no figures" arm. When the
 *   proof is absent the arm is the page's existing empty state, not a second
 *   status this shell invented.
 *
 * Why the store is created once per instance
 *   The bridge writes into the store before a component can read it: the first
 *   `session.view` can arrive while the tab is still mounting. A store built on
 *   every render would be written into by nobody, and the frames would land on the
 *   previous instance and never reach the page.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";

import {
  ContextPageProvider,
  contextInstanceKey,
  contextPage as sharedContextPage,
  useFrameHost,
  type ContextCompactionEntry,
  type ContextConversation,
  type ContextPageInjection,
  type ContextReading,
  type DockPageDefinition,
  type FramePageScopeProps,
} from "@haruyuki/ui";

import type { LayoutDoc, LayoutNode, LayoutPanel, LayoutTab } from "@haruyuki/protocol";

import { boot, shellBridge } from "./boot.js";
import {
  createAgentDirectoryStore,
  createContextViewStore,
  IMPLICIT_CONVERSATION_ID,
} from "./context-view.js";
import { reportDiagnostic } from "./diagnostics.js";
import { pinnedAgentOf, pinnedConversationOf, pinnedPairOf } from "./page-pins.js";
import { createUsageViewStore } from "./usage-view.js";
import {
  activeWorkspaceAgentId,
  layoutView,
  runtimeConversationIdentity,
  subscribeConversationFrames,
  subscribeLayout,
  subscribeRuntimeConversation,
} from "./stores.js";

/** The page a tab must be to count as the window's open conversation. */
const CONVERSATION_PAGE_ID = "conversation";

/** One context tab's scope: the conversation it reads and, when known, its owner. */
export interface ContextScope {
  /** The agent whose figures and receipts this tab may show, or `null`. */
  readonly agentId: string | null;
  /** The conversation whose pressure and history this tab reads, or `null`. */
  readonly conversationId: string | null;
}

/**
 * The scope a context tab reads.
 *
 * The pair in the tab's params is the answer whenever it names one. Without it
 * the tab follows the window, which is the pair the shell stamped on a pane that
 * named none, so the window's pair is not a guess about a follows-the-window
 * tab.
 *
 * A tab that pins a conversation without naming its owner is the legacy shape,
 * and the two halves are resolved differently:
 *
 * - a **named** conversation id is allocated once per home, so the window's pair
 *   proves which agent owns it when both name the same id -- the conversation is
 *   literally the same one, not an inference about a stranger;
 * - the **implicit** id is the one two agents share, so a tab that pins it
 *   without an owner could belong to either. Naming the window's agent there
 *   would put one agent's receipt under the other agent's conversation, so the
 *   owner stays unknown and the sections that need it are hidden.
 *
 * @param pair the pair the window shows, or `null` before one is resolved
 * @param params the tab's own params
 * @returns the scope, with `null` in either half it cannot name
 */
export function contextScopeOf(
  pair: { readonly agentId: string; readonly conversationId: string } | null,
  params: Readonly<Record<string, unknown>>,
): ContextScope {
  const pinned = pinnedConversationOf(params);

  if (pinned === null) {
    return {
      agentId: pair?.agentId ?? null,
      conversationId: pair?.conversationId ?? null,
    };
  }

  const named = pinnedAgentOf(params);

  if (named !== null) return { agentId: named, conversationId: pinned };

  const sameNamedConversation =
    pair !== null && pinned === pair.conversationId && pinned !== IMPLICIT_CONVERSATION_ID;

  return {
    agentId: sameNamedConversation ? pair.agentId : null,
    conversationId: pinned,
  };
}

/** Walk one node's panels, in document order. */
function* iteratePanels(node: LayoutNode): Generator<LayoutPanel> {
  if (node.type === "panel") {
    yield node;
    return;
  }

  for (const child of node.children) yield* iteratePanels(child);
}

/** Walk one panel's visible tabs. */
function* iterateTabs(node: LayoutNode): Generator<LayoutTab> {
  for (const panel of iteratePanels(node)) {
    for (const tab of panel.tabs) yield tab;
  }
}

/** Find one panel by id. */
function findPanel(node: LayoutNode, id: string): LayoutPanel | null {
  for (const panel of iteratePanels(node)) {
    if (panel.id === id) return panel;
  }

  return null;
}

/**
 * The conversation the frame is actually showing, when it names a complete pair.
 *
 * The tray entry carries no params, so a context tab it opens has nothing but the
 * window to report on -- and the window's runtime pair is published by the status
 * channel, which a restored window may not have answered yet. The layout is the
 * other half of the same statement: a conversation tab is in the document because
 * the frame is showing it, and its props name the pair. Reading it is what keeps
 * "a conversation is plainly open" from being indistinguishable from "this window
 * is bound to none".
 *
 * Only a conversation page's tab counts, and only when its props name both halves:
 * a half-named pair is not an identity, and borrowing the window's other half is
 * the attribution this file refuses everywhere else.
 *
 * @param doc the layout document the frame is drawing
 * @returns the pair the open conversation names, or `null`
 */
export function shownConversationPair(doc: LayoutDoc): {
  readonly agentId: string;
  readonly conversationId: string;
} | null {
  // The active panel's tab first: that is the conversation on screen, and a
  // window may hold several. Any other conversation tab is still evidence the
  // window shows one, so the whole document is the fallback rather than only the
  // panel that happens to hold the frame's focus.
  const active = doc.activePanelId === undefined ? null : findPanel(doc.root, doc.activePanelId);
  const ordered =
    active === null
      ? [...iterateTabs(doc.root)]
      : [...active.tabs, ...[...iterateTabs(doc.root)].filter((tab) => !active.tabs.includes(tab))];

  for (const tab of ordered) {
    if (tab.pageId !== CONVERSATION_PAGE_ID) continue;
    if (tab.hidden === true) continue;

    const pair = pinnedPairOf(tab.props ?? {});

    if (pair !== null) return pair;
  }

  return null;
}

/**
 * The instance key the desktop gives a context tab.
 *
 * The shared page keys a tab by its conversation id, which is enough while one
 * id is one conversation -- true for every id the engine allocates once per
 * home. The implicit id is the exception, and this shell is where two agents'
 * panes can both be open, so the pair scopes that one id. A named id keeps the
 * shared rule, so the same conversation shown in two panes is still one tab.
 *
 * @param params the instance's persisted params
 * @returns the key the frame compares to decide whether a tab is already open
 */
function desktopContextInstanceKey(params: Readonly<Record<string, unknown>>): string {
  const conversationId = pinnedConversationOf(params);
  const agentId = pinnedAgentOf(params);

  if (conversationId === null) return contextInstanceKey({});

  if (conversationId === IMPLICIT_CONVERSATION_ID && agentId !== null) {
    // NUL cannot appear in an engine id, so the owner-scoped name cannot collide
    // with one the engine allocates.
    return `${agentId}\u0000${conversationId}`;
  }

  return contextInstanceKey({ conversationId });
}

/**
 * Provide one context page instance with its reading.
 *
 * @param props the frame's page-scope props and the page subtree
 * @returns the provider-wrapped page
 */
export function ContextPageBoundary(props: FramePageScopeProps): ReactElement {
  // The frame's own open action, the same verb the page contract hands a page.
  // The compaction panel is the conversation page's state, so the only way to
  // show it is to open that page with the request in its params.
  const host = useFrameHost();

  const live = useSyncExternalStore(
    subscribeRuntimeConversation,
    () => runtimeConversationIdentity,
  );

  // The same resolution the conversation pages use: the status channel's answer
  // once one has arrived, the boot URL's before that.
  const runtimePair = live === undefined ? boot.identity : live;

  // What the window is showing, when the runtime pair names nothing.
  //
  // The tray entry carries no params, so a context tab it opens has only the
  // window to go on, and the runtime pair is the status channel's answer -- which
  // a restored window may not have received yet. The layout is the other statement
  // of the same fact: a conversation tab is in the document because the frame is
  // drawing it. Reading it is what stops an open conversation from being reported
  // as "none selected".
  const layoutDoc = useSyncExternalStore(
    subscribeLayout,
    () => layoutView.doc,
    () => layoutView.doc,
  );
  const shownPair = shownConversationPair(layoutDoc);
  const fallback = runtimePair === null ? shownPair : runtimePair;
  const scope = contextScopeOf(fallback, props.params);
  const conversationId = scope.conversationId;

  // The proof an implicit conversation's reading is judged by. It is its own
  // subscription because it answers a different question -- how many agents the
  // home has -- and one instance is one subscription in the core.
  const [agentDirectory] = useState(() =>
    createAgentDirectoryStore({
      bridge: shellBridge ?? null,
      instanceId: `${props.instanceId}:context-agents`,
      log: reportDiagnostic,
    }),
  );

  // The context store is told the pair its tab resolves and the directory that
  // may prove an implicit id's owner, so what it publishes is already the
  // reading this tab may draw -- see `pressureReadingOf`.
  const [store] = useState(() =>
    createContextViewStore({
      bridge: shellBridge ?? null,
      instanceId: `${props.instanceId}:context`,
      log: reportDiagnostic,
      directory: agentDirectory,
      scopeAgentId: scope.agentId,
    }),
  );

  // One usage store per page instance. It follows the window's agent, not the
  // tab's conversation, because the engine's aggregate has no conversation cut.
  const [usageStore] = useState(() =>
    createUsageViewStore({
      bridge: shellBridge ?? null,
      log: reportDiagnostic,
    }),
  );

  /**
   * The agent whose cumulative usage and receipts this tab may draw; `null`
   * hides that section rather than putting the window's agent under a
   * conversation that may belong to somebody else. See {@link contextScopeOf}.
   *
   * A tab that names no conversation is the exception, and it is the reason this
   * reads a second source: there is nothing to attribute a conversation's figures
   * to, and the cost is the agent's own, so the window's keyed agent is the
   * honest owner. That agent is the layout's, not a guess from a conversation id,
   * which is what keeps this arm from becoming the attribution the rule above
   * forbids.
   */
  const windowAgentId = useSyncExternalStore(
    subscribeLayout,
    () => activeWorkspaceAgentId(),
    () => activeWorkspaceAgentId(),
  );
  const usageAgentId = scope.conversationId === null ? windowAgentId : scope.agentId;

  // Every frame the control channel answers with is offered to every reader; each
  // store keeps the ones that are its own selector. The directory store also
  // checks the instance id, so a frame addressed to another tab's subscription is
  // not mistaken for this tab's evidence.
  useLayoutEffect(
    () =>
      subscribeConversationFrames((payload) => {
        store.receive(payload);
        agentDirectory.receive(payload);
      }),
    [store, agentDirectory],
  );

  /*
   * The compaction entry this tab may offer, or `null`.
   *
   * The delivered panel belongs to the conversation page, so the entry opens
   * that page with the request in its params and the page asks its own engine
   * for the preview. The request names the pair this tab resolved, so a tab
   * pinned to another pane's conversation opens that conversation rather than
   * the window's, and a tab that follows the window marks the request as such.
   *
   * A tab whose scope names no owner is not offered the entry. Opening a
   * conversation page needs the owner as well as the id, and a request naming
   * the conversation without its agent would bind the opened page to the
   * window's pair -- or to none. Hiding the entry is the only arm that cannot
   * do that.
   */
  const compaction = useMemo<ContextCompactionEntry | null>(() => {
    if (scope.agentId === null || scope.conversationId === null) return null;

    const agentId = scope.agentId;
    const target = scope.conversationId;
    const followsWindow = pinnedConversationOf(props.params) === null;

    return {
      open: () =>
        void host.openPage("conversation", {
          conversationId: target,
          agentId,
          followsWindow,
          compaction: "preview",
        }),
    };
  }, [host, props.params, scope.agentId, scope.conversationId]);

  useEffect(() => {
    if (conversationId === null) {
      store.unwatch();

      return;
    }

    store.watch(conversationId);

    // Releasing on unmount stops the core from pushing frames at a tab that is
    // gone. A conversation change is the store's own business: `watch` cancels
    // the previous subscription, clears the reading and opens the new one.
    return () => {
      store.unwatch();
    };
  }, [conversationId, store]);

  useEffect(() => {
    usageStore.watch(usageAgentId);

    return () => {
      usageStore.unwatch();
    };
  }, [usageAgentId, usageStore]);

  // The pair can move under a mounted tab -- the window switches agent while a
  // follows-the-window tab stays put -- and a reading drawn under the old pair
  // must be withdrawn when the new one no longer owns it.
  useEffect(() => {
    store.setScopeAgentId(scope.agentId);
  }, [scope.agentId, store]);

  // The push subscription lives as long as the tab, so it is released on its own
  // effect rather than with every conversation change.
  useEffect(
    () => () => {
      usageStore.dispose();
      agentDirectory.dispose();
    },
    [usageStore, agentDirectory],
  );

  const reading: ContextReading = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.get(),
  );

  const usage = useSyncExternalStore(
    (listener) => usageStore.subscribe(listener),
    () => usageStore.get(),
  );

  /**
   * Whether this tab was opened for a conversation it can name.
   *
   * A tray click with no conversation the window can vouch for opens a tab that
   * names none, and the page then draws the agent-scoped cost alone rather than a
   * sentence about a conversation nobody selected. A tab that resolves a
   * conversation keeps that conversation's own empty sentence.
   */
  const conversation: ContextConversation = scope.conversationId === null ? "none" : "named";

  /**
   * The reading this page may draw.
   *
   * With no conversation the store has nothing to watch and publishes
   * "unavailable", which would tell the reader this shell supplies no context
   * figures at all - false, and it would also hide the cost the tab can state. The
   * honest arm is the empty one: there is no conversation whose figures to report,
   * which is exactly what the page's conversation-less state says.
   */
  const drawableReading: ContextReading = conversation === "none" ? { status: "empty" } : reading;

  const value = useMemo<ContextPageInjection>(
    () => ({
      reading: drawableReading,
      usage,
      conversation,
      compaction,
      retry: () => {
        // One retry for both sections: the page has one button per error block,
        // and the usage read is the other question this page asks. A retry that
        // only re-read the context would leave a failed usage sentence on screen
        // with a button that does nothing for it.
        store.retry();
        usageStore.retry();
      },
    }),
    [compaction, conversation, drawableReading, usage, store, usageStore],
  );

  return <ContextPageProvider value={value}>{props.children}</ContextPageProvider>;
}

/**
 * Registration for the shared context page, placed in the desktop's main area.
 *
 * The id, title, icon and instance rule are the shared definition's: they are the
 * page's identity, and a desktop copy that restated them would be a second
 * definition. Only the placement is this host's to state, because a page never
 * knows which container draws it. The one exception is the pair: this shell is
 * where two agents' panes can both be open, so the desktop definition adds the
 * owner to the one id that two agents share -- see {@link desktopContextInstanceKey}
 * -- and the shared rule still names the tab for every conversation the engine
 * allocates once.
 */
export const desktopContextPage: DockPageDefinition = {
  ...sharedContextPage,
  // The shared page declares its own params, while the frame registry's default is
  // an open record. The boundary above reads the one params key the page declares;
  // the cast states that instead of widening the shared page's signed contract.
  component: sharedContextPage.component as DockPageDefinition["component"],
  instanceKey: desktopContextInstanceKey,
  zone: "main",
  minWidth: 480,
};
