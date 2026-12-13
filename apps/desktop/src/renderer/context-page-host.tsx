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
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";

import {
  CONTEXT_PENDING_HIDDEN,
  CONTEXT_QUOTA_HIDDEN,
  ContextPageProvider,
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  contextInstanceKey,
  contextPage as sharedContextPage,
  pendingStateOf,
  quotaStateOfFailure,
  readPendingState,
  readQuotaState,
  useFrameHost,
  type ContextCompactionEntry,
  type ContextConversation,
  type ContextPageInjection,
  type ContextPendingReply,
  type ContextPendingReport,
  type ContextPendingState,
  type ContextQuotaState,
  type ContextReading,
  type ConversationTransport,
  type DockPageDefinition,
  type FramePageScopeProps,
} from "@haruyuki/ui";

import type { LayoutDoc, LayoutNode, LayoutPanel, LayoutTab } from "@haruyuki/protocol";

import { CONTEXT_PENDING_CHANNEL } from "../shared/channels/context-pending.js";
import { QUOTA_CHANNELS } from "../shared/channels/quota.js";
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

/** The one bridge verb the two injected sections use, so a test can pass a fake. */
export interface ContextSectionsBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The pending-prefix answer, narrowed off the channel.
 *
 * The main process answers in the transport's own three arms; this reads them
 * back with the same exactness the page applies to everything that crossed a
 * process boundary. A report is handed over unvalidated here because the page's
 * own boundary reader validates it one step later - one reader, one rule, rather
 * than a second copy of the report's shape in this file.
 *
 * @param raw the IPC answer, untrusted
 * @returns the reply, or `null` when it is not one this build wrote
 */
export function pendingReplyOf(raw: unknown): ContextPendingReply | null {
  const record = recordOf(raw);

  if (record === null) return null;

  switch (record["kind"]) {
    case "no-answer": {
      const reason = record["reason"];

      return typeof reason === "string" && reason !== "" ? { kind: "no-answer", reason } : null;
    }
    case "refused": {
      const reason = record["reason"];

      return typeof reason === "string" && reason !== ""
        ? { kind: "refused", reason, unsupported: record["unsupported"] === true }
        : null;
    }
    case "report": {
      const report = recordOf(record["report"]);

      return report === null
        ? null
        : { kind: "report", report: report as unknown as ContextPendingReport };
    }
    default:
      return null;
  }
}

/**
 * The quota state one channel answer stands for.
 *
 * The reading arm is re-narrowed by the page's boundary reader, so a payload this
 * build cannot draw hides the section instead of printing a half-read figure. A
 * classified failure goes through the page's own four-state mapping, which is why
 * this file never decides what "not connected" means; an answer that names
 * neither is treated as no route at all.
 *
 * @param raw the IPC answer, untrusted
 * @returns the section state to draw
 */
export function quotaStateOfReply(raw: unknown): ContextQuotaState {
  const record = recordOf(raw);

  if (record === null) return CONTEXT_QUOTA_HIDDEN;

  if (record["ok"] === true) {
    return readQuotaState({ status: "ready", reading: record["reading"] }) ?? CONTEXT_QUOTA_HIDDEN;
  }

  if (record["kind"] !== "failure") return CONTEXT_QUOTA_HIDDEN;

  const failure = recordOf(record["failure"]);
  const code = failure?.["code"];
  const message = failure?.["message"];

  if (typeof code !== "string" || code === "" || typeof message !== "string") {
    return CONTEXT_QUOTA_HIDDEN;
  }

  return readQuotaState(quotaStateOfFailure({ code, message })) ?? CONTEXT_QUOTA_HIDDEN;
}

/**
 * The transport a context tab asks its pending question through.
 *
 * The conversation page's transport is mounted by the pane the page belongs to,
 * and a context tab is drawn in a pane of its own, so this boundary supplies the
 * one verb it needs: the page's `contextPending.ask`, backed by the same channel
 * and the same pair rule the conversation transport uses. Everything else stays
 * the refusing value, because the context page sends nothing.
 *
 * A missing owner is no transport at all: the report mixes one conversation's
 * frozen prefix with its agent's memory repository, and half a pair is not a
 * question this shell may put to the engine.
 *
 * @param bridge the preload surface, or `null` before it loaded
 * @param agentId the agent that owns the conversation this tab reads, or `null`
 * @returns the transport, or `null` when this tab may not ask
 */
export function pendingTransportOf(
  bridge: ContextSectionsBridge | null,
  agentId: string | null,
): ConversationTransport | null {
  if (bridge === null || agentId === null) return null;

  const owner = agentId;

  return {
    ...UNAVAILABLE_TRANSPORT,
    contextPending: {
      ask: async (id: string) => {
        const raw = await bridge.invoke(CONTEXT_PENDING_CHANNEL, {
          conversationId: id,
          agentId: owner,
        });

        return (
          pendingReplyOf(raw) ?? {
            kind: "no-answer",
            reason: "the pending report's answer could not be read",
          }
        );
      },
    },
  };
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

  const bridge = shellBridge ?? null;

  /**
   * The plan quota's state.
   *
   * One read when the page mounts, and one more only when the reader presses the
   * page's retry. The account is the window's rather than a conversation's, so a
   * conversation switch does not re-ask: the figure on screen still belongs to
   * the same account. An answer this build cannot read leaves the section hidden
   * instead of printing a number nothing measured.
   */
  const [quota, setQuota] = useState<ContextQuotaState>(CONTEXT_QUOTA_HIDDEN);
  const quotaAlive = useRef(true);

  const readQuota = useCallback(
    (forceRefresh: boolean): void => {
      if (bridge === null) {
        setQuota(CONTEXT_QUOTA_HIDDEN);
        return;
      }

      setQuota({ status: "loading" });

      void bridge.invoke(QUOTA_CHANNELS.read, { forceRefresh }).then(
        (raw: unknown) => {
          if (!quotaAlive.current) return;

          setQuota(quotaStateOfReply(raw));
        },
        (thrown: unknown) => {
          if (!quotaAlive.current) return;

          setQuota({
            status: "error",
            detail: thrown instanceof Error ? thrown.message : String(thrown),
          });
        },
      );
    },
    [bridge],
  );

  useEffect(() => {
    quotaAlive.current = true;
    readQuota(false);

    return () => {
      quotaAlive.current = false;
    };
  }, [readQuota]);

  /**
   * The registered-but-unapplied report.
   *
   * `retryNonce` is the page's retry made observable to the effect below, and
   * every ask is fenced by the pair it was made for: an answer that arrives after
   * the tab moved to another conversation is dropped rather than drawn under the
   * conversation now on screen.
   */
  const [pending, setPending] = useState<ContextPendingState>(CONTEXT_PENDING_HIDDEN);
  const [retryNonce, setRetryNonce] = useState(0);
  const pendingTransport = useMemo(
    () => pendingTransportOf(bridge, scope.agentId),
    [bridge, scope.agentId],
  );

  useEffect(() => {
    const ask = pendingTransport?.contextPending;

    if (ask === undefined || conversationId === null) {
      setPending(CONTEXT_PENDING_HIDDEN);
      return;
    }

    let current = true;

    setPending({ status: "loading" });

    void ask.ask(conversationId).then(
      (reply) => {
        if (!current) return;

        setPending(readPendingState(pendingStateOf(reply)) ?? CONTEXT_PENDING_HIDDEN);
      },
      (thrown: unknown) => {
        if (!current) return;

        setPending({
          status: "unanswered",
          detail: thrown instanceof Error ? thrown.message : String(thrown),
        });
      },
    );

    return () => {
      current = false;
    };
  }, [conversationId, pendingTransport, retryNonce]);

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

  // The aggregate is per agent. A pinned tab can use its conversation to prove
  // that agent's identity when the shell's boot pair names somebody else.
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
    usageStore.watch(usageAgentId, {
      tabId: `${props.instanceId}:usage`,
      conversationId: conversationId ?? IMPLICIT_CONVERSATION_ID,
    });

    return () => {
      usageStore.unwatch();
    };
  }, [usageAgentId, usageStore, props.instanceId, conversationId]);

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

  const value = useMemo<ContextPageInjection>(
    () => ({
      // The store's own reading, unrewritten. With no conversation it publishes
      // "unavailable" because nothing was asked, and the page reads that together
      // with `conversation` to tell "this window is not bound" from "this shell
      // cannot read" -- the two facts the override used to merge into "empty".
      reading,
      usage,
      quota,
      pending,
      conversation,
      compaction,
      retry: () => {
        // One retry for all four questions: the page has one button per error
        // block, and a retry that re-read only some of them would leave a failed
        // sentence on screen with a button that does nothing for it.
        store.retry();
        usageStore.retry();
        readQuota(true);
        setRetryNonce((nonce) => nonce + 1);
      },
    }),
    [compaction, conversation, pending, quota, reading, usage, store, usageStore, readQuota],
  );

  // The page reads its pending question through the transport context, exactly as
  // a conversation page reads its own; this boundary mounts the one verb the
  // context page needs so the two surfaces ask the engine the same way.
  const page =
    pendingTransport === null ? (
      <ContextPageProvider value={value}>{props.children}</ContextPageProvider>
    ) : (
      <ConversationTransportProvider value={pendingTransport}>
        <ContextPageProvider value={value}>{props.children}</ContextPageProvider>
      </ConversationTransportProvider>
    );

  return page;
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
