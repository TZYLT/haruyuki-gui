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
 * Why the anchor compensation is here rather than in the page
 *   Appending above the viewport moves everything the reader is looking at. The
 *   only way to keep it still is to measure the height before and after and add
 *   the difference, and that measurement belongs next to the scroll it adjusts
 *   or the two disagree about which frame they measured in.
 */

/** How close to the bottom still counts as "at the bottom", in pixels. */
export const FOLLOW_THRESHOLD_PX = 24;

/**
 * How close a scroll report has to be to this follower's own landing to be read
 * as that landing.
 *
 * The browser may deliver the report of a programmatic scroll on a later task
 * than the call that caused it, and while text streams the container grows in
 * between, so the landing can be some pixels short of where it was aimed. Wide
 * enough to cover that shortfall, narrow enough that a reader who scrolled
 * themselves is never mistaken for it.
 */
const ANCHOR_SLACK_PX = 600;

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
      const top = node.scrollHeight;

      scrollNodeTo(node, top);
      // Remember the target, not the landing: while text streams the container
      // grows between this call and the report, so the landing is short of the
      // target and the report measures that shortfall. The target is what the
      // report is recognised against.
      anchoredAt = top;
    } finally {
      // Cleared synchronously for the flags that only have to cover this task.
      // The report itself may arrive later -- see `followingAnchor` below, which
      // is what keeps a deferred report from being read as the reader's.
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

      // A report that lands where this follower last scrolled to is the report of
      // that scroll, not the reader's own. The browser may deliver it on a later
      // task than the `scrollTo` that caused it, and while text streams the
      // container grows between the two, so the landing is short of the new
      // bottom: measuring it against the threshold read the arrival as the reader
      // leaving, which switched following off for the rest of the turn.
      if (
        following &&
        anchoredAt !== null &&
        Math.abs(node.scrollTop - anchoredAt) <= ANCHOR_SLACK_PX
      ) {
        anchoredAt = null;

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
