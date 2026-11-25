/**
 * The desktop's live conversation store.
 *
 * The cases here are about where a frame goes and what a reader is allowed to
 * see: one conversation's frames never surface in another's snapshot, a window
 * switching conversations does not wipe either bucket, and a pane forgetting its
 * own conversation leaves the other pane's blocks alone. The guard cases (a
 * correction for a closed message, late text) are kept because that guard is the
 * only refusal this store still performs.
 */

import type { Block, ContentUpdateBody } from "@haruyuki/protocol";
import { describe, expect, it, vi } from "vitest";

import { createLiveFeedStore } from "../live-feed-store.js";

/** One tool call block. */
function call(status: "awaiting_approval" | "running"): Block {
  return {
    id: "tool:call_1",
    messageId: "m-tool",
    runId: null,
    role: "tool",
    type: "tool_call",
    toolCallId: "call_1",
    name: "Bash",
    argumentsText: "{}",
    result: null,
    status,
    orphan: false,
  };
}

/** One text block. */
function text(
  id: string,
  messageId: string,
  content: string,
  status: "streaming" | "complete" = "streaming",
): Block {
  return {
    id,
    messageId,
    runId: null,
    role: "assistant",
    type: "text",
    text: content,
    flavor: "markdown",
    status,
  };
}

/** One update body. */
function body(overrides: Partial<ContentUpdateBody> = {}): ContentUpdateBody {
  return {
    conversationId: "conv-1",
    messageId: "m-tool",
    upserts: [call("awaiting_approval")],
    removes: [],
    complete: false,
    ...overrides,
  };
}

describe("the live feed store", () => {
  it("stores a frame under the conversation it names", () => {
    const store = createLiveFeedStore(() => "conv-1");

    store.apply(body());

    expect(store.getSnapshot("conv-1").blocks).toHaveLength(1);
    expect(store.getSnapshot().blocks).toHaveLength(1);
  });

  it("keeps two conversations' interleaved frames apart", () => {
    // The assertion this shape exists for: two conversations streaming at the same
    // time, frames interleaved, and each snapshot holding only its own blocks in
    // its own order.
    const store = createLiveFeedStore(() => "conv-1");

    store.apply(
      body({
        conversationId: "conv-1",
        messageId: "m-a",
        upserts: [text("b-a1", "m-a", "a one")],
      }),
    );
    store.apply(
      body({
        conversationId: "conv-2",
        messageId: "m-b",
        upserts: [text("b-b1", "m-b", "b one")],
      }),
    );
    store.apply(
      body({
        conversationId: "conv-1",
        messageId: "m-a",
        upserts: [text("b-a2", "m-a", "a two")],
      }),
    );
    store.apply(
      body({
        conversationId: "conv-2",
        messageId: "m-b",
        upserts: [text("b-b2", "m-b", "b two")],
      }),
    );

    expect(store.getSnapshot("conv-1").blocks.map((block) => block.id)).toEqual(["b-a1", "b-a2"]);
    expect(store.getSnapshot("conv-2").blocks.map((block) => block.id)).toEqual(["b-b1", "b-b2"]);
  });

  it("does not drop a frame for a conversation the window is not showing", () => {
    // The main process addresses every frame by the conversation its change named,
    // and this store is not allowed to second-guess that. A frame for conv-2 while
    // the window shows conv-1 is stored in conv-2's bucket -- not dropped, and not
    // re-addressed to the conversation on screen.
    const store = createLiveFeedStore(() => "conv-1");

    store.apply(body({ conversationId: "conv-2" }));

    expect(store.getSnapshot("conv-2").blocks).toHaveLength(1);
    expect(store.getSnapshot("conv-1").blocks).toHaveLength(0);
    expect(store.getSnapshot().blocks).toHaveLength(0);
  });

  it("keeps a conversation's blocks when the window switches away and back", () => {
    // The old store replaced its one model on every switch, so what arrived while
    // the reader was elsewhere was lost. A switch now reads another bucket.
    let onScreen = "conv-1";
    const store = createLiveFeedStore(() => onScreen);

    store.apply(
      body({ conversationId: "conv-1", messageId: "m-a", upserts: [text("b-a1", "m-a", "a")] }),
    );

    onScreen = "conv-2";
    store.apply(
      body({ conversationId: "conv-2", messageId: "m-b", upserts: [text("b-b1", "m-b", "b")] }),
    );

    onScreen = "conv-1";

    expect(store.getSnapshot().blocks.map((block) => block.id)).toEqual(["b-a1"]);
    expect(store.getSnapshot("conv-2").blocks.map((block) => block.id)).toEqual(["b-b1"]);
  });

  it("forgets one conversation without touching another", () => {
    // Closing one pane must not wipe the other pane's reading. Only the named
    // conversation is forgotten, and the other one's snapshot object is untouched.
    const store = createLiveFeedStore(() => "conv-1");

    store.apply(
      body({ conversationId: "conv-1", messageId: "m-a", upserts: [text("b-a1", "m-a", "a")] }),
    );
    store.apply(
      body({ conversationId: "conv-2", messageId: "m-b", upserts: [text("b-b1", "m-b", "b")] }),
    );

    const other = store.getSnapshot("conv-2");

    store.reset("conv-1");

    expect(store.getSnapshot("conv-1").blocks).toHaveLength(0);
    expect(store.getSnapshot("conv-2")).toBe(other);
  });

  it("clears every bucket when told to forget without a conversation", () => {
    const store = createLiveFeedStore(() => "conv-1");

    store.apply(
      body({ conversationId: "conv-1", messageId: "m-a", upserts: [text("b-a1", "m-a", "a")] }),
    );
    store.apply(
      body({ conversationId: "conv-2", messageId: "m-b", upserts: [text("b-b1", "m-b", "b")] }),
    );

    store.reset();

    expect(store.getSnapshot("conv-1").blocks).toHaveLength(0);
    expect(store.getSnapshot("conv-2").blocks).toHaveLength(0);
  });

  it("answers the same snapshot object until that conversation changes", () => {
    // `useSyncExternalStore` compares by identity: another conversation's frame must
    // not hand this reader a new object, or every subscriber would re-render for
    // every frame of every conversation.
    const store = createLiveFeedStore(() => "conv-1");

    store.apply(
      body({ conversationId: "conv-1", messageId: "m-a", upserts: [text("b-a1", "m-a", "a")] }),
    );

    const before = store.getSnapshot("conv-1");

    store.apply(body({ conversationId: "conv-2" }));

    expect(store.getSnapshot("conv-1")).toBe(before);
  });

  it("applies a correction aimed at a message that already closed", () => {
    // The defect: the engine asks for approval as a finished message, so the
    // correction after an answer is aimed at a closed one. The guard refused it on
    // the way through this store and the card never moved.
    const store = createLiveFeedStore(() => "conv-1", vi.fn());

    store.apply(body({ complete: true }));
    store.apply(body({ upserts: [call("running")], correction: true }));

    expect(store.getSnapshot("conv-1").blocks[0]).toMatchObject({ status: "running" });
    expect(store.getSnapshot("conv-1").late).toBe(0);
  });

  it("draws a tool result that arrives after the message closed", () => {
    // A tool's message reports its close as soon as the call is *asked*, so the
    // running state and the result each arrive for a message already closed. Both
    // are status corrections, not prose, and both must be drawn.
    const store = createLiveFeedStore(() => "conv-1", vi.fn());

    store.apply(body({ complete: true }));
    store.apply(body({ upserts: [call("running")], complete: true }));

    expect(store.getSnapshot("conv-1").blocks[0]).toMatchObject({ status: "running" });
    expect(store.getSnapshot("conv-1").late).toBe(0);
  });

  it("refuses late text in the conversation it belongs to, and says so", () => {
    // The guard still has to work, and a refusal has to be visible: a correction
    // that never arrives must not look like one that was applied and ignored. The
    // count and the log line now name the conversation, and the other one's count
    // is untouched.
    const diag = vi.fn();
    const store = createLiveFeedStore(() => "conv-1", diag);

    store.apply(
      body({
        messageId: "m-text",
        upserts: [text("b-1", "m-text", "the answer", "complete")],
        complete: true,
      }),
    );

    store.apply(
      body({
        messageId: "m-text",
        upserts: [text("b-2", "m-text", "late")],
      }),
    );

    expect(store.getSnapshot("conv-1").blocks).toHaveLength(1);
    expect(store.getSnapshot("conv-1").late).toBe(1);
    expect(store.getSnapshot("conv-2").late).toBe(0);
    expect(diag).toHaveBeenCalledWith("content.refused", {
      conversationId: "conv-1",
      messageId: "m-text",
      correction: false,
      late: 1,
    });
  });

  it("says nothing when no diagnostic sink was given", () => {
    // A store built without a sink must behave exactly as before: the diagnostic is
    // an observation, not a dependency.
    const store = createLiveFeedStore(() => "conv-1");

    expect(() => store.apply(body({ conversationId: "conv-2" }))).not.toThrow();
    expect(store.getSnapshot("conv-2").blocks).toHaveLength(1);
  });

  it("notifies subscribers when a bucket changes, and stops after unsubscribe", () => {
    const seen = vi.fn();
    const store = createLiveFeedStore(() => "conv-1");

    const off = store.subscribe(seen);

    store.apply(body({ conversationId: "conv-2" }));

    expect(seen).toHaveBeenCalledTimes(1);

    off();
    off();
    store.apply(body({ conversationId: "conv-2", messageId: "m-2", upserts: [call("running")] }));

    expect(seen).toHaveBeenCalledTimes(1);
  });
});
