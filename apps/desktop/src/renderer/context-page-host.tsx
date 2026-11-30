/**
 * The context page's desktop half: the per-tab reading, its subscription, and the
 * usage entry this build cannot fill yet.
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
 * Why the usage section follows the window's agent
 *   The engine's usage aggregate is per agent, not per conversation, so the
 *   figure this page draws is the agent's cumulative usage. The page contract
 *   has no grain row of its own; the meaning lives in `usage-presentation.ts`,
 *   and the copy keys it names are the locale owner's. A tab that pins a
 *   conversation belonging to an agent this window is not showing cannot name
 *   that agent from the page params, so the section stays hidden rather than
 *   drawing the window agent's total under the pinned conversation.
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
 *   The same rule hides the compaction entry: the delivered panel belongs to the
 *   conversation page, and this shell has no verb that opens it for a context
 *   tab, so an entry here would lead nowhere.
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
  contextPage as sharedContextPage,
  type ContextPageInjection,
  type ContextReading,
  type DockPageDefinition,
  type FramePageScopeProps,
} from "@haruyuki/ui";

import { boot, shellBridge } from "./boot.js";
import { createContextViewStore } from "./context-view.js";
import { reportDiagnostic } from "./diagnostics.js";
import { createUsageViewStore } from "./usage-view.js";
import {
  runtimeConversationIdentity,
  subscribeConversationFrames,
  subscribeRuntimeConversation,
} from "./stores.js";

/**
 * The id of a conversation this instance pins, or `null` when it follows the
 * window.
 *
 * @param params the instance's persisted params
 * @returns the pinned conversation id, or `null`
 */
function pinnedConversationOf(params: Readonly<Record<string, unknown>>): string | null {
  const named = params["conversationId"];

  return typeof named === "string" && named !== "" ? named : null;
}

/**
 * The agent whose cumulative usage this tab may draw, or `null`.
 *
 * A tab that pins a conversation belonging to another agent has no agent id in
 * its params, so there is nothing honest to ask about; hiding the section is the
 * only arm that does not put one agent's total under another's conversation.
 *
 * @param pair the pair the window shows, or `null` before one is resolved
 * @param params the tab's own params
 * @returns the agent to ask about, or `null`
 */
function usageAgentOf(
  pair: { readonly agentId: string; readonly conversationId: string } | null,
  params: Readonly<Record<string, unknown>>,
): string | null {
  if (pair === null) return null;

  const pinned = pinnedConversationOf(params);

  if (pinned === null || pinned === pair.conversationId) return pair.agentId;

  const explicit = params["agentId"];

  return typeof explicit === "string" && explicit !== "" ? explicit : null;
}

/**
 * Provide one context page instance with its reading.
 *
 * @param props the frame's page-scope props and the page subtree
 * @returns the provider-wrapped page
 */
export function ContextPageBoundary(props: FramePageScopeProps): ReactElement {
  const [store] = useState(() =>
    createContextViewStore({
      bridge: shellBridge ?? null,
      instanceId: `${props.instanceId}:context`,
      log: reportDiagnostic,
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

  // Every frame the control channel answers with is offered to every reader; the
  // store keeps the ones that are its own selector.
  useLayoutEffect(() => subscribeConversationFrames((payload) => store.receive(payload)), [store]);

  const live = useSyncExternalStore(
    subscribeRuntimeConversation,
    () => runtimeConversationIdentity,
  );

  // The same resolution the conversation pages use: the status channel's answer
  // once one has arrived, the boot URL's before that.
  const fallback = live === undefined ? boot.identity : live;
  const pinned = pinnedConversationOf(props.params);
  const conversationId = pinned ?? fallback?.conversationId ?? null;

  /**
   * The agent whose cumulative usage this tab may draw; see {@link usageAgentOf}.
   */
  const usageAgentId = usageAgentOf(fallback, props.params);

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

  // The push subscription lives as long as the tab, so it is released on its own
  // effect rather than with every agent change.
  useEffect(
    () => () => {
      usageStore.dispose();
    },
    [usageStore],
  );

  const reading: ContextReading = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.get(),
  );

  const usage = useSyncExternalStore(
    (listener) => usageStore.subscribe(listener),
    () => usageStore.get(),
  );

  const value = useMemo<ContextPageInjection>(
    () => ({
      reading,
      usage,
      compaction: null,
      retry: () => {
        // One retry for both sections: the page has one button per error block,
        // and the usage read is the other question this page asks. A retry that
        // only re-read the context would leave a failed usage sentence on screen
        // with a button that does nothing for it.
        store.retry();
        usageStore.retry();
      },
    }),
    [reading, usage, store, usageStore],
  );

  return <ContextPageProvider value={value}>{props.children}</ContextPageProvider>;
}

/**
 * Registration for the shared context page, placed in the desktop's main area.
 *
 * The id, title, icon and instance rule are the shared definition's: they are the
 * page's identity, and a desktop copy that restated them would be a second
 * definition. Only the placement is this host's to state, because a page never
 * knows which container draws it.
 */
export const desktopContextPage: DockPageDefinition = {
  ...sharedContextPage,
  // The shared page declares its own params, while the frame registry's default is
  // an open record. The boundary above reads the one params key the page declares;
  // the cast states that instead of widening the shared page's signed contract.
  component: sharedContextPage.component as DockPageDefinition["component"],
  zone: "main",
  minWidth: 480,
};
