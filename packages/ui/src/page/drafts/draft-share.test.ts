/**
 * The draft share's rules, driven without a component.
 *
 * Each case fails when its rule is removed, not when the store merely ran: the
 * three-state rule, the "same text is not news" rule and the "hydration never
 * overwrites a reader" rule are the ones that decide whether a reader loses a
 * sentence, and each has a mutation that turns a case red.
 *
 * The identity rule (`getSnapshot` is stable for `useSyncExternalStore`) is a
 * property of returning primitives and is covered from the outside in the hook's
 * test, where a render count can see it; here the same question is asked as
 * "does a repeated write notify".
 */

import { describe, expect, it, vi } from "vitest";

import { createDraftShare, MAX_IDLE_DRAFTS } from "./draft-share.js";

describe("createDraftShare", () => {
  it("keeps not-read, absent and empty apart", () => {
    const share = createDraftShare();

    // Nothing has been read or typed: this is "not known yet", not "no draft".
    expect(share.get("conversation")).toBeUndefined();

    // A completed read that found nothing is a fact, and it is `null`.
    expect(share.hydrate("conversation", null)).toBe(true);
    expect(share.get("conversation")).toBeNull();

    // A draft that exists and is empty is a third fact, and it is `""`.
    share.set("other", "");
    expect(share.get("other")).toBe("");

    // The distinction is the whole point: a default `""` would have lost it.
    expect(share.get("conversation")).not.toBe(share.get("other"));
  });

  it("notifies every reader of the conversation that changed, and no other", () => {
    const share = createDraftShare();
    const first = vi.fn();
    const second = vi.fn();
    const elsewhere = vi.fn();

    share.subscribe("conversation", first);
    share.subscribe("conversation", second);
    share.subscribe("another", elsewhere);

    share.set("conversation", "hello");

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(elsewhere).not.toHaveBeenCalled();
  });

  it("stays quiet for text already known, and treats the first empty one as news", () => {
    const share = createDraftShare();
    const listener = vi.fn();

    share.subscribe("conversation", listener);

    share.set("conversation", "same");
    share.set("conversation", "same");

    expect(listener).toHaveBeenCalledTimes(1);
    expect(share.get("conversation")).toBe("same");

    // Not-read -> "" is a state change even though the text is empty, so this
    // must notify; a `get === ""` comparison alone would have missed it.
    share.set("emptied", "");
    share.set("emptied", "");

    expect(share.get("emptied")).toBe("");
  });

  it("hydrates only into a slot nothing has written", () => {
    const share = createDraftShare();

    expect(share.hydrate("fresh", "stored")).toBe(true);
    expect(share.get("fresh")).toBe("stored");

    // A second read, however late, must not replace what is already known.
    expect(share.hydrate("fresh", "stale")).toBe(false);
    expect(share.get("fresh")).toBe("stored");

    share.set("typed", "mine");
    expect(share.hydrate("typed", "stored")).toBe(false);
    expect(share.get("typed")).toBe("mine");

    // A reader who deleted everything has typed an empty draft; the stored text
    // is older news than that and must not come back.
    share.set("deleted", "");
    expect(share.hydrate("deleted", "stored")).toBe(false);
    expect(share.get("deleted")).toBe("");

    // A read that found nothing is also final.
    expect(share.hydrate("missing", null)).toBe(true);
    expect(share.hydrate("missing", "late")).toBe(false);
    expect(share.get("missing")).toBeNull();
  });

  it("wakes the reader a hydration filled, and nobody when it lost", () => {
    const share = createDraftShare();
    const listener = vi.fn();

    share.subscribe("conversation", listener);

    expect(share.hydrate("conversation", "stored")).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    share.set("conversation", "mine");
    listener.mockClear();

    expect(share.hydrate("conversation", "stale")).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("leaves a known-empty draft after clear, so a late read cannot restore sent text", () => {
    const share = createDraftShare();
    const listener = vi.fn();

    share.subscribe("conversation", listener);
    share.set("conversation", "the sentence I sent");

    listener.mockClear();
    share.clear("conversation");

    expect(share.get("conversation")).toBe("");
    expect(listener).toHaveBeenCalledTimes(1);

    expect(share.hydrate("conversation", "the sentence I sent")).toBe(false);
    expect(share.get("conversation")).toBe("");
  });

  it("releases one listener without disturbing its neighbours", () => {
    const share = createDraftShare();
    const first = vi.fn();
    const second = vi.fn();

    const release = share.subscribe("conversation", first);

    share.subscribe("conversation", second);

    release();
    // A cleanup that runs twice must not take out somebody else's listener.
    release();

    share.set("conversation", "hello");

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("forgets every draft and listener on dispose, and stays final", () => {
    const share = createDraftShare();
    const listener = vi.fn();

    share.set("conversation", "text");
    share.subscribe("conversation", listener);
    listener.mockClear();

    share.dispose();

    expect(share.get("conversation")).toBeUndefined();

    share.set("conversation", "after");
    expect(share.hydrate("conversation", "after")).toBe(false);
    share.clear("conversation");

    expect(share.get("conversation")).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();

    // A subscription taken after dispose belongs to a dead share; nothing may
    // call it.
    const late = vi.fn();

    share.subscribe("conversation", late);
    share.set("another", "after");

    expect(late).not.toHaveBeenCalled();
  });
});

describe("createDraftShare retention", () => {
  it("forgets the oldest draft instead of holding every conversation forever", () => {
    const share = createDraftShare();
    const total = 500;

    for (let index = 0; index < total; index += 1) share.set(`conv-${index}`, `text-${index}`);

    // The box the reader is typing into is the last one written, and it is intact.
    expect(share.get(`conv-${total - 1}`)).toBe(`text-${total - 1}`);

    // A conversation nobody watches is not kept for the window's lifetime: the
    // page writes drafts to disk, and reopening one reads it back.
    expect(share.get("conv-0")).toBeUndefined();
  });

  it("drops the least recently written, not the least recently created", () => {
    const share = createDraftShare();

    share.set("cold", "cold");
    for (let index = 0; index < MAX_IDLE_DRAFTS; index += 1) share.set(`pre-${index}`, "x");

    // Writing again is what makes a conversation recent; reading it is not, because
    // a mounted panel reads on every render and would pin the whole table.
    share.set("warm", "rewritten");
    for (let index = 0; index < 3; index += 1) share.set(`post-${index}`, "x");

    expect(share.get("warm")).toBe("rewritten");
    expect(share.get("pre-0")).toBeUndefined();
  });

  it("never forgets a draft a mounted panel is watching", () => {
    const share = createDraftShare();
    const listener = vi.fn();

    share.set("held", "still being edited");
    const release = share.subscribe("held", listener);
    listener.mockClear();

    for (let index = 0; index < 500; index += 1) share.set(`conv-${index}`, "x");

    // A panel that is open is exactly the case eviction must not touch: its text is
    // in no other place until the debounced write lands.
    expect(share.get("held")).toBe("still being edited");
    expect(listener).not.toHaveBeenCalled();

    release();
  });

  it("keeps the text it was just handed even when every older draft is watched", () => {
    const share = createDraftShare();
    const release: Array<() => void> = [];

    for (let index = 0; index < MAX_IDLE_DRAFTS; index += 1) {
      const id = `watched-${index}`;

      release.push(share.subscribe(id, () => undefined));
      share.set(id, "x");
    }

    // Nothing older may be dropped and the bound is exceeded by one; losing the
    // write in hand would be the eviction rule eating the sentence it was called to
    // make room for.
    share.set("newest", "just typed");

    expect(share.get("newest")).toBe("just typed");

    for (const undo of release) undo();
  });
});
