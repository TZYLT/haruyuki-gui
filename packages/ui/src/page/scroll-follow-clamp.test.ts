/**
 * The follow decision across the lapse between "the page scrolled itself" and
 * "the browser says so".
 *
 * jsdom performs no layout and dispatches no scroll events, so the shape has to
 * be built: a container whose scrolling the test performs, with the clamp a real
 * browser applies -- a scroll to `scrollHeight` lands at `scrollHeight -
 * clientHeight`, never at `scrollHeight` itself.
 *
 * That clamp is what the earlier attempts at this missed. The landing is always
 * one `clientHeight` short of the target, so a rule that compares the landing
 * against the target is really comparing a container-sized quantity against a
 * constant. It matches on a short container and misses on a tall one, which is
 * why the page followed in a small window and froze in a large one.
 */

import { describe, expect, it } from "vitest";

import { createScrollFollower, type ScrollTarget } from "./scroll-follow.js";

/**
 * A container with a real browser's clamping behaviour.
 *
 * `scrollTo` refuses to land past the last scrollable offset, exactly as the
 * browser does; a stand-in that accepted any number would make every landing
 * match the target and hide the bug this file exists to pin.
 */
function clampedContainer(initial: {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}): ScrollTarget & { grow(by: number): void; moveTo(top: number): void } {
  const state = {
    scrollTop: initial.scrollTop,
    scrollHeight: initial.scrollHeight,
    clientHeight: initial.clientHeight,
    scrollTo(options: { readonly top: number }): void {
      state.scrollTop = Math.min(options.top, state.scrollHeight - state.clientHeight);
    },
    grow(by: number): void {
      state.scrollHeight += by;
    },
    /** What the reader's own scrolling does; not clamped by `scrollTo`. */
    moveTo(top: number): void {
      state.scrollTop = Math.max(0, Math.min(top, state.scrollHeight - state.clientHeight));
    },
  };

  return state;
}

describe("a late report of the scroll the page made", () => {
  it("keeps following when the container is taller than a screen and the answer grew again before the report", () => {
    // A tall window: the body is 900px, so the scroller is 900px high and the
    // answer already overflows it. The reader is at the bottom.
    const node = clampedContainer({ scrollTop: 2100, scrollHeight: 3000, clientHeight: 900 });
    const follower = createScrollFollower(() => node);

    expect(follower.state().following).toBe(true);

    // One delta arrives and the page scrolls itself to the end. The browser lands
    // at `scrollHeight - clientHeight` = 2108, one `clientHeight` short of 3008.
    follower.preservingAnchor(() => {
      node.grow(8);
    });

    expect(node.scrollTop).toBe(2108);

    // More text lands before the browser dispatches that scroll's report, which
    // is what fast output does. The report now measures 92px from the bottom.
    node.grow(92);
    follower.onScroll();

    // It is the report of the page's own scroll, not the reader leaving. Reading
    // it as a decision switched following off for the rest of the turn: the page
    // kept printing the answer below the fold and never moved again.
    expect(follower.state().following).toBe(true);
    expect(follower.state().hasUnseen).toBe(false);
  });

  it("keeps following when a tall container scrolls itself with no growth at all", () => {
    // The same shape with a scroll that is clamped but not outrun: the landing is
    // still a `clientHeight` short of the target, so any rule based on how close
    // the landing is to the target fails here too.
    const node = clampedContainer({ scrollTop: 3100, scrollHeight: 4000, clientHeight: 900 });
    const follower = createScrollFollower(() => node);

    follower.preservingAnchor(() => undefined);

    expect(node.scrollTop).toBe(3100);

    follower.onScroll();

    expect(follower.state().following).toBe(true);
    expect(follower.state().hasUnseen).toBe(false);
  });

  it("takes the bottom again when text landed before the report was dispatched", () => {
    // Recognising the report as the page's own is only half of it. The report is
    // delivered on a later task, and fast output puts more text on screen in
    // between; that text is already below the fold by the time the report is read.
    // Merely ignoring the report left the viewport where the previous scroll
    // ended, one burst behind the answer, for the rest of the turn.
    const node = clampedContainer({ scrollTop: 2100, scrollHeight: 3000, clientHeight: 900 });
    const follower = createScrollFollower(() => node);

    follower.preservingAnchor(() => {
      node.grow(8);
    });

    node.grow(92);
    follower.onScroll();

    // The report is recognised, and the end it implies is taken: nothing of the
    // answer may be left below the fold while the reader is following.
    expect(node.scrollTop).toBe(node.scrollHeight - node.clientHeight);
    expect(follower.state().following).toBe(true);
  });

  it("still stops following when the reader scrolls up above where the page left them", () => {
    // The pair to the cases above, and the reason the guard cannot simply ignore
    // every report: a reader who scrolls up is giving an instruction. The page
    // left them at 2100, so anything above that is theirs.
    const node = clampedContainer({ scrollTop: 2100, scrollHeight: 3000, clientHeight: 900 });
    const follower = createScrollFollower(() => node);

    follower.preservingAnchor(() => {
      node.grow(8);
    });

    node.moveTo(1200);
    follower.onScroll();

    expect(follower.state().following).toBe(false);
    expect(follower.state().hasUnseen).toBe(true);
  });
});
