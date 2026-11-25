// @vitest-environment jsdom
/**
 * The panel's live conversation store.
 *
 * The rules under test are the ones that keep two conversations apart and stop a
 * closed message from growing again; a frame that crosses a process boundary as
 * JSON text is narrowed before it is trusted, because a payload from a newer core
 * is a version skew to ignore rather than a reason to throw inside a listener.
 *
 * The bucketing cases replace the old single-slot ones. The old store dropped a
 * frame whose conversation was not on screen and reset the one model whenever the
 * conversation changed, which meant a second pane's answer could never be kept
 * and switching away and back lost whatever had arrived meanwhile. Both are now
 * ordinary because every frame is filed under the id it carries.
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

  it("files two interleaved conversations into separate buckets", () => {
    const store = createPanelLiveFeed(() => "c-1");

    // A and B take turns, exactly as two panes over one engine stream do. The
    // frame's own conversation decides the bucket; the one on screen decides
    // nothing.
    store.receive(
      wire(body({ conversationId: "c-1", upserts: [text("b-1", "one", "streaming")] })),
    );
    store.receive(
      wire(
        body({
          conversationId: "c-2",
          messageId: "m-2",
          upserts: [text("b-2", "two", "streaming")],
        }),
      ),
    );
    store.receive(
      wire(body({ conversationId: "c-1", upserts: [text("b-1", "one more", "streaming")] })),
    );
    store.receive(
      wire(
        body({
          conversationId: "c-2",
          messageId: "m-2",
          upserts: [text("b-2", "two more", "streaming")],
        }),
      ),
    );

    // Neither conversation's blocks appear in the other's snapshot.
    expect(store.getSnapshot("c-1").blocks).toEqual([text("b-1", "one more", "streaming")]);
    expect(store.getSnapshot("c-2").blocks).toEqual([text("b-2", "two more", "streaming")]);
  });

  it("keeps increments that arrive while the panel is looking at another conversation", () => {
    let onScreen = "c-1";
    const store = createPanelLiveFeed(() => onScreen);

    store.receive(wire(body({ upserts: [text("b-1", "one", "streaming")] })));

    // The reader switched to another pane; B's frames arrive next, and then one
    // for A that the panel is not currently drawing.
    onScreen = "c-2";
    store.receive(
      wire(
        body({
          conversationId: "c-2",
          messageId: "m-2",
          upserts: [text("b-2", "two", "complete")],
          complete: true,
        }),
      ),
    );
    store.receive(wire(body({ upserts: [text("b-1", "one more", "streaming")] })));

    // Back on A: the increment that arrived while away is there, not lost.
    onScreen = "c-1";
    expect(store.getSnapshot().blocks).toEqual([text("b-1", "one more", "streaming")]);
    // And B's bucket is untouched by the return.
    expect(store.getSnapshot("c-2").blocks).toEqual([text("b-2", "two", "complete")]);
  });

  it("forgets one conversation without touching the other", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body({ conversationId: "c-1" })));
    store.receive(
      wire(
        body({
          conversationId: "c-2",
          messageId: "m-2",
          upserts: [text("b-2", "two", "complete")],
          complete: true,
        }),
      ),
    );

    // A pane closes: it forgets its own conversation, never the other's.
    store.reset("c-1");

    expect(store.getSnapshot("c-1").blocks).toHaveLength(0);
    expect(store.getSnapshot("c-2").blocks).toHaveLength(1);

    // `null` names no conversation to forget, so it is a no-op rather than a
    // silent "all".
    store.reset(null);

    expect(store.getSnapshot("c-2").blocks).toHaveLength(1);
  });

  it("keeps each conversation's snapshot reference stable between its own changes", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body({ conversationId: "c-1" })));
    const first = store.getSnapshot("c-1");

    // A repeated read is the same object -- `useSyncExternalStore` compares by
    // identity and would otherwise re-render every subscriber on every read.
    expect(store.getSnapshot("c-1")).toBe(first);

    // Another conversation's frame must not replace this bucket's snapshot.
    store.receive(
      wire(
        body({
          conversationId: "c-2",
          messageId: "m-2",
          upserts: [text("b-2", "two", "complete")],
          complete: true,
        }),
      ),
    );
    expect(store.getSnapshot("c-1")).toBe(first);
    expect(store.getSnapshot("c-2")).not.toBe(first);

    // A bucket that never saw a frame answers with the shared empty constant, so
    // two idle readers are stable too.
    expect(store.getSnapshot("c-3")).toBe(store.getSnapshot("c-3"));
  });

  it("reads the on-screen conversation when no id is named", () => {
    let onScreen: string | null = "c-1";
    const store = createPanelLiveFeed(() => onScreen);

    store.receive(wire(body({ conversationId: "c-1" })));
    store.receive(
      wire(
        body({
          conversationId: "c-2",
          messageId: "m-2",
          upserts: [text("b-2", "two", "complete")],
          complete: true,
        }),
      ),
    );

    // The transitional no-argument read answers for the panel's current pane,
    // never for the other bucket.
    expect(store.getSnapshot()).toBe(store.getSnapshot("c-1"));

    onScreen = "c-2";
    expect(store.getSnapshot()).toBe(store.getSnapshot("c-2"));

    onScreen = null;
    expect(store.getSnapshot().blocks).toHaveLength(0);
  });

  it("keeps the closed-message guard, counted per conversation", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body({ upserts: [text("b-1", "done", "complete")], complete: true })));
    const closed = store.getSnapshot("c-1");

    // Prose for a message that already reported its close is late, not a
    // continuation. The guard is the model's own and stays.
    store.receive(wire(body({ upserts: [text("b-1", "late words", "streaming")] })));

    const after = store.getSnapshot("c-1");

    expect(after.blocks).toEqual(closed.blocks);
    expect(after.late).toBe(1);

    // The refusal is filed under the conversation that carried it, not under the
    // one on screen: another bucket's count is unchanged.
    expect(store.getSnapshot("c-2").late).toBe(0);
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

  it("forgets everything on a no-argument reset", () => {
    const store = createPanelLiveFeed(() => "c-1");

    store.receive(wire(body({ conversationId: "c-1" })));
    store.receive(wire(body({ conversationId: "c-2", messageId: "m-2" })));
    store.reset();

    expect(store.getSnapshot("c-1").blocks).toHaveLength(0);
    expect(store.getSnapshot("c-2").blocks).toHaveLength(0);
    expect(store.getSnapshot("c-1").streaming).toBe(false);
  });
});
