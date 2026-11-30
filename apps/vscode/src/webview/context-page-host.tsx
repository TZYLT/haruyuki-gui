/**
 * The context page's webview half: the live reading, its usage section, and the
 * provider the shared page reads.
 *
 * Why a boundary rather than a prop on the page host
 *   The figures arrive from a subscription, and the subscription is scoped by the
 *   conversation this document is showing. Both facts belong to the document's
 *   lifetime, not to one page instance: a panel draws one page, but the reading
 *   it draws is one conversation's, and that conversation arrives as a message
 *   after the first render. The shared page therefore reads its injection from a
 *   context, and this boundary is what mounts one per document.
 *
 * Why the subscription has its own instance id
 *   The core keeps one subscription per instance id, and this document already
 *   has several -- the tab's figures, the agent's approvals, the conversation's
 *   queue. Re-using one of those would make two readers replace each other's
 *   entries, and the panel would lose whichever answer it asked for second.
 *
 * Why the reading comes from the shared session store
 *   Every `session.view` frame this document receives is applied by
 *   `./session-views.js`, which already owns the revision guard, the namespace
 *   and the teardown. A second frame reader for one selector would be a second
 *   place the envelope is parsed; the store grows one selector instead.
 *
 * Why the states are the page's own
 *   This shell can tell four of the page's five states apart -- no subscription
 *   yet, an engine that answered "nothing reported", an unreadable or refused
 *   answer, and a real reading -- and it hands the page exactly that. In
 *   particular a failed run is never collapsed into the empty state, because
 *   "we could not ask" is not "the engine said nothing".
 *
 * Why the same reading also feeds the conversation page's chip
 *   The panel draws one page, and the conversation page's title band shows the
 *   same question this page answers: how full the conversation on screen is. The
 *   chip therefore reads the frame's seam, published here over the store this
 *   boundary already subscribed -- one subscription, one answer, two drawings --
 *   rather than starting a subscription of its own that could disagree with this
 *   page about the figure.
 *
 * Why the usage section is real
 *   The panel used to hand this page `hidden`: the engine's usage aggregate had
 *   a reader, but no path carried its answer into a webview. That path exists
 *   now. The page link forwards the document's usage request to the core child,
 *   whose session store holds the aggregate in its three arms, and the answer
 *   comes back as a control frame this document narrows with the same shared
 *   reader and presentation the desktop uses. The section therefore draws the
 *   agent's reading, its failure, or the page's "no reading" arm -- never a zero,
 *   and never a hidden section for a capability this build has.
 *
 * Why the usage reading is refreshed on a turn's edge
 *   The store holds a reading; it does not poll. A turn ending is the first
 *   moment the ledger roll-up can have moved, and the panel sees that edge in
 *   the tab-activity answer it already subscribes to. Re-reading there is what
 *   keeps an open page from drawing the previous turn's total.
 *
 * Why the compaction entry is absent
 *   The delivered panel belongs to the conversation page, and opening it means
 *   asking the host for that page with the request in its params. This webview
 *   draws one page per editor panel: the open verb is created in `main.tsx` and
 *   handed to `PageHost` for the page it draws, while the context reading host is
 *   mounted above that page host and receives no such verb. Passing the verb
 *   through `main.tsx` is its own link; until then an entry here would lead
 *   nowhere.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  ContextPageProvider,
  FrameContextViewProvider,
  type ContextPageInjection,
  type FrameContextViewChannel,
} from "@haruyuki/ui";

import type { SessionViewsStore } from "./session-views.js";
import type { PanelUsageStore } from "./usage-view.js";

/**
 * The instance id the context subscription belongs to.
 *
 * Its own id, not the page's, for the same reason the queue and approval
 * boundaries have theirs: one instance is one subscription in the core.
 */
export const CONTEXT_READING_INSTANCE_ID = "panel-context-reading";

/** Props of {@link PanelContextReadingHost}. */
export interface PanelContextReadingHostProps {
  /** The document's store, the one place every pushed view is applied. */
  readonly views: SessionViewsStore;
  /**
   * The conversation whose pressure this panel reports, or `null` before the host
   * has named one.
   */
  readonly conversationId: string | null;
  /** The agent whose cumulative usage the page draws, or `null` before one is known. */
  readonly agentId: string | null;
  /** The usage reading store this document owns for its lifetime. */
  readonly usage: PanelUsageStore;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Provide the conversation's context reading to the page below.
 *
 * @param props the store, the conversation and the subtree
 * @returns the provider element
 */
export function PanelContextReadingHost(props: PanelContextReadingHostProps): ReactElement {
  const { views, conversationId, agentId, usage: usageStore } = props;

  useEffect(() => {
    // A subscription naming no conversation would be refused by the core as bad
    // params, so nothing is asked until the identity arrives. The boundary still
    // renders, so the document is mounted once rather than remounted when it
    // lands.
    if (conversationId === null) return;

    views.watchContext(CONTEXT_READING_INSTANCE_ID, conversationId);

    // Released on unmount and on a conversation change: the core replaces an
    // instance's entry only when it is re-subscribed, so a subscription left open
    // would keep pushing another conversation's figures at a page that moved on.
    return () => {
      views.unwatchContext(CONTEXT_READING_INSTANCE_ID);
    };
  }, [conversationId, views]);

  const reading = useSyncExternalStore(views.subscribe, () => views.getSnapshot().context);

  // The same store's tab activity, read for one edge: a turn ending (streaming
  // going false) is when the aggregate below can have moved.
  const streaming = useSyncExternalStore(
    views.subscribe,
    () => views.getSnapshot().tabActivity?.streaming ?? false,
  );

  const wasStreaming = useRef(false);

  useEffect(() => {
    if (wasStreaming.current && !streaming) usageStore.refresh();

    wasStreaming.current = streaming;
  }, [streaming, usageStore]);

  // Following the agent is the whole ask: the store requests the held state when
  // it is named and releases it when the page no longer has one.
  useEffect(() => {
    usageStore.watch(agentId);

    return () => {
      usageStore.watch(null);
    };
  }, [agentId, usageStore]);

  const usageReading = useSyncExternalStore(usageStore.subscribe, usageStore.get);

  /**
   * The same reading, in the one shape a chip can draw.
   *
   * The page tells five states apart and only `ready` has a figure, so the chip's
   * seam narrows everything else to `null`. It reads the store rather than the
   * `reading` above on purpose: one subscription answers both drawings, and a
   * second reading of the same answer would be the drift this host exists to
   * prevent.
   */
  const contextView = useMemo<FrameContextViewChannel>(
    () => ({
      get: () => {
        const held = views.getSnapshot().context;

        return held.status === "ready" ? held.view : null;
      },
      subscribe: (listener) => views.subscribe(listener),
    }),
    [views],
  );

  const value = useMemo<ContextPageInjection>(
    () => ({
      reading,
      usage: usageReading,
      compaction: null,
      // The page offers a retry only when the host has a verb to repeat. It has
      // one for a failed run, and it is the same re-subscribe the core's table
      // replaces in place. The usage read is the other question this page asks,
      // so the same button re-asks it rather than leaving a failed usage
      // sentence with a button that does nothing for it.
      retry: () => {
        views.retryContext(CONTEXT_READING_INSTANCE_ID);
        usageStore.refresh();
      },
    }),
    [reading, usageReading, views, usageStore],
  );

  return (
    <FrameContextViewProvider value={contextView}>
      <ContextPageProvider value={value}>{props.children}</ContextPageProvider>
    </FrameContextViewProvider>
  );
}
