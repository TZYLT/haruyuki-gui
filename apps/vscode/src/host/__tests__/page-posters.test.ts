/**
 * Reaching every open page, and only the pages that are open.
 *
 * The bug this module exists to prevent is the one a single slot produces: the
 * page opened last hears everything, and the page opened first is a connected
 * document nobody posts to. That case is the first one below.
 */

import { describe, expect, it, vi } from "vitest";

import { createPagePosters } from "../page-posters.js";

describe("createPagePosters", () => {
  it("tells every open page, not only the last one", () => {
    const posters = createPagePosters<string>();
    const first = vi.fn();
    const second = vi.fn();

    posters.set("conversation", first);
    posters.set("tree", second);

    posters.post("ready");

    // A single slot would leave `first` never called: still connected, still
    // showing whatever it saw at mount.
    expect(first).toHaveBeenCalledWith("ready");
    expect(second).toHaveBeenCalledWith("ready");
  });

  it("stops telling a page that closed", () => {
    const posters = createPagePosters<string>();
    const closed = vi.fn();

    posters.set("conversation", closed);
    posters.drop("conversation", closed);

    posters.post("ready");

    expect(closed).not.toHaveBeenCalled();
    expect(posters.size()).toBe(0);
  });

  it("keeps a page's replacement when its predecessor closes", () => {
    const posters = createPagePosters<string>();
    const replacement = vi.fn();
    const previous = vi.fn();

    posters.set("conversation", previous);
    posters.set("conversation", replacement);

    // A rebuild installs the new poster before it disposes the old link. Dropping
    // by key alone would delete the replacement the moment the old link closed.
    posters.drop("conversation", previous);
    posters.post("ready");

    expect(replacement).toHaveBeenCalledWith("ready");
  });

  it("keeps telling the other pages when one document throws", () => {
    const posters = createPagePosters<string>();
    const survivor = vi.fn();

    posters.set("tree", () => {
      throw new Error("the document is gone");
    });
    posters.set("conversation", survivor);

    // A closed document cannot receive, and the message is already lost for it.
    // The page that is still alive must not pay for that.
    expect(() => posters.post("ready")).not.toThrow();
    expect(survivor).toHaveBeenCalledWith("ready");
  });

  it("forgets every page on a teardown", () => {
    const posters = createPagePosters<string>();
    const page = vi.fn();

    posters.set("conversation", page);
    posters.clear();
    posters.post("ready");

    expect(page).not.toHaveBeenCalled();
    expect(posters.size()).toBe(0);
  });
});
