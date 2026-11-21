// @vitest-environment jsdom
/**
 * The panel's live conversation store.
 *
 * The rules under test are the ones that keep two conversations apart and stop a
 * closed message from growing again; a frame that crosses a process boundary as
 * JSON text is narrowed before it is trusted, because a payload from a newer core
 * is a version skew to ignore rather than a reason to throw inside a listener.
 */

import { describe, expect, it } from "vitest";

import type { Block, ContentUpdateBody } from "@haruyuki/protocol";

import { createPanelLiveFeed, readContentUpdate } from "../panel-live-feed.js";

/** A text block as the core sends it. */
function text(id: string, body: string, status: "streaming" | "complete"): Block {
  return { type: "text", id, role: "assistant", text: body, status } as Block;
}

/** One frame body, encoded the way it crosses the pipe. */
function wire(body: ContentUpdateBody): string {
  return JSON.stringify({ v: 1, ch: "stream", seq: 0, t: "content.update", body });
}

/** One body with the fields the reducer reads. */
function body(overrides: Partial<ContentUpdateBody> = {}): ContentUpdateBody {
  return {
    conversationId: "c-1",
    messageId: "m-1",
    upserts: [text("b-1", "hello", "streaming")],
    removes: [],
    complete: false,
    ...overrides,
  };
}

describe("reading one frame payload", () => {
  it("accepts a body the core would send", () => {
    expect(readContentUpdate(wire(body()))).toEqual(body());
  });

  it("refuses text that is not JSON", () => {
    expect(readContentUpdate("not json at all")).toBeNull();
  });

  it("refuses a frame with no body", () => {
    expect(readContentUpdate(JSON.stringify({ t: "content.update" }))).toBeNull();
  });

  it("refuses a body missing a field it would have to invent", () => {
    // Each of these would otherwise reach the reducer as `undefined` and be
    // counted as a real update for a conversation nobody named.
    expect(readContentUpdate(wire(body({ conversationId: "" })))).not.toBeNull();
    expect(readContentUpdate(JSON.stringify({ body: { messageId: "m" } }))).toBeNull();
    expect(readContentUpdate(JSON.stringify({ body: { ...body(), upserts: "one" } }))).toBeNull();
    expect(readContentUpdate(JSON.stringify({ body: { ...body(), complete: "yes" } }))).toBeNull();
  });
});

describe("the store a panel page reads", () => {
  it("assembles a growing answer into one block", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body({ upserts: [text("b-1", "Hel", "streaming")] })));
    store.receive(wire(body({ upserts: [text("b-1", "Hello", "streaming")] })));

    expect(store.getSnapshot().blocks).toHaveLength(1);
    expect(store.getSnapshot().streaming).toBe(true);
  });

  it("stops reporting a turn in flight once the close arrives", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body()));
    store.receive(wire(body({ upserts: [text("b-1", "hello", "complete")], complete: true })));

    expect(store.getSnapshot().streaming).toBe(false);
  });

  it("drops a body for a conversation the panel is not showing", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body({ conversationId: "c-2" })));

    // Somebody else's answer must never appear on this page.
    expect(store.getSnapshot().blocks).toHaveLength(0);
    expect(store.droppedForOtherConversation()).toBe(1);
  });

  it("replaces rather than appends when the conversation changes", () => {
    const store = createPanelLiveFeed(() => null);

    // Two blocks with distinct ids: if the state survived the switch, both would
    // be in the reading order and the test would count two.
    store.receive(wire(body({ conversationId: "c-1", upserts: [text("b-1", "one", "complete")] })));
    store.receive(
      wire(
        body({
          conversationId: "c-2",
          messageId: "m-2",
          upserts: [text("b-2", "two", "streaming")],
        }),
      ),
    );

    const blocks = store.getSnapshot().blocks;

    // One reading order, not two conversations interleaved.
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.id).toBe("b-2");
  });

  it("tells every listener, and stops after unsubscribe", () => {
    const store = createPanelLiveFeed(() => "c-1");
    let seen = 0;

    const off = store.subscribe(() => {
      seen += 1;
    });

    store.receive(wire(body()));
    expect(seen).toBe(1);

    off();
    store.receive(wire(body({ upserts: [text("b-1", "more", "streaming")] })));

    expect(seen).toBe(1);
  });

  it("forgets everything on reset", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body()));
    store.reset();

    expect(store.getSnapshot().blocks).toHaveLength(0);
    expect(store.getSnapshot().streaming).toBe(false);
  });
});
