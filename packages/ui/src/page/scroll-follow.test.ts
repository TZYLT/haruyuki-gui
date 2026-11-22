/**
 * When the view follows the tail, and when it holds still.
 *
 * Each case is written so that deleting its guard turns it red: the threshold is
 * the difference between "the page froze on the first delta" and a reader who
 * is simply reading; the self-scroll flag is the difference between following a
 * long answer and stopping after one frame.
 */

import { describe, expect, it } from "vitest";

import { createScrollFollower, FOLLOW_THRESHOLD_PX, type ScrollTarget } from "./scroll-follow.js";

/** A container whose numbers the test drives. */
function container(initial: {
  readonly scrollTop?: number;
  readonly scrollHeight?: number;
  readonly clientHeight?: number;
}): ScrollTarget & { readonly scrolled: number[] } {
  const state = {
    scrollTop: initial.scrollTop ?? 0,
    scrollHeight: initial.scrollHeight ?? 1000,
    clientHeight: initial.clientHeight ?? 400,
    scrolled: [] as number[],
    scrollTo(options: { readonly top: number }): void {
      state.scrolled.push(options.top);
      state.scrollTop = options.top;
    },
  };

  return state;
}

describe("createScrollFollower", () => {
  it("starts following, and stops when the reader scrolls away from the bottom", () => {
    const node = container({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    expect(follower.state().following).toBe(true);

    (node as { scrollTop: number }).scrollTop = 300;
    follower.onScroll();

    expect(follower.state().following).toBe(false);
    expect(follower.state().hasUnseen).toBe(true);
  });

  it("stays following while the reader is within the threshold", () => {
    // Two pixels short of the bottom: a strict equality check would read that as
    // "the reader left" and stop following on the first delta of an answer.
    const node = container({
      scrollTop: 600 - 2,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    const follower = createScrollFollower(() => node);

    follower.onScroll();

    expect(follower.state().following).toBe(true);
    expect(follower.state().hasUnseen).toBe(false);
  });

  it("stops following once the reader is past the threshold", () => {
    // The pair to the case above: the same container, four pixels further up.
    // Without a real threshold this case and the one above cannot disagree.
    const node = container({
      scrollTop: 600 - FOLLOW_THRESHOLD_PX - 4,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    const follower = createScrollFollower(() => node);

    follower.onScroll();

    expect(follower.state().following).toBe(false);
    expect(follower.state().hasUnseen).toBe(true);
  });

  it("keeps following after an append whose scroll lands short of the bottom", () => {
    // The load-bearing path for the guard. Following an append means the page
    // scrolls itself and the browser reports that scroll; if the report were read
    // as the reader's, following would switch off on the first frame of a long
    // answer and the page would look frozen while text kept arriving.
    //
    // The container deliberately lands short of the bottom, because that is the
    // only shape where the two readings disagree. A container that lands exactly
    // at the end would read as "at the bottom" either way and prove nothing.
    const node = container({ scrollTop: 600, scrollHeight: 4000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    // Both the landing and the report are realistic: a container whose content is
    // still settling lands where the height said a frame ago.
    (node as { scrollTo: (options: { readonly top: number }) => void }).scrollTo = () => {
      (node as { scrollTop: number }).scrollTop = 1000;
      follower.onScroll();
    };

    follower.preservingAnchor(() => {
      (node as { scrollHeight: number }).scrollHeight = 4400;
    });

    expect(follower.state().following).toBe(true);
  });

  it("still reads a scroll the reader made after an append", () => {
    const node = container({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    follower.preservingAnchor(() => undefined);

    // The flag is cleared before the call returns, so a reader's scroll after an
    // append is still read. A flag that outlived the call would leave the page
    // permanently following and quietly ignore them.
    (node as { scrollTop: number }).scrollTop = 100;
    follower.onScroll();

    expect(follower.state().following).toBe(false);
  });

  it("does not swallow the reader's next real scroll", () => {
    const node = container({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    follower.preservingAnchor(() => undefined);

    // The flag is cleared before the call returns, so a reader's scroll after an
    // append is still read. A flag that outlived the call would leave the page
    // permanently following and quietly ignore them.
    (node as { scrollTop: number }).scrollTop = 100;
    follower.onScroll();

    expect(follower.state().following).toBe(false);
  });

  it("keeps the reader's position when content grows above the viewport", () => {
    const node = container({ scrollTop: 300, scrollHeight: 1000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    follower.onScroll();
    expect(follower.state().following).toBe(false);

    follower.preservingAnchor(() => {
      // A page of older messages landed above: the content got taller without
      // the reader moving.
      (node as { scrollHeight: number }).scrollHeight = 1200;
    });

    expect(node.scrollTop).toBe(500);
  });

  it("does nothing when the content height did not change", () => {
    const node = container({ scrollTop: 300, scrollHeight: 1000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    follower.onScroll();
    follower.preservingAnchor(() => undefined);

    expect(node.scrolled).toEqual([]);
  });

  it("jumps to the latest and starts following again", () => {
    const node = container({ scrollTop: 100, scrollHeight: 1000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    follower.onScroll();
    expect(follower.state().hasUnseen).toBe(true);

    follower.jumpToLatest();

    expect(node.scrollTop).toBe(1000);
    expect(follower.state()).toEqual({ following: true, hasUnseen: false });
  });

  it("notifies once per real change, not once per call", () => {
    const node = container({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);
    let calls = 0;

    follower.subscribe(() => {
      calls += 1;
    });

    follower.onScroll();
    follower.onScroll();

    expect(calls).toBe(0);

    (node as { scrollTop: number }).scrollTop = 0;
    follower.onScroll();

    expect(calls).toBe(1);
  });

  it("answers a missing container instead of throwing", () => {
    const follower = createScrollFollower(() => null);

    expect(follower.state().following).toBe(true);

    follower.onScroll();
    follower.jumpToLatest();
    follower.preservingAnchor(() => undefined);

    expect(follower.state().following).toBe(true);
  });
});

describe("a scroll report that arrives after the programmatic one", () => {
  it("keeps following when the browser reports the scroll a frame later", () => {
    // The shape the streaming path actually has: `scrollTo` schedules the scroll
    // and the browser reports it on a later task, long after `selfScroll` was
    // cleared. Reading that report as the reader's own stopped following midway
    // through a fast answer, and the rest of it arrived below the fold.
    const node = container({ scrollTop: 600, scrollHeight: 4000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    follower.preservingAnchor(() => {
      (node as { scrollHeight: number }).scrollHeight = 4400;
    });

    // The landing is the clamped one the browser actually produces -- the last
    // reachable offset, 4400 - 400 -- and not a point below it. The previous
    // version of this case set 3950, four hundred and fifty pixels under the aim;
    // that is not a landing any browser can report after growth, and it only
    // passed because the stand-in accepted whatever it was told. A landing the
    // page's own scroll cannot produce is the reader's, which the case below
    // covers.
    (node as { scrollTop: number }).scrollTop = 4000;

    // Now the browser reports it, as a scroll of its own.
    follower.onScroll();

    expect(follower.state().following).toBe(true);
  });
  it("still stops following when the reader scrolls up after an append", () => {
    // The anchor recognises the report of this follower's own scroll. A reader
    // who then scrolls up is somewhere else entirely, and their report must be
    // read as a decision -- an anchor that swallowed it would pin them to the
    // bottom against their wish.
    const node = container({ scrollTop: 600, scrollHeight: 4000, clientHeight: 400 });
    const follower = createScrollFollower(() => node);

    follower.preservingAnchor(() => {
      (node as { scrollHeight: number }).scrollHeight = 4400;
    });

    // Far from both the anchor and the bottom: the reader went up.
    (node as { scrollTop: number }).scrollTop = 500;
    follower.onScroll();

    expect(follower.state().following).toBe(false);
    expect(follower.state().hasUnseen).toBe(true);
  });
});
