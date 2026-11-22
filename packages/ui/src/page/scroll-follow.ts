/**
 * Following the tail of a growing conversation.
 *
 * The rule is one sentence: stay at the bottom while the reader is at the
 * bottom, and stop the moment they are not. Everything else here is about the
 * consequences of that sentence being easy to get wrong.
 *
 * Why a distance and not "is it scrolled to the end"
 *   Sub-pixel layout means the last frame before an append rarely lands exactly
 *   at `scrollHeight`. A strict equality check would stop following on the first
 *   delta of a long answer, which reads as "the page froze".
 *
 * Why the reader's own scroll is what turns following off, and a programmatic
 * one is not
 *   Following is implemented by scrolling, so a naive listener would treat its
 *   own scroll as the user leaving the bottom and switch itself off after the
 *   first append. The flag that suppresses that is set for exactly the duration
 *   of one programmatic scroll.
 *
 * Why the "jump to latest" affordance is a value rather than markup
 *   The page draws it (its position and type are page decisions), and the
 *   controller is a plain object a test can drive without a component. What the
 *   page needs is "is there anything below the fold", which is what this answers.
 *
 * Why the anchor is where the scroll *landed*, not where it was aimed
 *   A browser clamps a scroll to the last reachable offset, so a scroll to
 *   `scrollHeight` lands at `scrollHeight - clientHeight` and never at
 *   `scrollHeight`. An anchor that remembered the target therefore compared the
 *   landing against a point a whole viewport away from it: it matched on a short
 *   container and missed on a tall one, and a missed report was read as the
 *   reader leaving. That is why following died in a large window and worked in a
 *   small one, and why the failure looked like a timing bug rather than an
 *   arithmetic one. The landing is read back from the element, which is the only
 *   number that describes what actually happened.
 *
 * Why a recognised report re-asserts the bottom instead of only being ignored
 *   Ignoring it kept following alive but left the viewport where the last scroll
 *   ended. Text that arrived before the report was dispatched had grown below the
 *   fold, and nothing scrolled for it: the page stayed one burst behind while
 *   printing, which is the "cannot keep up" half of the report. Recognising the
 *   report as ours now means "the reader still wants the end", so the end is
 *   re-taken.
 */

/** How close to the bottom still counts as "at the bottom", in pixels. */
export const FOLLOW_THRESHOLD_PX = 24;

/**
 * How far above the last reachable offset a scroll report may land and still be
 * read as this follower's own.
 *
 * A report is this page's own when it sits **at or below** the offset the page
 * last put the reader at, because the page only ever scrolls downwards. A report
 * *above* that offset is the reader's, and it has to be honoured.
 *
 * The tolerance is the same distance the follower already treats as "still at the
 * bottom", so the two answers cannot disagree: a reader who moved less than
 * {@link FOLLOW_THRESHOLD_PX} is at the bottom by definition, and a reader who
 * moved further has left.
 *
 * A symmetric window is wrong here, and was the bug: with one wide enough to
 * cover a viewport's worth of doubt, a reader who scrolled up three hundred pixels
 * was read as the page's own scroll and dragged back to the end.
 */
const ANCHOR_TOLERANCE_PX = FOLLOW_THRESHOLD_PX;

/**
 * The scroll container, narrowed to what this module actually uses.
 *
 * `scrollTo` is optional on purpose: a plain element in a test environment, and
 * an older browser, may not have it. The follower then sets `scrollTop`, which
 * every scrollable element has, rather than assuming the newer method exists.
 */
export interface ScrollTarget {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  scrollTo?(options: { readonly top: number }): void;
}

/** What the page reads to decide whether to draw the affordance. */
export interface FollowState {
  /** Whether new content will scroll into view on its own. */
  readonly following: boolean;
  /** Whether there is content below the current viewport. */
  readonly hasUnseen: boolean;
}

/** The handle a page keeps for one conversation view. */
export interface ScrollFollower {
  /** Read the current state, for the page's own render. */
  state(): FollowState;
  /** Observe state changes; returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Tell the follower that the user may have scrolled. Attach to the container's `scroll`. */
  onScroll(): void;
  /**
   * Run `mutate` and compensate so content that grew above the viewport does not
   * move what the reader is looking at.
   *
   * The compensation only applies while not following: a following reader is
   * meant to move, because the new content is the point.
   *
   * @param mutate the DOM work that changes the scroll height
   */
  preservingAnchor(mutate: () => void): void;
  /** Scroll to the bottom and start following again. */
  jumpToLatest(): void;
}

/**
 * Move one container to an absolute offset.
 *
 * `scrollTo` when the element has it, `scrollTop` otherwise: the property is
 * universal, and a follower that assumed the method exists would throw inside the
 * one place a reader is watching the page move.
 *
 * @param node the container
 * @param top the offset to move to
 */
function scrollNodeTo(node: ScrollTarget, top: number): void {
  if (typeof node.scrollTo === "function") {
    node.scrollTo({ top });

    return;
  }

  (node as { scrollTop: number }).scrollTop = top;
}

/**
 * Build one follower over one scroll container.
 *
 * @param target the container; read on every call so a re-mounted node is not cached
 * @returns the handle the page keeps
 */
export function createScrollFollower(target: () => ScrollTarget | null): ScrollFollower {
  const listeners = new Set<() => void>();

  let following = true;
  let hasUnseen = false;
  /** Set for the duration of one programmatic scroll, so it is not read as the reader. */
  let selfScroll = false;
  /** Where this follower last scrolled to, so a deferred report of it is recognised. */
  let anchoredAt: number | null = null;

  function emit(): void {
    for (const listener of listeners) listener();
  }

  /** Publish a change only when the value actually moved. */
  function setState(next: FollowState): void {
    if (next.following === following && next.hasUnseen === hasUnseen) return;

    following = next.following;
    hasUnseen = next.hasUnseen;
    emit();
  }

  /** The distance from the viewport's bottom to the content's bottom, in pixels. */
  function distanceToBottom(node: ScrollTarget): number {
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }

  function scrollToBottom(node: ScrollTarget): void {
    selfScroll = true;

    try {
      const before = node.scrollTop;

      scrollNodeTo(node, node.scrollHeight);

      // The anchor is where the scroll actually landed, read back from the
      // element, not where it was aimed. A scroll to `scrollHeight` is clamped to
      // `scrollHeight - clientHeight` by every browser, so an anchor holding the
      // aim would sit a whole viewport away from the only value the element can
      // ever report -- see the note on `ANCHOR_TOLERANCE_PX`.
      //
      // Read back rather than computed as `scrollHeight - clientHeight`: a test
      // container, a nested scroller and an element with a max-height can each
      // land somewhere else, and the number that matters is the one the next
      // scroll report will repeat.
      //
      // A scroll that did not move anything is not an anchor. No report follows a
      // scroll that changed nothing, so remembering one would leave a stale anchor
      // behind -- and an anchor stays valid until a report claims it, which means
      // the *reader's* next scroll, minutes later, would be swallowed as this
      // page's own and they would be dragged back to the bottom.
      anchoredAt = node.scrollTop === before ? null : node.scrollTop;
    } finally {
      // Cleared synchronously for the flags that only have to cover this task.
      // The report itself may arrive later -- see the anchor test in `onScroll`,
      // which is what keeps a deferred report from being read as the reader's.
      selfScroll = false;
    }
  }

  return {
    state() {
      return { following, hasUnseen };
    },

    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    onScroll() {
      if (selfScroll) return;

      const node = target();

      if (node === null) return;

      // A report at or below where this follower last put the reader is the report
      // of that scroll, not the reader's own: the page only scrolls downwards, so
      // a report above it can only be the reader.
      //
      // Being ours is not the same as being up to date. Text that arrived before
      // the report was dispatched has already grown below the fold, so the end is
      // taken again rather than merely left alone: a follower that only swallowed
      // the report stayed exactly one burst behind, which is what "prints but does
      // not keep up" looks like.
      if (following && anchoredAt !== null && node.scrollTop >= anchoredAt - ANCHOR_TOLERANCE_PX) {
        anchoredAt = null;
        scrollToBottom(node);

        setState({ following: true, hasUnseen: false });

        return;
      }

      anchoredAt = null;

      const atBottom = distanceToBottom(node) <= FOLLOW_THRESHOLD_PX;

      setState({ following: atBottom, hasUnseen: !atBottom });
    },

    preservingAnchor(mutate) {
      const node = target();

      if (node === null) {
        mutate();

        return;
      }

      const before = node.scrollHeight;
      const fromBottom = distanceToBottom(node);

      mutate();

      const after = node.scrollHeight;

      // Following means "the reader wants the end", so the new content is the
      // thing to show; moving the viewport here would fight the feature.
      if (following) {
        scrollToBottom(node);

        return;
      }

      if (after === before) return;

      scrollNodeTo(node, node.scrollTop + (after - before));

      setState({ following: false, hasUnseen: fromBottom > FOLLOW_THRESHOLD_PX });
    },

    jumpToLatest() {
      const node = target();

      if (node === null) return;

      scrollToBottom(node);
      setState({ following: true, hasUnseen: false });
    },
  };
}
