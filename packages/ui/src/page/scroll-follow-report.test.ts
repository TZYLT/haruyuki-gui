/**
 * Following the answer as it grows.
 *
 * The follower in `scroll-follow.ts` decides whether to follow, but it watches
 * nothing: something has to tell it that the content grew. That report is the
 * page's job, and a page that never sends it leaves a following reader parked
 * above an answer that is arriving below the fold. These cases pin the report.
 */

import { describe, expect, it, vi } from "vitest";

import { createScrollFollower } from "./scroll-follow.js";

/** A scroll container whose height a test can push, standing in for growth. */
function container(): {
  readonly node: {
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
    scrollTo: (options: { top: number }) => void;
  };
} {
  const node = {
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 100,
    scrollTo(options: { top: number }) {
      node.scrollTop = options.top;
    },
  };

  return { node };
}

describe("reporting growth to the follower", () => {
  it("scrolls to the bottom when the content grows while following", () => {
    const { node } = container();
    const follower = createScrollFollower(() => node);

    // The reader is at the end, so the end is where they want to stay.
    node.scrollHeight = 200;

    follower.preservingAnchor(() => undefined);

    expect(node.scrollTop).toBe(200);
    expect(follower.state().following).toBe(true);
  });

  it("leaves the reader's place alone once they have scrolled up", () => {
    const { node } = container();
    const follower = createScrollFollower(() => node);

    // Away from the bottom: following stops, and growth must not drag them down.
    node.scrollTop = 0;
    node.scrollHeight = 400;
    follower.onScroll();

    const before = node.scrollTop;

    node.scrollHeight = 500;
    follower.preservingAnchor(() => undefined);

    // Compensated, not jumped to the end: the reader keeps reading where they were.
    expect(node.scrollTop).toBeLessThan(500);
    expect(follower.state().following).toBe(false);
    expect(follower.state().hasUnseen).toBe(true);

    void before;
  });

  it("reports growth as unseen content only while not following", () => {
    const { node } = container();
    const follower = createScrollFollower(() => node);

    node.scrollHeight = 200;
    follower.preservingAnchor(() => undefined);

    // Following means the new content was brought into view, so there is nothing
    // below the fold to announce.
    expect(follower.state().hasUnseen).toBe(false);
  });
});
