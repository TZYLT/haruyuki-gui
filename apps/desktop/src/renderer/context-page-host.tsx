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
 * Why the usage section is hidden
 *   Two facts block it, and either alone would make a number a lie. The engine's
 *   usage aggregate is read per agent, while this page is per conversation: an
 *   agent's running total shown on one conversation's page would be a correct
 *   figure in the wrong place. And the reading is held by the main process with
 *   no channel carrying it into this renderer. The shared page's contract spells
 *   that state as `hidden`: the section is not drawn at all, because a zero would
 *   be a measurement nobody made and a "coming soon" line would be a promise this
 *   build cannot keep.
 *
 *   When both are resolved, the total to hand over is
 *   `prompt + cachedInput + cacheWrite + completion` -- the sum the engine's own
 *   context figure agrees with. `reasoning` is not added: it is already part of
 *   `completion`, and adding it would count those tokens twice. The page requires
 *   exactly one number, so the choice belongs here rather than in the page.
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
  const conversationId = pinnedConversationOf(props.params) ?? fallback?.conversationId ?? null;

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

  const reading: ContextReading = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.get(),
  );

  const value = useMemo<ContextPageInjection>(
    () => ({
      reading,
      usage: { status: "hidden" },
      compaction: null,
      retry: () => {
        store.retry();
      },
    }),
    [reading, store],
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
