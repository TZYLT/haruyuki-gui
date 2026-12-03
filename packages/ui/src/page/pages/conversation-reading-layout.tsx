/**
 * The conversation's reading pane.
 *
 * Why this is a component rather than more JSX in the page
 *   The page decides *what* the conversation is in: which conversation, which
 *   feed, which live turn, which compactions. How a scroll of that content looks
 *   -- the one scroller, the reading column, the way a turn is aligned, the
 *   control that returns to the newest message -- is a separate question with a
 *   separate set of rules, and keeping them in one function is what made the page
 *   unreadable as a screen. Everything here is a value in and an element out, so
 *   the same pane can be driven by a test with synthetic blocks and no store.
 *
 * Why the pane owns the scroller element and not the follower
 *   Following the tail is *the page's* decision -- it survives a re-render, a
 *   conversation switch and the compaction panel opening and closing -- so the
 *   follower lives with the live half and is handed this element by ref. The pane
 *   draws the box the follower watches and the control the follower's state turns
 *   on. The one scroll rule that is the pane's own is the opposite of following:
 *   when older history is inserted above a reader who has stopped following, the
 *   content they were reading must not move. That is compensation, not following,
 *   and it is here because the commit that inserts the content is React's -- see
 *   {@link usePrependedHistoryAnchor}.
 *
 * Why the reader's selection is anchored here
 *   A delta re-renders the answer, and a browser drops a selection whose nodes
 *   were replaced. The pane is the thing that knows a message's rendered region
 *   (its `data-block-id`) and the content revision, which are the two facts
 *   `useSelectionAnchor` restores from.
 *
 * Why the reader's place is the element's own geometry
 *   "Distance to the bottom" is measured by the follower from the DOM, not from a
 *   count of blocks here. A pane that computed it from its own list would be a
 *   second opinion about a number the browser already publishes, and the two
 *   disagree the moment a code block wraps or an answer's height is decided by
 *   the token layer rather than by the block count.
 *
 * Why a turn is a message and not a block
 *   A topic divider and a compaction mark name a *message*: they are facts about
 *   where a turn starts, and the engine's boundaries are message ids. Grouping
 *   here is what lets one mark stay attached to a multi-block turn, and it is also
 *   the region a selection is anchored to -- a selection survives a re-render
 *   because the message it sits in and the character offsets in it survive, which
 *   is the representation `useSelectionAnchor` restores from.
 * Why the pane has two drawings
 *   The reading column is the desktop shell's opt-in, not a new shared contract.
 *   The editor webview mounts this page with no presentation named, and it must
 *   keep the reading container, the DOM and the scroll structure it shipped
 *   with -- so the pane is shared (one scroller, one set of feed states, one
 *   history anchor) while the markup inside it is chosen by the host:
 *   {@link classicBlocks} for the frozen drawing, {@link desktopTurns} for the
 *   column. A host opts in by naming `presentation="desktop"` on the page; no
 *   pane infers a presentation from where it happens to be mounted.
 */

import type { Block, BlockRole, SubagentEntity } from "@haruyuki/protocol";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactElement,
  type RefObject,
} from "react";

import { Button, EmptyState, ErrorState, Skeleton } from "../../components/index.js";
import { useT } from "../../i18n/index.js";
import type { ConversationFeedValue } from "../conversation-feed.js";
import { CompactionBoundary } from "../message/compaction-boundary.js";
import { groupByMessage } from "../message/grouping.js";
import { MessageBlockList } from "../message/index.js";
import type { ExpandedMessageIds } from "../message/index.js";
import { createDomSelectionPort, useSelectionAnchor } from "../message/use-selection-anchor.js";
import { SubagentAnchor } from "../subagent/index.js";
import { TopicDivider } from "../topic/index.js";

// The reading column's measure and the turn stack. The scroll policy, the
// alignment and the floating control stay inline above: they are this pane's own
// arithmetic, and a stylesheet that repeated them would be a second place for one
// decision to live.
import "./conversation-reading-layout.css";

/**
 * The pane body fills the bounded box the surface hands down.
 *
 * `overflowY` is layout, not a second scroll policy: the page mode deliberately
 * gives the body no overflow of its own, so the pane has to say where its content
 * scrolls. Colours, type and spacing stay in the component and token layers.
 */
const PAGE_BODY: CSSProperties = {
  height: "100%",
  overflowY: "auto",
};

/** The ready layout: blocks in reading order, then the history control. */
const READY_STACK: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-4)",
};

/** Keeps the history control centred over the reading column. */
const OLDER_ROW: CSSProperties = {
  display: "flex",
  justifyContent: "center",
};

/**
 * The pane's own box, so an overlay can be anchored to the page rather than to
 * the window.
 *
 * A page is drawn inside a host panel, not over the whole window: anchoring to the
 * viewport put the control over whatever sits below the panel.
 */
const BODY_BOX: CSSProperties = {
  position: "relative",
  height: "100%",
  minHeight: 0,
};

/**
 * Floats the "back to newest" control in the corner of the reading column, just
 * above the footer.
 *
 * Three placements were tried. As a row in the scroller it is part of the reading
 * order, so at the end of a long conversation it sits below the fold. `sticky`
 * stops sticking once the content runs out -- precisely the moment it is wanted.
 * `fixed` is anchored to the window, which in a docked panel puts the control over
 * the neighbouring pane. Anchoring it to this box is what all three got wrong.
 *
 * The layer ignores the pointer; only the button takes clicks, so it never covers
 * a link in the answer behind it.
 */
const JUMP_LAYER: CSSProperties = {
  position: "absolute",
  right: "var(--ui-space-6)",
  bottom: "var(--ui-space-4)",
  display: "flex",
  justifyContent: "flex-end",
  pointerEvents: "none",
  zIndex: 2,
};

/** Re-enables the pointer for the control inside the overlay. */
const JUMP_BUTTON: CSSProperties = {
  pointerEvents: "auto",
};

/**
 * How a turn is aligned, as the element's own style.
 *
 * The value is computed from the message's role, so it is a per-turn fact and not
 * a rule a stylesheet can hold without repeating the same decision in two places.
 * An end-aligned turn shrinks to its content; a start-aligned one keeps the whole
 * measure so prose does not rag at a width that changes per answer.
 *
 * `maxWidth` is what keeps a long user message inside the column: without it one
 * long unbreakable token would push the turn past the measure.
 */
const ALIGN_END: CSSProperties = {
  alignSelf: "flex-end",
  maxWidth: "100%",
};

const ALIGN_START: CSSProperties = {
  alignSelf: "stretch",
  maxWidth: "100%",
};

/**
 * Props of both of the page's reading panes.
 *
 * The page hands one set of values to {@link ConversationReadingLayout} when its
 * host opted in to the desktop presentation, and to
 * {@link ConversationClassicReading} when it did not. The values are the same
 * because the two panes are the same screen; only the turn markup inside them
 * differs.
 */
export interface ConversationReadingPaneProps {
  /** Which of the feed's five states the pane draws. */
  readonly status: ConversationFeedValue["status"];
  /** The engine's words for a failed read, when there are any. */
  readonly error: string | null;
  /** Whether the engine holds messages older than the ones drawn. */
  readonly hasMore: boolean;
  /** Every block the page draws, history and the arriving turn merged, oldest first. */
  readonly blocks: readonly Block[];
  /**
   * Where each message's topic divider belongs, when the host named any.
   *
   * Absent means "not known yet", which draws no divider -- the same distinction
   * the page keeps between an empty list and a missing one.
   */
  readonly dividerBefore?: ReadonlyMap<string, string> | undefined;
  /** The message ids where a compaction folded the history. */
  readonly compactionCuts?: ReadonlySet<string> | undefined;
  /** The long answers this pane has opened. */
  readonly expandedMessageIds: ExpandedMessageIds;
  /** Record the reader's disclosure choice for one answer. */
  readonly onToggleExpanded: (messageId: string, expanded: boolean) => void;
  /** Whether a request for the older page is in flight. */
  readonly loadingOlder: boolean;
  /** Ask the feed for the older page. */
  readonly onLoadOlder: () => void;
  /** The delegation runs the engine attached to this conversation, when known. */
  readonly subagents?: readonly SubagentEntity[] | undefined;
  /** Open one run's read-only transcript. */
  readonly onOpenTranscript?: ((subagentId: string) => void) | undefined;
  /**
   * Whether new content will scroll into view on its own.
   *
   * The page's value, not this pane's: the follower decides, and the control is
   * only the drawing of that decision.
   */
  readonly following: boolean;
  /** Scroll to the bottom and follow again. */
  readonly onJumpToLatest: () => void;
  /** The element the conversation scrolls in, so the follow logic can watch it. */
  readonly scrollerRef: RefObject<HTMLElement | null>;
}

/**
 * Count the content updates this pane has been handed.
 *
 * A streamed delta arrives as a new block array with the same ids, so identity is
 * the only signal that separates "the answer grew" from "the page re-rendered for
 * an unrelated reason" -- and touching the reader's selection on the second kind
 * is how a selection is lost mid-drag. The write is idempotent for one array, so a
 * double render (a strict-mode mount, a dev-only replay) counts one update.
 *
 * @param blocks the merged list the pane is drawing
 * @returns a number that moves exactly when the content did
 */
function useContentRevision(blocks: readonly Block[]): number {
  const seen = useRef<{ readonly blocks: readonly Block[]; readonly revision: number }>({
    blocks,
    revision: 0,
  });

  if (seen.current.blocks !== blocks) {
    seen.current = { blocks, revision: seen.current.revision + 1 };
  }

  return seen.current.revision;
}

/**
 * Where a role sits on the column.
 *
 * A user turn is the speaker's own words and sits at the end of the measure so the
 * conversation reads as a dialogue; everything else -- an answer, a tool result, a
 * system notice -- is the transcript itself and keeps the full measure.
 *
 * @param role the message's role
 * @returns the style the turn carries
 */
function alignmentFor(role: BlockRole): CSSProperties {
  return role === "user" ? ALIGN_END : ALIGN_START;
}

/**
 * Keep the reader's place when older history is inserted above them.
 *
 * Why this cannot be the follower's own `preservingAnchor`
 *   That method takes the DOM work as a callback and compares the content height
 *   around it, which is exactly right for a caller that mutates the DOM itself.
 *   Nothing here does: the change is React's commit, which has already happened
 *   when any effect runs, so a callback wrapped around it would measure the same
 *   height twice and compensate nothing. What survives a commit is the height the
 *   pane recorded after the *previous* one, which is what this keeps.
 *
 * Why the previous first block is the test for "above"
 *   A taller column is not the same fact as "content was added above the reader".
 *   A streamed answer grows below and the reader asked to stay where they were;
 *   compensating for that height would drag them forward through text they had
 *   not asked to move. Prepending is a different shape: the block that used to be
 *   first is still in the list, at an index past zero. Only that shape is
 *   compensated, and a list whose head disappeared entirely (a fold, a reload of
 *   another page) is left alone rather than guessed at.
 *
 * Why nothing happens while following
 *   A following reader wants the end, and the page takes them there. Moving the
 *   viewport here as well would be two writers of one scroll position.
 *
 * @param scrollerRef the pane's one scroll container
 * @param blocks the merged list the pane is drawing
 * @param following whether new content is meant to move the reader
 */
function usePrependedHistoryAnchor(
  scrollerRef: RefObject<HTMLElement | null>,
  blocks: readonly Block[],
  following: boolean,
): void {
  const recorded = useRef<{ readonly head: string | null; readonly height: number }>({
    head: blocks[0]?.id ?? null,
    height: 0,
  });

  useLayoutEffect(() => {
    const node = scrollerRef.current;

    if (node === null) return;

    const height = node.scrollHeight;
    const head = recorded.current.head;
    const at = head === null ? -1 : blocks.findIndex((block) => block.id === head);

    // The list grew above the reader: what they were reading now sits lower by
    // exactly the height the insert added, so the offset moves with it.
    if (at > 0 && !following) {
      const added = height - recorded.current.height;

      if (added > 0) node.scrollTop += added;
    }

    recorded.current = { head: blocks[0]?.id ?? null, height };
  }, [blocks, following, scrollerRef]);
}

/**
 * Draw the desktop presentation's turns: one aligned region per message.
 *
 * The reading column is the desktop shell's opt-in, so everything the column's
 * stylesheet selects on -- the marked wrapper, a `data-block-id` per message and
 * the two-sided alignment -- is written here and nowhere else. A host that names
 * no presentation draws {@link classicBlocks} instead.
 *
 * @param props the feed state and the blocks to draw
 * @param content the column element, which the selection anchor reads and writes
 * @returns the marked column, or the plain list when there is nothing to group
 */
function desktopTurns(
  props: ConversationReadingPaneProps,
  content: RefObject<HTMLDivElement | null>,
): ReactElement {
  const groups = groupByMessage(props.blocks);

  // Nothing to group and nothing to mark: the list is drawn empty rather than
  // omitted, so a pane that has finished reading and holds no blocks keeps the
  // element its own states and tests are written against. An empty list has no
  // column to measure, so none is drawn.
  if (groups.length === 0) {
    return (
      <MessageBlockList
        blocks={props.blocks}
        expandedMessageIds={props.expandedMessageIds}
        onToggleExpanded={props.onToggleExpanded}
      />
    );
  }

  return (
    <div
      className="hz-reading"
      data-testid="conversation-reading"
      data-presentation="desktop"
      ref={content}
    >
      {groups.map((group) => {
        const role = group.blocks[0]?.role ?? "assistant";
        const title =
          props.dividerBefore === undefined ? undefined : props.dividerBefore.get(group.messageId);

        return (
          <div
            key={group.messageId}
            className="hz-reading__turn"
            data-role={role}
            data-align={role === "user" ? "end" : "start"}
            // The message's rendered region, and the handle a selection is kept
            // against: an id and a character offset survive the re-render that
            // created them, which a DOM range does not.
            data-block-id={group.messageId}
            style={alignmentFor(role)}
          >
            {/* Two marks can land on one turn -- a topic ends where a compaction
                also cut. The fold is drawn first because it is the outer fact:
                everything below it was kept, and the topic line names a
                boundary inside that. */}
            {props.compactionCuts?.has(group.messageId) === true ? <CompactionBoundary /> : null}
            {title === undefined ? null : <TopicDivider title={title} />}
            <MessageBlockList
              blocks={group.blocks}
              expandedMessageIds={props.expandedMessageIds}
              onToggleExpanded={props.onToggleExpanded}
            />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Draw the classic presentation's blocks exactly as the shared page always has.
 *
 * This is the frozen baseline's markup, and the reason it is not the desktop
 * column: a host that names no presentation -- the editor webview above all --
 * must keep the reading container, the DOM and the scroll structure it shipped
 * with. So there is no reading column and no per-turn wrapper here. The ready
 * body holds one message list, or, when the page knows where a topic ends or a
 * compaction folded, a mark followed by one list per message.
 *
 * @param props the feed state and the blocks to draw
 * @returns the blocks, with their marks interleaved
 */
function classicBlocks(props: ConversationReadingPaneProps): ReactElement {
  const dividers = props.dividerBefore;
  const cuts = props.compactionCuts;

  if ((dividers?.size ?? 0) === 0 && (cuts?.size ?? 0) === 0) {
    return (
      <MessageBlockList
        blocks={props.blocks}
        expandedMessageIds={props.expandedMessageIds}
        onToggleExpanded={props.onToggleExpanded}
      />
    );
  }

  const pieces: ReactElement[] = [];

  for (const group of groupByMessage(props.blocks)) {
    // Two marks can land on one group -- a topic ends where a compaction also
    // cut. The fold is drawn first because it is the outer fact: everything
    // below it was kept, and the topic line names a boundary inside that.
    if (cuts?.has(group.messageId) === true) {
      pieces.push(<CompactionBoundary key={`compaction-${group.messageId}`} />);
    }

    const title = dividers?.get(group.messageId);

    if (title !== undefined) {
      pieces.push(<TopicDivider key={`topic-${group.messageId}`} title={title} />);
    }

    pieces.push(
      <MessageBlockList
        key={group.messageId}
        blocks={group.blocks}
        expandedMessageIds={props.expandedMessageIds}
        onToggleExpanded={props.onToggleExpanded}
      />,
    );
  }

  return <>{pieces}</>;
}

/**
 * Draw one of the pane's five feed states around its presentation's content.
 *
 * The states are the page's, not a presentation's: a wait, an empty history, a
 * failure, a readable window and an unavailable host look the same whichever
 * reading markup sits inside them. Keeping that here is what lets the two
 * presentations share their compatibility logic instead of copying the pane.
 *
 * @param t the translator
 * @param props the feed state
 * @param content the blocks this presentation draws
 * @returns the body element
 */
function readingBody(
  t: ReturnType<typeof useT>,
  props: ConversationReadingPaneProps,
  content: ReactElement,
): ReactElement {
  let body: ReactElement;

  // A turn that is arriving is content, whatever the history says. The history of
  // a conversation created by the send itself is empty until the turn is written,
  // so gating the live blocks on it would leave the one thing the reader just
  // asked for invisible -- the pane showed "no conversation yet" over an answer
  // that had already been produced.
  if (props.blocks.length > 0 && (props.status === "loading" || props.status === "empty")) {
    body = <div style={READY_STACK}>{content}</div>;
  } else if (props.status === "loading") {
    // The skeleton carries its own screen-reader announcement, so the wait is not
    // silent and the pane does not add a second "loading" sentence.
    body = <Skeleton count={4} height={20} />;
  } else if (props.status === "empty") {
    body = (
      <EmptyState
        title={t("page.conversation.empty.title")}
        description={t("page.conversation.empty.description")}
      />
    );
  } else if (props.status === "error" && props.blocks.length > 0) {
    // A failure while loading older messages must not take away what the reader
    // was already reading: keep the list, and put the failure beside the control
    // that caused it, where the retry is.
    body = (
      <div style={READY_STACK}>
        {content}
        <div style={OLDER_ROW}>
          <ErrorState
            title={t("common.state.error")}
            {...(props.error === null ? {} : { detail: props.error })}
            onRetry={props.onLoadOlder}
          />
        </div>
      </div>
    );
  } else if (props.status === "error") {
    body = (
      <ErrorState
        title={t("common.state.error")}
        {...(props.error === null ? {} : { detail: props.error })}
        onRetry={props.onLoadOlder}
      />
    );
  } else if (props.status === "ready") {
    body = (
      <div style={READY_STACK}>
        {props.hasMore ? (
          <div style={OLDER_ROW}>
            <Button variant="secondary" loading={props.loadingOlder} onClick={props.onLoadOlder}>
              {t("page.conversation.loadOlder")}
            </Button>
          </div>
        ) : null}
        {content}
        {/* The anchor sits at the end of the stream, not pinned to a message.
            A run carries no parent message id, so placing it anywhere else would
            be inventing a position the engine never gave -- and a line attached
            to the wrong message reads as that message's result. At the end it
            says what it means: the delegation happened during this conversation.
            Absent means the host has not answered, so nothing is drawn; an empty
            list draws nothing either, which the component decides. */}
        {props.subagents === undefined ? null : (
          <SubagentAnchor
            subagents={props.subagents}
            {...(props.onOpenTranscript === undefined ? {} : { onOpen: props.onOpenTranscript })}
          />
        )}
      </div>
    );
  } else {
    // No provider, or a host without an engine identity. This is a state, not an
    // exception: the panel shell mounts the page with no feed by design.
    body = (
      <EmptyState
        title={t("page.conversation.unavailable.title")}
        description={t("page.conversation.unavailable.description")}
        icon="info"
      />
    );
  }

  return body;
}

/**
 * The box, the one scroller and the control that returns to the newest message.
 *
 * Both presentations draw the same container: the page's own positioned box, one
 * section that scrolls, and the overlay anchored to that box rather than to the
 * window. Only the body inside the section differs, so only the body is chosen
 * per presentation.
 *
 * @param t the translator
 * @param props the feed state and the follow state
 * @param body the presentation's content, wrapped in its feed state
 * @returns the pane
 */
function paneShell(
  t: ReturnType<typeof useT>,
  props: ConversationReadingPaneProps,
  body: ReactElement,
): ReactElement {
  return (
    <div style={BODY_BOX}>
      <section
        ref={props.scrollerRef}
        aria-label={t("page.conversation.title")}
        style={PAGE_BODY}
        data-testid="conversation-scroller"
      >
        {body}
      </section>
      {props.following ? null : (
        <div style={JUMP_LAYER} data-testid="jump-layer">
          {/* Shown whenever the reader is not at the bottom, which is the only
              thing the reader needs: it says "there is more below" without
              claiming anything about whether it is new. Newness belongs to the
              tab title. */}
          <span style={JUMP_BUTTON}>
            <Button variant="secondary" onClick={props.onJumpToLatest} data-testid="jump-latest">
              {t("page.conversation.jumpLatest")}
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Render the desktop presentation's reading pane.
 *
 * The desktop shell opts in by naming `presentation="desktop"` on the page; the
 * page then mounts this component instead of
 * {@link ConversationClassicReading}. It owns the marked reading column, the one
 * scroller and the selection anchor that the column's per-message regions make
 * possible.
 *
 * @param props the feed state, the blocks and the follow state
 * @returns the pane, including the pane's one scroller
 */
export function ConversationReadingLayout(props: ConversationReadingPaneProps): ReactElement {
  const t = useT();
  const content = useRef<HTMLDivElement | null>(null);
  const selectionPort = useMemo(
    () =>
      createDomSelectionPort({
        container: () => content.current,
        ownerDocument: () => content.current?.ownerDocument ?? null,
      }),
    [],
  );
  const revision = useContentRevision(props.blocks);

  // The reader's selection is kept across the deltas that arrive while they are
  // reading. Nothing renders from this call: the hook captures on a selection
  // change and restores after the commit, so a growing answer cannot take the
  // words a reader was about to copy out from under them.
  useSelectionAnchor({ port: selectionPort, revision });
  usePrependedHistoryAnchor(props.scrollerRef, props.blocks, props.following);

  return paneShell(t, props, readingBody(t, props, desktopTurns(props, content)));
}

/**
 * Render the classic presentation's reading pane.
 *
 * The frozen shared pane: the editor webview and every host that names no
 * presentation mount this one. It is the same scroller and the same five feed
 * states as the desktop pane, with the baseline's message markup inside them, so
 * a reader's scroll position, the follow threshold and the control that returns
 * to the newest message behave exactly as they did before the desktop
 * presentation existed.
 *
 * @param props the feed state, the blocks and the follow state
 * @returns the pane, including the pane's one scroller
 */
export function ConversationClassicReading(props: ConversationReadingPaneProps): ReactElement {
  const t = useT();

  // The history anchor is the page's behaviour, not the column's: a reader
  // scrolled into the middle of the frozen reading DOM must not be moved when an
  // older page is inserted above them either.
  usePrependedHistoryAnchor(props.scrollerRef, props.blocks, props.following);

  return paneShell(t, props, readingBody(t, props, classicBlocks(props)));
}
