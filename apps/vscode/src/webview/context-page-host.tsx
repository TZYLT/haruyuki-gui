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
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  CONTEXT_MEMFS_HIDDEN,
  CONTEXT_PENDING_HIDDEN,
  CONTEXT_QUOTA_HIDDEN,
  ContextPageProvider,
  FrameContextViewProvider,
  pendingStateOf,
  quotaStateOfFailure,
  readMemfsState,
  readPendingState,
  readQuotaState,
  useConversationTransport,
  type ContextCompactionEntry,
  type ContextConversation,
  type ContextMemfsState,
  type ContextPageInjection,
  type ContextPendingReport,
  type ContextPendingState,
  type ContextQuotaState,
  type FrameContextViewChannel,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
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
   * The page this document shows.
   *
   * The two host-answered reads belong to the context page alone, and this host
   * is mounted around every page a document may draw. The id is what keeps a
   * conversation panel from asking the engine questions nobody on screen asked;
   * absent means "this build does not say", and the section stays hidden rather
   * than guessing that every document is the context page.
   */
  readonly pageId?: string;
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

/* ------------------------------------------------------------------------- */
/* The two reads the extension host answers for this page                     */
/* ------------------------------------------------------------------------- */

/** The kind this document posts to ask the account's plan usage. */
export const CONTEXT_QUOTA_REQUEST_KIND = "context.quota.request";

/** The kind the extension host answers a quota ask under. */
export const CONTEXT_QUOTA_RESULT_KIND = "context.quota.result";

/** The kind this document posts to ask the agent's memory statistics. */
export const CONTEXT_MEMFS_REQUEST_KIND = "context.memfs.request";

/** The kind the extension host answers a memory-statistics ask under. */
export const CONTEXT_MEMFS_RESULT_KIND = "context.memfs.result";

/**
 * How long this document waits for one of those answers.
 *
 * The host answers every request it can read, and a panel that closed has no
 * document left to draw a timeout in. The budget exists for the paths the host
 * cannot answer at all - a message lost in a reload, a host built before this
 * family existed - and it settles the page's absence arm rather than leaving a
 * section loading forever.
 */
export const CONTEXT_STATS_REPLY_BUDGET_MS = 30_000;

/** What one reader needs from its document. */
export interface ContextStatsReaderOptions {
  /** The webview's host handle, or `null` outside a panel. */
  readonly api: { postMessage(message: unknown): void } | null;
  /** The kind this document posts. */
  readonly requestKind: string;
  /** The kind the host answers with. */
  readonly resultKind: string;
  /** Override the wait. Production uses {@link CONTEXT_STATS_REPLY_BUDGET_MS}. */
  readonly budgetMs?: number;
}

/** One request/answer reader over the panel's single message channel. */
export interface ContextStatsReader {
  /**
   * Ask one question and wait for the answer that names it.
   *
   * @param payload the request's own fields, beside the kind and id
   * @returns the answer's body, or `null` when nobody answered inside the budget
   */
  ask(payload: Readonly<Record<string, unknown>>): Promise<unknown | null>;
  /** Drop every waiting ask and stop listening. Idempotent. */
  dispose(): void;
}

/** The last number this document gave a stats request. */
let statsRequestSeq = 0;

/** @returns a request id no earlier ask in this document used */
function mintStatsRequestId(): string {
  statsRequestSeq += 1;

  return `context-stats-${String(statsRequestSeq)}`;
}

/**
 * Build one reader over the panel's message channel.
 *
 * The host answers a request under the id it minted; an answer naming any other
 * id is a reply to an ask this document already abandoned, and settling anything
 * with it would paint a previous target's figures under the current one.
 *
 * @param options the host handle and the two message kinds
 * @returns the reader
 */
export function createContextStatsReader(options: ContextStatsReaderOptions): ContextStatsReader {
  interface Waiting {
    settle(answer: unknown | null): void;
    readonly timer: ReturnType<typeof setTimeout>;
  }

  const waiting = new Map<string, Waiting>();
  const replyBudgetMs = options.budgetMs ?? CONTEXT_STATS_REPLY_BUDGET_MS;

  let disposed = false;
  let listening = false;

  /** Settle the ask an answer names, and forget it. */
  function settleOne(requestId: string, answer: unknown): void {
    const ask = waiting.get(requestId);

    if (ask === undefined) return;

    waiting.delete(requestId);
    clearTimeout(ask.timer);
    ask.settle(answer);
  }

  /** The one inbound handler this reader installs. */
  function onMessage(event: MessageEvent): void {
    if (disposed) return;

    const data: unknown = event.data;

    if (typeof data !== "object" || data === null) return;

    const record = data as Record<string, unknown>;

    if (record["kind"] !== options.resultKind) return;

    const requestId = record["requestId"];

    if (typeof requestId !== "string") return;

    // The answer's body is the page's state or the classified reply; a missing
    // body is still an answer to this request and settles it with nothing.
    settleOne(requestId, record["answer"] ?? record["state"] ?? null);
  }

  return {
    ask(payload: Readonly<Record<string, unknown>>): Promise<unknown | null> {
      if (disposed || options.api === null) return Promise.resolve(null);

      if (!listening) {
        globalThis.addEventListener?.("message", onMessage);
        listening = true;
      }

      const requestId = mintStatsRequestId();

      return new Promise<unknown | null>((resolve) => {
        const timer = setTimeout(() => {
          if (!waiting.has(requestId)) return;

          waiting.delete(requestId);
          resolve(null);
        }, replyBudgetMs);

        waiting.set(requestId, { settle: resolve, timer });

        options.api?.postMessage({ kind: options.requestKind, requestId, ...payload });
      });
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      if (listening) {
        globalThis.removeEventListener?.("message", onMessage);
        listening = false;
      }

      for (const ask of waiting.values()) {
        clearTimeout(ask.timer);
        ask.settle(null);
      }

      waiting.clear();
    },
  };
}

/** A plain record, or `null`. */
function answerRecordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The quota state one host answer stands for.
 *
 * The reading arm is re-narrowed by the page's boundary reader, so a payload this
 * build cannot draw leaves the section hidden instead of printing a half-read
 * figure. A classified failure goes through the page's own four-state mapping;
 * an answer that names neither, or none at all, is the absence of a route.
 *
 * @param raw the answer the host posted, untrusted
 * @returns the section state to draw
 */
export function quotaStateOfAnswer(raw: unknown): ContextQuotaState {
  const answer = answerRecordOf(raw);

  if (answer === null) return CONTEXT_QUOTA_HIDDEN;

  if (answer["ok"] === true) {
    return readQuotaState({ status: "ready", reading: answer["reading"] }) ?? CONTEXT_QUOTA_HIDDEN;
  }

  if (answer["kind"] !== "failure") return CONTEXT_QUOTA_HIDDEN;

  const failure = answerRecordOf(answer["failure"]);
  const code = failure?.["code"];
  const message = failure?.["message"];

  if (typeof code !== "string" || code === "" || typeof message !== "string") {
    return CONTEXT_QUOTA_HIDDEN;
  }

  return readQuotaState(quotaStateOfFailure({ code, message })) ?? CONTEXT_QUOTA_HIDDEN;
}

/**
 * The pending-prefix answer, narrowed off the transport.
 *
 * The pending panel is already inside this document's transport, so the answer
 * arrives typed; the report itself is validated by the page's boundary reader one
 * step later, which is where the report's shape is stated once.
 *
 * @param reply the transport's answer
 * @returns the state to draw
 */
export function pendingStateOfAnswer(reply: unknown): ContextPendingState {
  const record = answerRecordOf(reply);

  if (record === null)
    return { status: "unanswered", detail: "The pending report was not answered." };

  const reason = typeof record["reason"] === "string" ? record["reason"] : "";
  const unsupported = record["unsupported"] === true;
  const report = record["report"];

  switch (record["kind"]) {
    case "no-answer":
      return pendingStateOf({
        kind: "no-answer",
        reason: reason === "" ? "The pending report was not answered." : reason,
      });
    case "refused":
      return pendingStateOf({
        kind: "refused",
        reason: reason === "" ? "The engine refused the pending report." : reason,
        unsupported,
      });
    case "report":
      return (
        readPendingState(
          pendingStateOf({ kind: "report", report: report as unknown as ContextPendingReport }),
        ) ?? CONTEXT_PENDING_HIDDEN
      );
    default:
      return { status: "unanswered", detail: "The pending report was not answered." };
  }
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

  /** Whether this document draws the context page the stats belong to. */
  const statsActive = props.pageId === "context";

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

  // The page's two host-answered reads. The handle is resolved once per document
  // (the webview API allows exactly one acquisition), and each reader owns its
  // own message kind and waiting map.
  const statsApi = useMemo(() => webviewApi(), []);
  const quotaReader = useMemo(
    () =>
      createContextStatsReader({
        api: statsApi,
        requestKind: CONTEXT_QUOTA_REQUEST_KIND,
        resultKind: CONTEXT_QUOTA_RESULT_KIND,
      }),
    [statsApi],
  );
  const memfsReader = useMemo(
    () =>
      createContextStatsReader({
        api: statsApi,
        requestKind: CONTEXT_MEMFS_REQUEST_KIND,
        resultKind: CONTEXT_MEMFS_RESULT_KIND,
      }),
    [statsApi],
  );

  useEffect(
    () => () => {
      quotaReader.dispose();
      memfsReader.dispose();
    },
    [quotaReader, memfsReader],
  );

  /**
   * The plan quota's state.
   *
   * One read when the page mounts and one more when the reader asks for a retry.
   * The account is the window's rather than a conversation's, so a rebind does
   * not re-ask. No answer inside the budget leaves the section hidden: a surface
   * that cannot read this must not look like an account using nothing.
   */
  const [quota, setQuota] = useState<ContextQuotaState>(CONTEXT_QUOTA_HIDDEN);
  const quotaAlive = useRef(true);

  const readQuota = useCallback(
    (forceRefresh: boolean): void => {
      if (!statsActive || statsApi === null) {
        setQuota(CONTEXT_QUOTA_HIDDEN);
        return;
      }

      setQuota({ status: "loading" });

      void quotaReader.ask({ forceRefresh }).then(
        (answer) => {
          if (!quotaAlive.current) return;

          setQuota(answer === null ? CONTEXT_QUOTA_HIDDEN : quotaStateOfAnswer(answer));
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
    [quotaReader, statsActive, statsApi],
  );

  useEffect(() => {
    quotaAlive.current = true;
    readQuota(false);

    return () => {
      quotaAlive.current = false;
    };
  }, [readQuota]);

  /**
   * The agent's memory statistics.
   *
   * Read once per target: the store belongs to one agent, so a rebind asks the
   * next agent's store and a late answer for the previous one is dropped by the
   * effect's own fence.
   */
  const [memfs, setMemfs] = useState<ContextMemfsState>(CONTEXT_MEMFS_HIDDEN);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (!statsActive || statsApi === null || targetAgentId === null) {
      setMemfs(CONTEXT_MEMFS_HIDDEN);
      return;
    }

    let current = true;

    setMemfs({ status: "loading" });

    void memfsReader.ask({}).then(
      (answer) => {
        if (!current) return;

        setMemfs(
          answer === null
            ? {
                status: "unavailable",
                reason: "no-route",
                detail: "The host did not answer the memory statistics read.",
              }
            : (readMemfsState(answer) ?? CONTEXT_MEMFS_HIDDEN),
        );
      },
      (thrown: unknown) => {
        if (!current) return;

        setMemfs({
          status: "error",
          detail: thrown instanceof Error ? thrown.message : String(thrown),
        });
      },
    );

    return () => {
      current = false;
    };
  }, [memfsReader, retryNonce, statsActive, statsApi, targetAgentId]);

  /**
   * The registered-but-unapplied report.
   *
   * The question goes through the document's own conversation transport, the same
   * one a conversation page reads, so both surfaces ask the engine the same way.
   * Every ask is fenced by the pair it was made for: an answer that arrives after
   * the tab moved is dropped rather than drawn under the conversation now on
   * screen.
   */
  const transport = useConversationTransport();
  const [pending, setPending] = useState<ContextPendingState>(CONTEXT_PENDING_HIDDEN);

  useEffect(() => {
    const ask = transport.contextPending?.ask;

    if (
      !statsActive ||
      ask === undefined ||
      shownConversationId === null ||
      targetAgentId === null
    ) {
      setPending(CONTEXT_PENDING_HIDDEN);
      return;
    }

    let current = true;

    setPending({ status: "loading" });

    void ask(shownConversationId).then(
      (reply) => {
        if (!current) return;

        setPending(pendingStateOfAnswer(reply));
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
  }, [retryNonce, shownConversationId, statsActive, targetAgentId, transport]);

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
      quota,
      pending,
      memfs,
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
        readQuota(true);
        setRetryNonce((nonce) => nonce + 1);
      },
    }),
    [
      attributable,
      compaction,
      conversation,
      drawableReading,
      memfs,
      pending,
      quota,
      readQuota,
      usageReading,
      views,
      usageStore,
    ],
  );

  return (
    <FrameContextViewProvider value={contextView}>
      <ContextPageProvider value={value}>{props.children}</ContextPageProvider>
    </FrameContextViewProvider>
  );
}
