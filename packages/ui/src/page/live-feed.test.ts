/**
 * The live feed's rules, driven without a component.
 *
 * Each test is written to fail if its rule is removed, rather than to observe
 * that the reducer ran: the ordering rule, the replace-in-place rule and the
 * late-frame rule are the three that decide whether a streamed answer draws
 * correctly, and each one has a mutation that turns it red.
 */

import { describe, expect, it } from "vitest";

import type { Block, ContentUpdateBody } from "@haruyuki/protocol";

import {
  applyUpdate,
  blocksOf,
  INITIAL_LIVE_STATE,
  isStreaming,
  type LiveState,
} from "./live-feed.js";

/** A text block, which is what a streamed answer is made of. */
function text(
  id: string,
  messageId: string,
  body: string,
  status: "streaming" | "complete" = "streaming",
): Block {
  return {
    id,
    messageId,
    runId: "run-1",
    role: "assistant",
    type: "text",
    text: body,
    flavor: "markdown",
    status,
  };
}

/** One frame body. */
function frame(
  messageId: string,
  upserts: readonly Block[],
  options: { readonly removes?: readonly string[]; readonly complete?: boolean } = {},
): ContentUpdateBody {
  return {
    conversationId: "conv-1",
    messageId,
    upserts,
    removes: options.removes ?? [],
    complete: options.complete ?? false,
  };
}

/** Apply a list of frames, in order. */
function applyAll(frames: readonly ContentUpdateBody[]): LiveState {
  return frames.reduce<LiveState>((state, body) => applyUpdate(state, body), INITIAL_LIVE_STATE);
}

describe("applyUpdate", () => {
  it("appends a new block in arrival order", () => {
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "one ")]),
      frame("m-1", [text("b-2", "m-1", "two")]),
    ]);

    expect(blocksOf(state).map((block) => block.id)).toEqual(["b-1", "b-2"]);
  });

  it("replaces a block in place rather than appending a second copy", () => {
    const grown = applyAll([
      frame("m-1", [text("b-1", "m-1", "hel")]),
      frame("m-1", [text("b-1", "m-1", "hello")]),
    ]);

    const blocks = blocksOf(grown);

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ id: "b-1", text: "hello" });
  });

  it("keeps a replaced block where it first appeared", () => {
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "first")]),
      frame("m-1", [text("b-2", "m-1", "second")]),
      frame("m-1", [text("b-1", "m-1", "first, grown")]),
    ]);

    expect(blocksOf(state).map((block) => block.id)).toEqual(["b-1", "b-2"]);
  });

  it("removes a block the frame names", () => {
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "a"), text("b-2", "m-1", "b")]),
      frame("m-1", [], { removes: ["b-1"] }),
    ]);

    expect(blocksOf(state).map((block) => block.id)).toEqual(["b-2"]);
  });

  it("drops a frame for a message that reported its close", () => {
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "done")]),
      frame("m-1", [], { complete: true }),
      frame("m-1", [text("b-1", "m-1", "done, then more")]),
    ]);

    expect(blocksOf(state)[0]).toMatchObject({ text: "done" });
    expect(state.late).toBe(1);
  });

  it("accepts a close frame for a message that produced no blocks", () => {
    // A tool-only turn has no text block, so "closed" cannot be inferred from
    // the block list: the close has to be recorded on its own.
    const state = applyAll([frame("m-2", [], { complete: true })]);

    expect(state.closed.has("m-2")).toBe(true);
    expect(blocksOf(state)).toHaveLength(0);
  });

  it("does not treat a repeated identical frame as a change", () => {
    const block = text("b-1", "m-1", "same");
    const once = applyUpdate(INITIAL_LIVE_STATE, frame("m-1", [block]));
    const twice = applyUpdate(once, frame("m-1", [block]));

    expect(twice).toBe(once);
  });
});

describe("isStreaming", () => {
  it("is true while a text block is still growing", () => {
    const state = applyAll([frame("m-1", [text("b-1", "m-1", "partial")])]);

    expect(isStreaming(state)).toBe(true);
  });

  it("is false once the closing frame marks the block complete", () => {
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "partial")]),
      frame("m-1", [text("b-1", "m-1", "final", "complete")], { complete: true }),
    ]);

    expect(isStreaming(state)).toBe(false);
  });
});

describe("blocksOf", () => {
  it("skips an id that was removed and never re-added", () => {
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "a")]),
      frame("m-1", [], { removes: ["b-1"] }),
    ]);

    expect(blocksOf(state)).toHaveLength(0);
  });
});
