/**
 * The conversation panel's half of "land on the message the reader picked".
 *
 * ## Why this wrapper exists
 *
 * A search result is opened by the extension host into a conversation tab, and the
 * host has already proved the message is in that conversation. Proving it is not
 * showing it: the shared conversation body draws its newest page and owns no way to
 * be told "scroll here". This wrapper is the panel's own seam for that one fact --
 * it listens for the host's pointer, asks the page's feed for older pages until the
 * message is drawn, and then marks and focuses that turn.
 *
 * ## Why the pointer comes over the panel channel
 *
 * The pointer must not live in the tab's params: params are persisted into the
 * editor's saved state, so a message id written there would be restored tomorrow and
 * scroll a reader who did not search for anything. It travels instead as one message
 * from the host that proved it, and this document says when it is mounted so the host
 * knows when the message will be heard.
 *
 * ## Why the page's feed is the only reader
 *
 * The wrapper never inserts blocks. It pages the same feed the body draws, through
 * the same `loadOlder` verb, and stops at the engine's real end -- so a message that
 * a compaction removed is reported as gone rather than as a page that never finished
 * loading. Nothing here re-reads history through a second route.
 *
 * ## Why a pointer is consumed once
 *
 * The pointer is a one-shot request. The host sends it once, and this document marks
 * it handled before it acts: a reload or a second delivery must not move a reader
 * who has already been moved. A pointer addressed to another agent or conversation
 * is ignored here, because a tab draws one pair and scrolling it to a message from a
 * different conversation would look like the row opened the wrong result.
 */

import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";

import type { Block } from "@haruyuki/protocol";
import {
  Alert,
  useConversationFeed,
  useT,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import {
  conversationRevealReadyMessage,
  readConversationReveal,
  type ConversationRevealMessage,
} from "../shared/conversation-reveal-messages.js";
import { webviewApi } from "./bridge.js";
import { withConversationSystemReminders } from "./conversation-reminders.js";
import { withConversationWorkflowRuns } from "./conversation-workflow-runs.js";

/** The attribute the shared reading layout puts on one message's turn. */
const MESSAGE_TURN_ATTRIBUTE = "data-block-id";

/** The attribute this module puts on the turn it revealed, for the stylesheet. */
const REVEALED_ATTRIBUTE = "data-message-reveal";

/**
 * Where the notice sits: over the page, out of its layout.
 *
 * The document's outer element is `display: contents`, so the shared body keeps the
 * height the panel box gave it; a notice that joined that layout would push the
 * messages the reader is looking at.
 */
const NOTICE_STYLE: CSSProperties = {
  position: "fixed",
  insetInline: "12px",
  top: "12px",
  zIndex: 20,
};

/** The pair one conversation document draws. */
interface RevealPair {
  /** The agent that owns the conversation. */
  readonly agentId: string;
  /** The conversation the document shows. */
  readonly conversationId: string;
}

/** What the notice says while a pointer cannot be honoured. */
type RevealNotice =
  { readonly kind: "missing" } | { readonly kind: "failed"; readonly detail: string | null };

/** @param value any value @returns whether it is a non-blank string */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Read the pair the document was opened for.
 *
 * A tab opened by the host's jump always names both ids, because the host verified
 * them before it opened the tab. A tab that names none follows the window and cannot
 * be told apart from another conversation's document by a frame that only carries
 * ids, so it accepts no pointer at all rather than guessing.
 *
 * @param params the document's own params
 * @returns the pair, or `null` when the params name none
 */
export function revealPairOf(params: Readonly<Record<string, unknown>>): RevealPair | null {
  const agentId = textOf(params["agentId"]);
  const conversationId = textOf(params["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/**
 * The id of one turn, as a value safe to put inside an attribute selector.
 *
 * Message ids are engine ids: quoting the value handles every one of them, and
 * doubling a quote is the CSS rule for a quoted string.
 *
 * @param messageId the message id
 * @returns the selector
 */
function turnSelector(messageId: string): string {
  return `[${MESSAGE_TURN_ATTRIBUTE}="${messageId.replaceAll('"', '\\\\"')}"]`;
}

/** @param blocks one feed's blocks @param messageId the message to look for */
function feedHolds(blocks: readonly Block[], messageId: string): boolean {
  return blocks.some((block) => block.messageId === messageId);
}

/**
 * A value that changes only when a feed's oldest block does.
 *
 * Used to tell "the page advanced" from "the same page came back": the second case
 * would otherwise page forever, because the feed's `hasMore` still describes the
 * oldest block it holds.
 *
 * @param blocks the feed's blocks
 * @returns a comparable key
 */
function oldestKey(blocks: readonly Block[]): string {
  const oldest = blocks[0];

  return `${String(blocks.length)}\u0000${oldest?.messageId ?? ""}`;
}

/**
 * Mark one message turn as the one the reader asked to see.
 *
 * @param turn the message's turn element
 */
function revealTurn(turn: HTMLElement): void {
  turn.setAttribute(REVEALED_ATTRIBUTE, "true");

  if (!turn.hasAttribute("tabindex")) turn.setAttribute("tabindex", "-1");

  turn.focus?.({ preventScroll: true });
  turn.scrollIntoView?.({ block: "center" });
}

/** Props of {@link ConversationReveal}. */
interface ConversationRevealProps {
  /** The pair this document draws, or `null` when it names none. */
  readonly pair: RevealPair | null;
}

/**
 * Reveal the message one host pointer names, inside this document.
 *
 * The document is the scope: a panel document draws exactly one page, so every turn
 * in it belongs to this conversation's body. A second panel is a second document,
 * which is why no wrapper element is needed between them -- and why the page's box
 * keeps the page body as its own child.
 *
 * @param props the pair this document draws
 * @returns the notice when the pointer could not be honoured, or `null`
 */
export function ConversationReveal({ pair }: ConversationRevealProps): ReactElement | null {
  const t = useT();
  const feed = useConversationFeed();
  const [pointer, setPointer] = useState<ConversationRevealMessage | null>(null);
  const [notice, setNotice] = useState<RevealNotice | null>(null);
  const [pulse, setPulse] = useState(0);

  const marked = useRef<HTMLElement | null>(null);
  const handled = useRef<string | null>(null);
  const loading = useRef(false);
  /** The oldest block a page load was started from, to spot a read that stalled. */
  const readFrom = useRef<string | null>(null);

  const agentId = pair?.agentId ?? null;
  const conversationId = pair?.conversationId ?? null;

  // Tell the host this document is mounted, so a pointer is posted into a document
  // that is listening. The ready frame names no ids: the link that receives it knows
  // the pair this document was opened for, and a document cannot vouch for its own
  // identity to the host.
  useEffect(() => {
    webviewApi()?.postMessage(conversationRevealReadyMessage());
  }, []);

  // Claim one pointer addressed to this document, pair by pair. A pointer is taken
  // once: the id is recorded before it is acted on, so a redelivery cannot move the
  // reader twice.
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const message = readConversationReveal(event.data);

      if (message === null) return;
      if (agentId === null || conversationId === null) return;
      if (message.agentId !== agentId || message.conversationId !== conversationId) return;
      if (handled.current === message.requestId) return;

      handled.current = message.requestId;
      readFrom.current = null;
      setNotice(null);
      setPointer(message);
    };

    globalThis.addEventListener?.("message", onMessage);

    return () => {
      globalThis.removeEventListener?.("message", onMessage);
    };
  }, [agentId, conversationId]);

  useEffect(
    () => () => {
      const turn = marked.current;

      marked.current = null;
      turn?.removeAttribute(REVEALED_ATTRIBUTE);

      if (turn?.getAttribute("tabindex") === "-1") turn.removeAttribute("tabindex");
    },
    [],
  );

  // Page the feed until the pointer's message is in the list the body draws.
  useEffect(() => {
    if (pointer === null || notice !== null) return;
    if (feedHolds(feed.blocks, pointer.messageId)) return;

    if (feed.status === "error") {
      setNotice({ kind: "failed", detail: feed.error });

      return;
    }

    if (feed.status === "unavailable") {
      setNotice({ kind: "failed", detail: null });

      return;
    }

    // A settled feed with no messages cannot hold the pointer: the conversation ends
    // before the message, which is the real end this must report.
    if (feed.status === "empty" || !feed.hasMore) {
      setNotice({ kind: "missing" });

      return;
    }

    if (feed.status !== "ready") return;

    const from = oldestKey(feed.blocks);

    // Asking again from the same oldest block would ask the same question again: a
    // page that arrived without extending the list is a failed read, not the end.
    if (!loading.current && readFrom.current === from) {
      setNotice({ kind: "failed", detail: null });

      return;
    }

    if (loading.current) return;

    readFrom.current = from;
    loading.current = true;

    const settle = (): void => {
      loading.current = false;
      setPulse((current) => current + 1);
    };

    void feed.loadOlder().then(settle, settle);
  }, [pointer, notice, pulse, feed.blocks, feed.error, feed.hasMore, feed.loadOlder, feed.status]);

  // Reveal the turn once the body has drawn it.
  useEffect(() => {
    if (pointer === null || notice !== null) return;
    if (!feedHolds(feed.blocks, pointer.messageId)) return;

    const turn = globalThis.document?.querySelector<HTMLElement>(turnSelector(pointer.messageId));

    if (turn === null) return;
    if (marked.current === turn) return;

    if (marked.current !== null) marked.current.removeAttribute(REVEALED_ATTRIBUTE);

    revealTurn(turn);
    marked.current = turn;
    setPointer(null);
  }, [pointer, notice, feed.blocks]);

  // Dismissing a settled notice is also a retry: the page is asked again from the
  // first block, so a read that had a page in flight when it was judged can still be
  // answered without the reader activating the row again.
  const dismiss = useCallback(() => {
    readFrom.current = null;
    setNotice(null);
  }, []);

  if (notice === null) return null;

  const text =
    notice.kind === "missing"
      ? t("page.topic.show.evicted")
      : (notice.detail ?? t("common.state.error"));

  return (
    // Drawn over the page rather than above it: this document's outer element is
    // `display: contents` so the shared body keeps its own height, and a notice that
    // took part in the layout would either push the reader's messages or shrink the
    // page already drawn under it.
    <div style={NOTICE_STYLE} role="status">
      <Alert tone={notice.kind === "missing" ? "warning" : "danger"} onDismiss={dismiss}>
        {text}
      </Alert>
    </div>
  );
}

/**
 * Wrap one conversation page definition with this document's reveal.
 *
 * The shared definition still supplies the id, title, icon and instance rule; this
 * adds the one behaviour the panel owns and keeps the body unchanged, which is the
 * same shape the search page's container uses.
 *
 * The body is the workflow-reading wrapper rather than the shared component
 * directly: the strip's reading is a host-supplied prop, and this document is the
 * layer that already stands between the frame and the shared page. Composing the
 * two here is what keeps the registry's one registration line unchanged.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component is the panel's conversation host
 */
export function withConversationRevealHost(shared: PageDefinition): PageDefinition {
  const Hosted = withConversationSystemReminders(withConversationWorkflowRuns(shared));
  const Body = Hosted.component;

  function ConversationRevealPage(props: PageProps): ReactElement {
    const pair = revealPairOf(props.params);

    return (
      <Fragment>
        <ConversationReveal pair={pair} />
        <Body {...props} />
      </Fragment>
    );
  }

  return { ...shared, component: ConversationRevealPage };
}
