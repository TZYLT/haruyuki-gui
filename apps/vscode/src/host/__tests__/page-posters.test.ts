/**
 * Reaching every open document, and only the documents that are open.
 *
 * The bug this module exists to prevent is the one a single slot produces: the
 * document opened last hears everything, and the one opened first is a connected
 * page nobody posts to. That case is the first one below.
 *
 * The second bug is the one a single slot *per page* produces once a page can be
 * open twice: the second document's poster replaces the first's, and the first
 * tab keeps showing whatever it saw at mount. That is the instance cases.
 */

import { describe, expect, it, vi } from "vitest";

import { createPagePosters } from "../page-posters.js";

describe("createPagePosters", () => {
  it("tells every open page, not only the last one", () => {
    const posters = createPagePosters<string>();
    const first = vi.fn();
    const second = vi.fn();

    posters.set("conversation", null, first);
    posters.set("tree", null, second);

    posters.post("ready");

    // A single slot would leave `first` never called: still connected, still
    // showing whatever it saw at mount.
    expect(first).toHaveBeenCalledWith("ready");
    expect(second).toHaveBeenCalledWith("ready");
  });

  it("stops telling a page that closed", () => {
    const posters = createPagePosters<string>();
    const closed = vi.fn();

    posters.set("conversation", null, closed);
    posters.drop("conversation", null, closed);

    posters.post("ready");

    expect(closed).not.toHaveBeenCalled();
    expect(posters.size()).toBe(0);
  });

  it("keeps a page's replacement when its predecessor closes", () => {
    const posters = createPagePosters<string>();
    const replacement = vi.fn();
    const previous = vi.fn();

    posters.set("conversation", null, previous);
    posters.set("conversation", null, replacement);

    // A rebuild installs the new poster before it disposes the old link. Dropping
    // by key alone would delete the replacement the moment the old link closed.
    posters.drop("conversation", null, previous);
    posters.post("ready");

    expect(replacement).toHaveBeenCalledWith("ready");
  });

  it("keeps telling the other pages when one document throws", () => {
    const posters = createPagePosters<string>();
    const survivor = vi.fn();

    posters.set("tree", null, () => {
      throw new Error("the document is gone");
    });
    posters.set("conversation", null, survivor);

    // A closed document cannot receive, and the message is already lost for it.
    // The page that is still alive must not pay for that.
    expect(() => posters.post("ready")).not.toThrow();
    expect(survivor).toHaveBeenCalledWith("ready");
  });

  it("forgets every page on a teardown", () => {
    const posters = createPagePosters<string>();
    const page = vi.fn();

    posters.set("conversation", null, page);
    posters.clear();
    posters.post("ready");

    expect(page).not.toHaveBeenCalled();
    expect(posters.size()).toBe(0);
  });
});

describe("createPagePosters: two documents of one page", () => {
  it("tells both instances of a page, not only the one opened last", () => {
    const posters = createPagePosters<string>();
    const first = vi.fn();
    const second = vi.fn();

    posters.set("conversation", "conv-a", first);
    posters.set("conversation", "conv-b", second);

    posters.post("ready");

    // A slot per page would leave the first conversation on the phase it saw at
    // mount: the tab is still on screen and its document is still connected, and
    // nothing reaches it again.
    expect(first).toHaveBeenCalledWith("ready");
    expect(second).toHaveBeenCalledWith("ready");
    expect(posters.size()).toBe(2);
  });

  it("drops only the instance that closed", () => {
    const posters = createPagePosters<string>();
    const stays = vi.fn();
    const closes = vi.fn();

    posters.set("conversation", "conv-a", stays);
    posters.set("conversation", "conv-b", closes);
    posters.drop("conversation", "conv-b", closes);
    posters.post("ready");

    expect(stays).toHaveBeenCalledWith("ready");
    expect(closes).not.toHaveBeenCalled();
    expect(posters.size()).toBe(1);
  });

  it("does not let one instance's close take its replacement down", () => {
    const posters = createPagePosters<string>();
    const previous = vi.fn();
    const replacement = vi.fn();

    posters.set("conversation", "conv-a", previous);
    posters.set("conversation", "conv-b", vi.fn());
    posters.set("conversation", "conv-a", replacement);

    // Identity per slot, not merely the slot: a rebuild that replaces one
    // document must leave the other document's poster exactly as it was.
    posters.drop("conversation", "conv-a", previous);
    posters.post("ready");

    expect(replacement).toHaveBeenCalledWith("ready");
  });

  it("keeps the single-instance page out of the way of a keyed one", () => {
    const posters = createPagePosters<string>();
    const single = vi.fn();
    const keyed = vi.fn();

    posters.set("tree", null, single);
    posters.set("conversation", "conv-a", keyed);

    posters.drop("tree", null, single);
    posters.post("review");

    expect(single).not.toHaveBeenCalled();
    expect(keyed).toHaveBeenCalledWith("review");
  });

  it("counts documents rather than pages", () => {
    const posters = createPagePosters<string>();

    posters.set("conversation", "conv-a", vi.fn());
    posters.set("conversation", "conv-b", vi.fn());
    posters.set("tree", null, vi.fn());

    // A count of pages would say two here, and a teardown case would not notice
    // the third document it failed to drop.
    expect(posters.size()).toBe(3);

    posters.clear();

    expect(posters.size()).toBe(0);
  });
});
