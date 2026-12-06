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
 * Why the target is a pair, not a conversation id
 *   Every agent calls its primary conversation `default`, so two agents' primary
 *   conversations are two conversations under one string. The subscription
 *   therefore carries both halves and the store drops an answer naming another
 *   owner; the params an opener writes name both halves, and this host judges
 *   whether it may ask at all: a named id names its own owner, while an implicit
 *   id may be asked about only when the params and the document agree on the
 *   agent. The usage section follows the target's agent, and a rebind is a new
 *   target even when the id did not move - the subscription is re-opened so a late
 *   answer for the previous owner cannot stand while the new one is asked.
 *
 * Why the compaction entry is offered
 *   The delivered panel is the conversation page's own state, so opening it means
 *   asking the host for that page with the request in its params. This document
 *   has that verb -- `main.tsx` creates it and hands it to the page host -- and
 *   passes it here as well, so the entry names the pair of the conversation this
 *   tab shows: the pinned one when the params name it, the window's own pair
 *   otherwise. A tab pinned to a conversation whose owner this document cannot
 *   name is offered no entry, because the opened page would bind to the window's
 *   pair and the preview would promise the wrong conversation.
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
  type ContextCompactionEntry,
  type ContextConversation,
  type ContextPageInjection,
  type FrameContextViewChannel,
} from "@haruyuki/ui";

import { CONTEXT_EMPTY, IMPLICIT_CONVERSATION_ID } from "./context-reading.js";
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
  /**
   * The params the host filled this document with.
   *
   * Read for the two facts the live identity cannot supply: whether this tab pins
   * a conversation of its own, and which agent it names beside it. A pinned tab
   * reads that pair even before the link has published its own, because the
   * subscription carries the conversation id and the usage read carries the
   * agent.
   */
  readonly params?: Readonly<Record<string, unknown>>;
  /**
   * The page contract's open verb, when the document has one.
   *
   * The compaction entry is a navigation, not an action: the panel that compacts
   * is the conversation page's own state, so this host can only ask the host for
   * it. Absent means no entry is offered.
   */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * The conversation a context document pins, or `null` when it follows the window.
 *
 * The page contract says an opener that names its own conversation leaves
 * `followsWindow` unset and pins it; the same reading is what the shared page
 * does, and the two must not disagree about which conversation a tab is about.
 *
 * @param params the document's params
 * @returns the pinned conversation id, or `null`
 */
function pinnedConversationOf(params: Readonly<Record<string, unknown>>): string | null {
  const named = params["conversationId"];

  return typeof named === "string" && named !== "" ? named : null;
}

/**
 * The agent a context document's params name, or `null` when they name none.
 *
 * The opener writes the pair it opened the page for, so this is the owner half of
 * the target rather than a guess: a workspace row names the agent beside the
 * conversation it points at.
 *
 * @param params the document's params
 * @returns the pinned agent id, or `null`
 */
function pinnedAgentOf(params: Readonly<Record<string, unknown>>): string | null {
  const named = params["agentId"];

  return typeof named === "string" && named !== "" ? named : null;
}

/**
 * Provide the conversation's context reading to the page below.
 *
 * @param props the store, the conversation and the subtree
 * @returns the provider element
 */
export function PanelContextReadingHost(props: PanelContextReadingHostProps): ReactElement {
  const { views, conversationId, agentId, usage: usageStore } = props;
  const params = props.params ?? {};
  const pinned = pinnedConversationOf(params);
  const pinnedAgentId = pinnedAgentOf(params);

  /**
   * The conversation this page reports on.
   *
   * A pinned tab reports on the conversation it names, even before the link has
   * published a pair: the subscription carries the id and the core resolves the
   * owner from its own store. Without this a tab pinned to one conversation would
   * draw the window's figures until the identity happened to agree with it.
   */
  const shownConversationId = pinned ?? conversationId;

  /**
   * The agent this tab's target names.
   *
   * The params are the opener's own statement of the pair it wants: the workspace
   * row that opened this page names the agent beside the conversation. When they
   * name no agent, the document's live pair is the answer only for the
   * conversation it is actually serving; a conversation pinned from elsewhere has
   * no owner this document can name, so it stays `null` rather than borrowing the
   * window's agent.
   */
  const targetAgentId =
    pinnedAgentId ?? (pinned !== null && pinned !== conversationId ? null : agentId);

  /**
   * Whether a pressure answer can be attributed to this target.
   *
   * A named conversation id is allocated once per home, so the id itself names
   * one owner. The implicit id is the exception: every agent calls its primary
   * conversation `default`, so two agents' `default` are two conversations under
   * one string and an answer about it names no owner on its own.
   *
   * A tab that follows the window is answered by that window's own pair -- the
   * document is that pair, and the reading was asked for the conversation it is
   * serving -- so its implicit conversation is attributable while an agent is
   * known. A tab that pins the id needs the params and the document to name the
   * same agent; a pin that names no agent could belong to either one.
   *
   * When the proof is absent the page draws its own "no figures" arm instead of a
   * reading that may belong to a stranger; without it, one agent's token count
   * would sit under another agent's conversation and look exactly like a correct
   * one.
   */
  const attributable =
    shownConversationId !== IMPLICIT_CONVERSATION_ID ||
    (pinned === null && agentId !== null) ||
    (pinnedAgentId !== null && agentId !== null && pinnedAgentId === agentId);

  /**
   * The agent this tab may draw an aggregate for.
   *
   * The section is the agent's, not the conversation's, so it follows the target's
   * agent even when the pressure reading cannot be attributed: the params still
   * say which agent's ledger this tab is for. A target that names no agent hides
   * the section rather than borrowing the window's, and the read-back in the usage
   * store refuses an answer whose own state names somebody else.
   */
  const usageAgentId = targetAgentId;

  useEffect(() => {
    // A subscription naming no conversation would be refused by the core as bad
    // params, so nothing is asked until one is known. The boundary still renders,
    // so the document is mounted once rather than remounted when it lands.
    //
    // An unattributable target is not asked about: the answer would name only the
    // shared id, so there would be no way to tell which agent's figures arrived.
    if (shownConversationId === null || !attributable) return;

    // The pair travels with the subscription: every agent calls its primary
    // conversation `default`, and an answer that names another owner is dropped by
    // the store. A target that names no agent asks by the id alone, which the core
    // answers only where the row proves one owner - a named conversation id.
    if (targetAgentId === null) {
      views.watchContext(CONTEXT_READING_INSTANCE_ID, shownConversationId);
    } else {
      views.watchContext(CONTEXT_READING_INSTANCE_ID, shownConversationId, targetAgentId);
    }

    // Released on unmount and on a conversation or owner change: the core
    // replaces an instance's entry only when it is re-subscribed, so a
    // subscription left open would keep pushing another target's figures at a
    // page that moved on. A rebind that keeps the conversation id but changes its
    // owner is a different target, which is why `targetAgentId` is a dependency.
    return () => {
      views.unwatchContext(CONTEXT_READING_INSTANCE_ID);
    };
  }, [attributable, shownConversationId, targetAgentId, views]);

  const reading = useSyncExternalStore(views.subscribe, () => views.getSnapshot().context);

  /**
   * The reading this page may draw.
   *
   * A held reading can outlive the target it was read for: the store keeps the
   * last answer while a new subscription is in flight, and a rebind to another
   * agent's `default` reuses the same conversation id. Handing the held value to
   * the page in that state would draw a figure this target cannot claim.
   */
  const drawableReading = attributable ? reading : CONTEXT_EMPTY;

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
    usageStore.watch(usageAgentId);

    return () => {
      usageStore.watch(null);
    };
  }, [usageAgentId, usageStore]);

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

        // An unattributable target has no figure to put in a chip either: the
        // held reading may be the previous owner's, and the chip speaks for the
        // conversation on screen.
        return attributable && held.status === "ready" ? held.view : null;
      },
      subscribe: (listener) => views.subscribe(listener),
    }),
    [attributable, views],
  );

  /**
   * The compaction entry this tab may offer, or `null`.
   *
   * The delivered panel is the conversation page's own state, so the entry opens
   * that page with the request in its params and the page asks its own engine for
   * the preview. The request names the pair this tab shows: the one its params
   * pin, the document's own pair otherwise. A tab with no owner this document can
   * name is offered no entry, because the opened page would bind to the window's
   * pair and the preview would promise the wrong conversation.
   */
  const compaction = useMemo<ContextCompactionEntry | null>(() => {
    const openPage = props.openPage;

    if (openPage === undefined || shownConversationId === null || targetAgentId === null) {
      return null;
    }

    return {
      open: () =>
        openPage("conversation", {
          conversationId: shownConversationId,
          agentId: targetAgentId,
          followsWindow: pinned === null,
          compaction: "preview",
        }),
    };
  }, [props.openPage, pinned, shownConversationId, targetAgentId]);

  /**
   * Whether this tab was opened for a conversation it can name.
   *
   * The two arms are not "did a reading arrive" but "does this tab have a target":
   * a tab the row opened without a trusted conversation names none, and the page
   * then draws the agent-scoped cost alone instead of a sentence about a
   * conversation that does not exist. A pinned tab keeps its conversation's own
   * empty sentence even when the host has a cost figure to offer.
   */
  const conversation: ContextConversation = shownConversationId === null ? "none" : "named";

  const value = useMemo<ContextPageInjection>(
    () => ({
      reading: drawableReading,
      usage: usageReading,
      conversation,
      compaction,
      // The page offers a retry only when the host has a verb to repeat. It has
      // one for a failed run, and it is the same re-subscribe the core's table
      // replaces in place. The usage read is the other question this page asks,
      // so the same button re-asks it rather than leaving a failed usage
      // sentence with a button that does nothing for it.
      retry: () => {
        if (attributable) views.retryContext(CONTEXT_READING_INSTANCE_ID);

        usageStore.refresh();
      },
    }),
    [attributable, compaction, conversation, drawableReading, usageReading, views, usageStore],
  );

  return (
    <FrameContextViewProvider value={contextView}>
      <ContextPageProvider value={value}>{props.children}</ContextPageProvider>
    </FrameContextViewProvider>
  );
}
