/**
 * A rail card lands on the page it declares, not on its rail id.
 *
 * The regression this pins is silent: the files card's id is `files`, its page is
 * the file tree, and opening the id drew the frame's unknown-page placeholder while
 * the card's "open as page" control looked like it worked.
 */

import { describe, expect, it } from "vitest";

import { promoteRailCard } from "../rail-promotion.js";

describe("promoteRailCard", () => {
  it("opens the page a card declares", () => {
    const opened: string[] = [];

    promoteRailCard((pageId) => opened.push(pageId), "files", "tree");

    expect(opened).toEqual(["tree"]);
  });

  it("opens the card's own id when it declares no page", () => {
    const opened: string[] = [];

    promoteRailCard((pageId) => opened.push(pageId), "usage");

    expect(opened).toEqual(["usage"]);
  });
});
