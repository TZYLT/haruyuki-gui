/**
 * Opening a search result at the exact message it names.
 *
 * ## Why the anchor is a module store and not a page param
 *
 * A conversation tab's params belong to the layout document: they are saved,
 * restored, and compared to decide whether the tab for one conversation is
 * already open. An anchor written there would outlive the request that made it --
 * a window restored tomorrow would jump to a message nobody searched for -- and
 * it would make two opens of one conversation look like two different tabs. The
 * request therefore travels beside the document, in memory, addressed to the one
 * page instance the opener just resolved from the frame's own open verb.
 *
 * ## Why the opener reads the conversation before it opens anything
 *
 * A hit names a message that existed when the engine answered the search. By the
 * time the reader activates it, a deletion or a compaction may have removed it,
 * and the conversation page would then open at its newest page with nothing
 * marked -- which reads exactly like a message the reader failed to find. The
 * opener therefore walks the conversation's message pages first and only opens
 * the pane once the message is proven to be in it. A message that is gone leaves
 * the reader on the search page with the reason, never in a different
 * conversation and never in an empty one.
 *
 * ## Why the read is the existing paged route
 *
 * The engine's own paged message read is already exposed by the main process as
 * the conversation-history channel, parsed into blocks. This module issues no new
 * wire command and no write: it reads pages from the newest message backwards
 * with the route's own `before` cursor until the anchor is in a page or the
 * engine reports the real end. The engine reports only that cursor, so "before"
 * is the only direction the existing route offers.
 *
 * ## Why the pane pages its own feed too
 *
 * The proof above is this module's reading, not the page's: the conversation page
 * loads its newest page on its own. The reveal component therefore asks the
 * page's feed for older pages until the anchor is in the list it draws, then
 * marks and focuses that message's turn. Both reads stop at the engine's real end;
 * neither invents a second message model.
 *
 * ## Why a late answer cannot move the reader
 *
 * Opening is an async action: the pages are read, and the reader may switch agent,
 * conversation or window while they are in flight. The opener compares the pane
 * facts it started under with the facts at the moment it would open, and the
 * search page drops an answer that a newer activation replaced. A reveal holds
 * its own request id, so a request addressed to a page instance that is no longer
 * on screen is never claimed.
 *
 * ## The one write
 *
 * The opener shows the conversation through the frame's ordinary open verb. That
 * is the same layout-document write every rail press and every page open performs;
 * it is not a conversation write. No engine command, claim, approval or message is
 * written by anything in this module.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement, type RefObject } from "react";

import type { Block } from "@haruyuki/protocol";
import { Alert, useConversationFeed, useT } from "@haruyuki/ui";

import { workspaceAgentLayoutFence } from "./stores.js";
import "./open-at-message.css";

/* ------------------------------------------------------------------------- */
/* The message a hit addresses                                               */
/* ------------------------------------------------------------------------- */

/** The agent and conversation a message belongs to. */
export interface MessageTarget {
  /** The agent that owns the conversation. */
  readonly agentId: string;
  /** The conversation the message is in. */
  readonly conversationId: string;
}

/** One message, addressed by the three ids the engine reported. */
export interface MessageAnchor extends MessageTarget {
  /** The message the result row showed. */
  readonly messageId: string;
}

/** One open request, addressed to the pane instance the opener resolved. */
export interface MessageAnchorRequest extends MessageAnchor {
  /** Monotonic id; a newer request replaces whatever came before it. */
  readonly requestId: number;
  /** The conversation page instance the anchor belongs to. */
  readonly instanceId: string;
  /**
   * The workspace activation the request was made under.
   *
   * A page instance is named by its tab, and two workspaces can carry a tab with
   * the same id; the generation is what tells the pane that asked from a pane of
   * a workspace the reader has since left.
   */
  readonly generation: number;
}

/** What one open request did. */
export type SearchHitOpenOutcome =
  | { readonly status: "opened" }
  | { readonly status: "stale" }
  | { readonly status: "missing" }
  | { readonly status: "unreadable"; readonly detail: string | null };

/** What an open surface shows beside itself while the request runs or after it stops. */
export type SearchHitOpenNoticeState =
  | { readonly kind: "pending" }
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly detail: string | null }
  | null;

/** The sentences the notice needs from the host's catalogue. */
export interface SearchHitOpenNoticeCopy {
  /** Shown while the message is being located. */
  readonly pending: string;
  /** Shown when the conversation no longer holds the message. */
  readonly missing: string;
  /** Shown when the read failed without a text of its own. */
  readonly unreadable: string;
}

/* ------------------------------------------------------------------------- */
/* The request store                                                         */
/* ------------------------------------------------------------------------- */

/** The request waiting for its pane, or `null` when there is none. */
let pending: MessageAnchorRequest | null = null;

/** Monotonic request number, so two opens of one message stay distinct. */
let nextRequestId = 0;

const listeners = new Set<() => void>();

/**
 * Publish one anchor for the pane instance the opener resolved.
 *
 * The request replaces any predecessor, because two clicks on two rows are two
 * reads of one workspace: the newer answer is the one the reader is waiting for.
 *
 * @param request the instance and the message it should reveal
 * @returns the stored request, with its id
 */
export function holdMessageAnchor(
  request: MessageTarget & {
    readonly messageId: string;
    readonly instanceId: string;
    readonly generation: number;
  },
): MessageAnchorRequest {
  const held: MessageAnchorRequest = { ...request, requestId: ++nextRequestId };

  pending = held;

  for (const listener of [...listeners]) listener();

  return held;
}

/**
 * Consume one request, so a later mount of the same pane cannot replay it.
 *
 * @param requestId the request the caller claimed
 */
export function dropMessageAnchor(requestId: number): void {
  if (pending === null || pending.requestId !== requestId) return;

  pending = null;

  for (const listener of [...listeners]) listener();
}

/** @param listener called after every change @returns the function that stops observing */
function subscribeMessageAnchor(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** @returns the request waiting for its pane, or `null` */
export function messageAnchorSnapshot(): MessageAnchorRequest | null {
  return pending;
}

/**
 * Observe the request waiting for its pane.
 *
 * @returns the current request, or `null` when none is waiting
 */
export function useMessageAnchorRequest(): MessageAnchorRequest | null {
  const [request, setRequest] = useState<MessageAnchorRequest | null>(pending);

  useEffect(
    () =>
      subscribeMessageAnchor(() => {
        setRequest(messageAnchorSnapshot());
      }),
    [],
  );

  return request;
}

/* ------------------------------------------------------------------------- */
/* The opener                                                                */
/* ------------------------------------------------------------------------- */

/** What the opener needs from the host around it. */
export interface OpenAtMessagePorts {
  /**
   * Read one page of one conversation's messages, newest first, from `before`.
   *
   * A page that could not be read answers with its reason in `error`; it never
   * throws, so the opener only has to decide what the reason means.
   */
  readonly readPage: (
    target: MessageTarget,
    before: string | null,
  ) => Promise<{
    readonly blocks: readonly Block[];
    readonly hasMore: boolean;
    readonly cursor: string | null;
    readonly error: string | null;
  }>;
  /**
   * Show the conversation in this window.
   *
   * @returns the pane instance the frame mounted or focused for it
   */
  readonly openConversation: (target: MessageTarget) => string;
  /** Hand the anchor to that pane's reveal. */
  readonly holdAnchor: (
    request: MessageTarget & {
      readonly messageId: string;
      readonly instanceId: string;
      readonly generation: number;
    },
  ) => void;
  /**
   * The workspace activation this open was started under.
   *
   * The reveal matches it against the live activation, so a request left over
   * from a workspace the reader left is never claimed by a pane of the new one.
   */
  readonly generation: () => number;
  /** Whether the pane that asked is still the pane on screen. */
  readonly isCurrent: () => boolean;
}

/** @param blocks one page of blocks @param messageId the message to look for */
function holdsMessage(blocks: readonly Block[], messageId: string): boolean {
  return blocks.some((block) => block.messageId === messageId);
}

/**
 * Open one search hit's conversation at the message it names.
 *
 * The conversation is read first and opened second: an anchor that has left the
 * conversation stops the opener instead of moving the reader into a window that
 * cannot show it. Every page is read from the engine's own cursor, so the walk
 * ends where the conversation ends rather than at a page count this module chose.
 *
 * @param anchor the triple the engine reported
 * @param ports the reader, the opener and the pane guard
 * @returns what happened, as the surfaces that show it understand it
 */
export async function openAtMessage(
  anchor: MessageAnchor,
  ports: OpenAtMessagePorts,
): Promise<SearchHitOpenOutcome> {
  const target: MessageTarget = { agentId: anchor.agentId, conversationId: anchor.conversationId };
  const seen = new Set<string>();

  let before: string | null = null;

  for (;;) {
    const page = await ports.readPage(target, before);

    if (!ports.isCurrent()) return { status: "stale" };
    if (page.error !== null) return { status: "unreadable", detail: page.error };
    if (holdsMessage(page.blocks, anchor.messageId)) break;

    // The engine's own end. A `has_more` without a cursor cannot be followed, and
    // a cursor seen before means the walk is not advancing; both mean the
    // conversation was not read to its end, so neither is stated as "gone".
    if (!page.hasMore) return { status: "missing" };

    const cursor = page.cursor;

    if (cursor === null) return { status: "unreadable", detail: null };
    if (seen.has(cursor)) return { status: "unreadable", detail: null };

    seen.add(cursor);
    before = cursor;
  }

  if (!ports.isCurrent()) return { status: "stale" };

  const instanceId = ports.openConversation(target);

  ports.holdAnchor({ ...anchor, instanceId, generation: ports.generation() });

  return { status: "opened" };
}

/* ------------------------------------------------------------------------- */
/* The notice both surfaces draw                                             */
/* ------------------------------------------------------------------------- */

/**
 * Draw the state of one open request, or nothing.
 *
 * The same element serves the search page (where a request that could not open
 * anything settles) and the conversation pane (where a reveal that outlived the
 * message settles). It floats over the page instead of taking part in its
 * layout: neither surface owns a slot for a host banner, and a page whose body
 * grew a row for it would shift under the reader.
 *
 * @param props the state, the sentences and the dismiss action
 * @returns the notice, or `null` while there is nothing to say
 */
export function SearchHitOpenNotice({
  state,
  copy,
  onDismiss,
}: {
  readonly state: SearchHitOpenNoticeState;
  readonly copy: SearchHitOpenNoticeCopy;
  /** Called when the reader dismisses a settled notice. */
  readonly onDismiss: () => void;
}): ReactElement | null {
  if (state === null) return null;

  if (state.kind === "pending") {
    return (
      <div className="desktop-page-notice">
        <p className="desktop-page-notice__status" role="status">
          {copy.pending}
        </p>
      </div>
    );
  }

  const text = state.kind === "missing" ? copy.missing : (state.detail ?? copy.unreadable);

  return (
    <div className="desktop-page-notice">
      <Alert tone={state.kind === "missing" ? "warning" : "danger"} onDismiss={onDismiss}>
        {text}
      </Alert>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* The reveal inside the conversation pane                                   */
/* ------------------------------------------------------------------------- */

/** The attribute the shared reading layout puts on one message's turn. */
const MESSAGE_TURN_ATTRIBUTE = "data-block-id";

/** The attribute this module puts on the turn it revealed, for the stylesheet. */
const REVEALED_ATTRIBUTE = "data-message-reveal";

/**
 * The id of one turn, as a value safe to put inside an attribute selector.
 *
 * Message ids are engine ids and are not guaranteed to contain only characters
 * an unquoted selector accepts; quoting the value handles every one of them, and
 * doubling a quote is the CSS rule for a quoted string.
 *
 * @param messageId the message id
 * @returns the selector
 */
function turnSelector(messageId: string): string {
  return `[${MESSAGE_TURN_ATTRIBUTE}="${messageId.replaceAll('"', '\\"')}"]`;
}

/** @param blocks one feed's blocks @param messageId the message to look for */
function feedHolds(blocks: readonly Block[], messageId: string): boolean {
  return blocks.some((block) => block.messageId === messageId);
}

/**
 * A value that changes only when a feed's oldest block does.
 *
 * Used to tell "the page advanced" from "the same page came back": the second
 * case would otherwise page forever, because the feed's own `has_more` still
 * describes the oldest block it holds.
 *
 * @param blocks the feed's blocks
 * @returns a comparable key
 */
function oldestKey(blocks: readonly Block[]): string {
  const oldest = blocks[0];

  return `${blocks.length}\u0000${oldest?.messageId ?? ""}`;
}

/** Props of {@link ConversationMessageReveal}. */
export interface ConversationMessageRevealProps {
  /** This page instance, as the frame named it. */
  readonly instanceId: string;
  /** The agent this page draws. */
  readonly agentId: string;
  /** The conversation this page draws. */
  readonly conversationId: string;
  /**
   * The page's own subtree.
   *
   * The turn is looked up inside it, so two panes showing the same conversation
   * cannot mark each other's message.
   */
  readonly root: RefObject<HTMLElement | null>;
}

/**
 * Mark one message turn as the one the reader asked to see.
 *
 * The turn is marked with an attribute the module's stylesheet draws, focused (a
 * revealed message is where the keyboard goes next), and scrolled to the middle
 * of the pane's own scroller. Each step is probed because the shared page is not
 * the only thing that may render this markup in a test.
 *
 * @param turn the message's turn element
 */
function revealTurn(turn: HTMLElement): void {
  turn.setAttribute(REVEALED_ATTRIBUTE, "true");

  if (!turn.hasAttribute("tabindex")) turn.setAttribute("tabindex", "-1");

  turn.focus?.({ preventScroll: true });
  turn.scrollIntoView?.({ block: "center" });
}

/**
 * Take the reveal mark back off a turn this module marked.
 *
 * @param turn the element that was marked, when there is one
 */
function unmarkTurn(turn: HTMLElement | null): void {
  if (turn === null) return;

  turn.removeAttribute(REVEALED_ATTRIBUTE);

  if (turn.getAttribute("tabindex") === "-1") turn.removeAttribute("tabindex");
}

/**
 * Reveal the message one open request names, inside the conversation page it
 * addresses.
 *
 * The component draws nothing of its own except a notice when the request cannot
 * be honoured. It waits for the page's feed to hold the message, asks the feed
 * for older pages while the engine reports more, and only then marks the turn.
 * The page's feed is the one reader of its history, so this module never inserts
 * blocks of its own.
 *
 * @param props the page's identity, its pair and its subtree
 * @returns the notice, or `null`
 */
export function ConversationMessageReveal(
  props: ConversationMessageRevealProps,
): ReactElement | null {
  const t = useT();
  const feed = useConversationFeed();
  const request = useMessageAnchorRequest();

  const [active, setActive] = useState<MessageAnchorRequest | null>(null);
  const [notice, setNotice] = useState<SearchHitOpenNoticeState>(null);
  const marked = useRef<HTMLElement | null>(null);
  const loading = useRef(false);
  /** The oldest block a page load was started from, to spot a read that stalled. */
  const readFrom = useRef<string | null>(null);
  const alive = useRef(true);
  /** Bumped when a page load settles, so the paging effect looks again. */
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
      unmarkTurn(marked.current);
      marked.current = null;
    };
  }, []);

  // Claim the request addressed to this instance, pair and activation. Claiming
  // clears it from the store, so a later mount of the same page cannot replay a
  // request that has already been answered or lost; a request from an activation
  // the reader has left is dropped rather than claimed.
  useEffect(() => {
    if (request === null) return;

    if (request.generation !== workspaceAgentLayoutFence().generation) {
      dropMessageAnchor(request.requestId);

      return;
    }

    if (request.instanceId !== props.instanceId) return;
    if (request.agentId !== props.agentId || request.conversationId !== props.conversationId)
      return;

    dropMessageAnchor(request.requestId);
    unmarkTurn(marked.current);
    marked.current = null;
    readFrom.current = null;
    setNotice(null);
    setActive(request);
  }, [request, props.instanceId, props.agentId, props.conversationId]);

  // Page the feed until the anchor is in the list it draws.
  useEffect(() => {
    if (active === null || notice !== null) return;
    if (feedHolds(feed.blocks, active.messageId)) return;

    if (feed.status === "error") {
      setNotice({ kind: "failed", detail: feed.error });
      return;
    }

    if (feed.status === "unavailable") {
      setNotice({ kind: "failed", detail: null });
      return;
    }

    // A settled feed with no messages cannot hold the anchor: the conversation
    // ends before the message, which is the real end this must report.
    if (feed.status === "empty") {
      setNotice({ kind: "missing" });
      return;
    }

    if (feed.status !== "ready") return;

    if (!feed.hasMore) {
      setNotice({ kind: "missing" });
      return;
    }

    const from = oldestKey(feed.blocks);

    // Asking again from the same oldest block would ask the same question again:
    // a page that arrived without extending the list is a failed read, not the
    // end of the conversation.
    if (!loading.current && readFrom.current === from) {
      setNotice({ kind: "failed", detail: null });
      return;
    }

    if (loading.current) return;

    readFrom.current = from;
    loading.current = true;

    const settle = (): void => {
      loading.current = false;

      if (alive.current) setPulse((current) => current + 1);
    };

    void feed.loadOlder().then(settle, settle);
  }, [active, notice, pulse, feed.blocks, feed.error, feed.hasMore, feed.loadOlder, feed.status]);

  // Reveal the turn once the page has drawn it.
  useEffect(() => {
    if (active === null || notice !== null) return;
    if (!feedHolds(feed.blocks, active.messageId)) return;

    const scope = props.root.current;

    if (scope === null) return;

    const turn = scope.querySelector<HTMLElement>(turnSelector(active.messageId));

    if (turn === null) return;
    if (marked.current === turn) return;

    unmarkTurn(marked.current);
    revealTurn(turn);
    marked.current = turn;
    setActive(null);
  }, [active, notice, feed.blocks, props.root]);

  // Dismissing a settled notice is also a retry: the page is asked again from
  // the first block, so a read that had a page in flight when it was judged can
  // still be answered without the reader activating the row again.
  const dismiss = useCallback(() => {
    readFrom.current = null;
    setNotice(null);
  }, []);

  return (
    <SearchHitOpenNotice
      state={notice}
      copy={{
        // The catalogue has no sentence for this surface yet; these are the
        // closest ones it owns, exactly as the page mount states its own copy.
        pending: t("common.state.loading"),
        missing: t("page.topic.show.evicted"),
        unreadable: t("common.state.error"),
      }}
      onDismiss={dismiss}
    />
  );
}
