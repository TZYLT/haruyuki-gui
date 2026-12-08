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
 * Why there is one drawing
 *   Both shells mount this pane: the desktop dock and the editor panel. The
 *   reading column below -- the measure, the per-message region and the
 *   two-sided alignment -- is the one conversation body, so a host draws the
 *   same DOM whichever shell it is. That is what keeps the reading position,
 *   the selection rules and the follow behaviour comparable between the two
 *   shells instead of two drawings that could drift apart.
 */

import type { Block, BlockRole, SubagentEntity } from "@haruyuki/protocol";
import {
  useEffect,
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
import { currentTopicFor, groupByMessage, type TopicBoundary } from "../message/grouping.js";
import { MessageBlockList } from "../message/index.js";
import type { ExpandedMessageIds } from "../message/index.js";
import { createDomSelectionPort, useSelectionAnchor } from "../message/use-selection-anchor.js";
import { SubagentAnchor } from "../subagent/index.js";
import { TopicCurrent, TopicDivider } from "../topic/index.js";
import { SystemReminders, type ConversationReminder } from "./system-reminder.js";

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
 * Props of the page's reading pane.
 *
 * The page hands these values to {@link ConversationReadingLayout}; the pane owns
 * how a scroll of them looks, not which conversation they describe.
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
  /** Topic dividers placed directly after a message group (trailing anchor with no later message). */
  readonly dividerAfter?: ReadonlyMap<string, string> | undefined;
  /**
   * The engine's whole topic index, when the host named one.
   *
   * The pane keeps the index rather than a precomputed open topic because it is
   * already the place that groups the blocks: pairing a block with its successor
   * (a divider) and noticing the newest block has no successor (the open topic)
   * are two readings of the same array, and splitting them across layers would
   * make one of them re-group the page.
   *
   * Absent means the host has not said, which draws no mark.
   */
  readonly topicBoundaries?: readonly TopicBoundary[] | undefined;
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
  /** Engine-injected system reminders to render inline with their turns when enabled. */
  readonly reminders?: readonly ConversationReminder[] | undefined;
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
 * Draw the page's turns: one aligned region per message.
 *
 * The reading column is the only drawing, so everything its stylesheet selects
 * on -- the marked wrapper, a `data-block-id` per message and the two-sided
 * alignment -- is written here and nowhere else.
 *
 * @param props the feed state and the blocks to draw
 * @param content the column element, which the selection anchor reads and writes
 * @returns the marked column, or the plain list when there is nothing to group
 */
function messageTurns(
  props: ConversationReadingPaneProps,
  content: RefObject<HTMLDivElement | null>,
): ReactElement {
  const groups = groupByMessage(props.blocks);
  const openTopic =
    props.topicBoundaries === undefined ? null : currentTopicFor(props.topicBoundaries, groups);

  // Nothing to group and nothing to mark: the list is drawn empty rather than
  // omitted, so a pane that has finished reading and holds no blocks keeps the
  // element its own states and tests are written against. An empty list has no
  // column to measure, so none is drawn.
  if (groups.length === 0) {
    return (
      <>
        <MessageBlockList
          blocks={props.blocks}
          expandedMessageIds={props.expandedMessageIds}
          onToggleExpanded={props.onToggleExpanded}
        />
        {props.reminders !== undefined && props.reminders.length > 0 ? (
          <SystemReminders reminders={props.reminders} show />
        ) : null}
      </>
    );
  }

  const groupIds = new Set(groups.map((group) => group.messageId));
  const remindersByMessage = new Map<string, ConversationReminder[]>();
  const unattachedReminders: ConversationReminder[] = [];

  if (props.reminders !== undefined) {
    for (const reminder of props.reminders) {
      if (reminder.messageId !== undefined && groupIds.has(reminder.messageId)) {
        const list = remindersByMessage.get(reminder.messageId);
        if (list !== undefined) {
          list.push(reminder);
        } else {
          remindersByMessage.set(reminder.messageId, [reminder]);
        }
      } else {
        unattachedReminders.push(reminder);
      }
    }
  }

  return (
    <div className="hz-reading" data-testid="conversation-reading" ref={content}>
      {groups.map((group) => {
        const role = group.blocks[0]?.role ?? "assistant";
        const title =
          props.dividerBefore === undefined ? undefined : props.dividerBefore.get(group.messageId);
        const afterTitle =
          props.dividerAfter === undefined ? undefined : props.dividerAfter.get(group.messageId);
        const openTitle = openTopic?.atMessageId === group.messageId ? openTopic.title : undefined;
        const turnReminders = remindersByMessage.get(group.messageId);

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
            {openTitle === undefined ? null : <TopicCurrent title={openTitle} />}
            {turnReminders !== undefined && turnReminders.length > 0 ? (
              <SystemReminders reminders={turnReminders} show />
            ) : null}
            <MessageBlockList
              blocks={group.blocks}
              expandedMessageIds={props.expandedMessageIds}
              onToggleExpanded={props.onToggleExpanded}
            />
            {afterTitle === undefined ? null : <TopicDivider title={afterTitle} />}
          </div>
        );
      })}
      {unattachedReminders.length > 0 ? (
        <SystemReminders reminders={unattachedReminders} show />
      ) : null}
    </div>
  );
}

/**
 * Draw one of the pane's five feed states around the reading column.
 *
 * The states are the page's, not the pane's: a wait, an empty history, a
 * failure, a readable window and an unavailable host look the same whichever
 * content sits inside them. Keeping that here is what lets the pane's states
 * stay one implementation instead of a copy per host.
 *
 * @param t the translator
 * @param props the feed state
 * @param content the blocks the pane draws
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
 * Both shells draw this same container: the page's own positioned box, one
 * section that scrolls, and the overlay anchored to that box rather than to the
 * window.
 *
 * @param t the translator
 * @param props the feed state and the follow state
 * @param body the reading column, wrapped in its feed state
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
 * Render the conversation's reading pane.
 *
 * Both shells mount this component: it owns the marked reading column, the one
 * scroller and the selection anchor that the column's per-message regions make
 * possible. A host that wants a conversation body has no other drawing to
 * choose, which is what keeps the two shells on one reading surface.
 *
 * @param props the feed state, the blocks and the follow state
 * @returns the pane, including the pane's one scroller
 */
const AUTO_LOAD_TOP_THRESHOLD_PX = 120;

/**
 * Trigger `onLoadOlder` when the reader scrolls near the top of a scrollable
 * conversation pane, while keeping the explicit button as a fallback.
 */
function useAutoLoadOlderOnScrollTop(
  scrollerRef: ConversationReadingPaneProps["scrollerRef"],
  enabled: boolean,
  onLoadOlder: () => void,
): void {
  const onLoadOlderRef = useRef(onLoadOlder);
  onLoadOlderRef.current = onLoadOlder;

  useEffect(() => {
    if (!enabled) return;

    const scroller = scrollerRef.current;
    if (scroller === null) return;

    const onScroll = (): void => {
      if (scroller.scrollHeight <= scroller.clientHeight) return;
      if (scroller.scrollTop <= AUTO_LOAD_TOP_THRESHOLD_PX) {
        onLoadOlderRef.current();
      }
    };

    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [enabled, scrollerRef]);
}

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
  useAutoLoadOlderOnScrollTop(
    props.scrollerRef,
    props.status === "ready" && props.hasMore && !props.loadingOlder,
    props.onLoadOlder,
  );

  return paneShell(t, props, readingBody(t, props, messageTurns(props, content)));
}
