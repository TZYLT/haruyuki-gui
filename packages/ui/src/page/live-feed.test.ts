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
  hasInFlightTools,
  isStreaming,
  ORDER_HOLE_LIMIT,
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

  it("puts a resent message back where it was rather than at the end", () => {
    // A message can be resent from the start while a later one is already on
    // screen: its blocks are named in a remove list and rebuilt under the same
    // ids by the next frame. If the removal also dropped the ids from the order,
    // the step the reader saw first would jump behind every later step, and the
    // same conversation read back from history -- which keeps source order --
    // would disagree with what the live page showed.
    const state = applyAll([
      frame("step-1", [text("step-1:text:0", "step-1", "first step")]),
      frame("step-2", [text("step-2:text:0", "step-2", "second step")]),
      frame("step-1", [], { removes: ["step-1:text:0"] }),
      frame("step-1", [text("step-1:text:0", "step-1", "first step, resent")]),
    ]);

    expect(blocksOf(state).map((block) => block.id)).toEqual(["step-1:text:0", "step-2:text:0"]);
    expect(blocksOf(state)[0]).toMatchObject({ text: "first step, resent" });
  });

  it("keeps the order bounded when a removed block never comes back", () => {
    // Remembering where a removed block stood must not become a list that grows
    // with every removal for the life of a conversation.
    const state = applyAll([
      frame("m-1", [text("stays", "m-1", "kept")]),
      ...Array.from({ length: ORDER_HOLE_LIMIT * 2 }, (unused, index) => {
        void unused;

        return frame("m-1", [text(`gone-${index}`, "m-1", "temporary")]);
      }).flatMap((added) => [
        added,
        frame("m-1", [], { removes: added.upserts.map((block) => block.id) }),
      ]),
    ]);

    expect(blocksOf(state).map((block) => block.id)).toEqual(["stays"]);
    expect(state.order.length).toBeLessThanOrEqual(ORDER_HOLE_LIMIT + 1);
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
describe("hasInFlightTools", () => {
  /**
   * One tool call block in a given status.
   *
   * @param status the call's status
   * @param toolCallId which call
   * @returns the block
   */
  function toolCall(
    status: "awaiting_approval" | "running" | "success" | "error" | "incomplete",
    toolCallId = "call_1",
  ): Block {
    return {
      id: `tool:${toolCallId}`,
      messageId: "m-tool",
      runId: null,
      role: "tool",
      type: "tool_call",
      toolCallId,
      name: "Bash",
      argumentsText: "{}",
      result: null,
      status,
      orphan: false,
    };
  }

  it("is true for a call waiting for approval and for one running", () => {
    // Both are unfinished work. The distinction the page draws between them is a
    // label, not a statement that the turn is over.
    expect(hasInFlightTools([toolCall("awaiting_approval")])).toBe(true);
    expect(hasInFlightTools([toolCall("running")])).toBe(true);
  });

  it("is false once every call is terminal", () => {
    expect(hasInFlightTools([toolCall("success")])).toBe(false);
    expect(hasInFlightTools([toolCall("error")])).toBe(false);
    expect(hasInFlightTools([toolCall("incomplete")])).toBe(false);
  });

  it("is false for a page with no tool calls at all", () => {
    // A turn that only writes text is over when its text stops, and this predicate
    // must not claim otherwise.
    const state = applyAll([frame("m-1", [text("b-1", "m-1", "hello")])]);

    expect(hasInFlightTools(blocksOf(state))).toBe(false);
  });

  it("is true when any one call is still going", () => {
    const blocks = [
      toolCall("success"),
      toolCall("running", "call_2"),
      toolCall("error", "call_3"),
    ];

    expect(hasInFlightTools(blocks)).toBe(true);
  });
});

describe("a correction aimed at a message that already closed", () => {
  /**
   * One tool call block, waiting for an answer.
   *
   * @param status the call's status
   * @returns the block
   */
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

  /** The state after a tool message that closed while its call was still waiting. */
  function closedWhileWaiting(): LiveState {
    return applyAll([
      frame("m-tool", [call("awaiting_approval")]),
      // The engine asks for approval as a *finished* message, so the close arrives
      // before the reader has answered anything.
      frame("m-tool", [], { complete: true }),
    ]);
  }

  it("refuses a late text block, which is what the guard is for", () => {
    // The guard's whole purpose: a late stream update must not be drawn under a
    // finished answer. Text is the case it was written for, and it still holds.
    //
    // A tool block in the same position is *not* refused, because a tool row is a
    // status rather than prose and its status changes after the close -- see the
    // result-after-close cases below.
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "the answer")]),
      frame("m-1", [], { complete: true }),
    ]);

    const after = applyUpdate(state, frame("m-1", [text("b-2", "m-1", "late")]));

    expect(after.byId.has("b-2")).toBe(false);
    expect(after.late).toBe(1);
  });

  it("is applied when the body says it is a correction", () => {
    // The defect this closes: the shell emitted the correction and the store
    // discarded it as late, so the card kept saying it was waiting for a reader who
    // had already answered.
    const state = closedWhileWaiting();

    const after = applyUpdate(state, {
      conversationId: "conv-1",
      messageId: "m-tool",
      upserts: [call("running")],
      removes: [],
      complete: false,
      correction: true,
    });

    expect(after).not.toBe(state);
    expect(after.byId.get("tool:call_1")).toMatchObject({ status: "running" });
    expect(after.late).toBe(0);
  });

  it("is applied when the caller asks for it directly", () => {
    // The panel closes the gap in its own document and builds the body itself, so
    // it has no frame to carry the mark; `reopen` is the same permission.
    const state = closedWhileWaiting();

    const after = applyUpdate(
      state,
      {
        conversationId: "conv-1",
        messageId: "m-tool",
        upserts: [call("running")],
        removes: [],
        complete: false,
      },
      { reopen: true },
    );

    expect(after.byId.get("tool:call_1")).toMatchObject({ status: "running" });
  });

  it("does not reopen the message for later text", () => {
    // A correction applies to itself and nothing else: text arriving after it must
    // still be refused, or the guard would be disabled for that message.
    const state = applyUpdate(closedWhileWaiting(), {
      conversationId: "conv-1",
      messageId: "m-tool",
      upserts: [call("running")],
      removes: [],
      complete: false,
      correction: true,
    });

    const later = applyUpdate(state, {
      conversationId: "conv-1",
      messageId: "m-tool",
      upserts: [text("b-late", "m-tool", "continued")],
      removes: [],
      complete: false,
    });

    expect(later.byId.get("tool:call_1")).toMatchObject({ status: "running" });
    expect(later.byId.has("b-late")).toBe(false);
    expect(later.late).toBe(1);
  });
});

describe("a tool call whose message closed before its result arrived", () => {
  /**
   * One tool call block.
   *
   * @param status the call's status
   * @returns the block
   */
  function call(status: "awaiting_approval" | "running" | "success"): Block {
    return {
      id: "tool:call_1",
      messageId: "m-tool",
      runId: null,
      role: "tool",
      type: "tool_call",
      toolCallId: "call_1",
      name: "Bash",
      argumentsText: "{}",
      result: status === "success" ? "done" : null,
      status,
      orphan: false,
    };
  }

  /**
   * A tool message reported finished three times, as the engine sends it.
   *
   * The engine reports a tool's message as complete when the call is *asked*, then
   * again when it starts, then again when it returns. Every one of those frames
   * carries `complete: true`, because from the engine's side the message is a
   * finished row each time it is re-stated.
   */
  function askedThenStarted(): LiveState {
    return applyAll([
      frame("m-tool", [call("awaiting_approval")], { complete: true }),
      frame("m-tool", [call("running")], { complete: true }),
    ]);
  }

  it("draws the result that arrives after the close", () => {
    // The reported defect: approval worked and the card said "running" forever,
    // because the frame carrying the result was refused for a message that had
    // already reported its close.
    const state = applyUpdate(
      askedThenStarted(),
      frame("m-tool", [call("success")], { complete: true }),
    );

    expect(state.byId.get("tool:call_1")).toMatchObject({ status: "success" });
    expect(state.late).toBe(0);
  });

  it("still refuses text that would land under a finished answer", () => {
    // The guard's actual job, unchanged: a closed message must not grow more prose.
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "the answer")]),
      frame("m-1", [], { complete: true }),
    ]);

    const after = applyUpdate(state, frame("m-1", [text("b-2", "m-1", "and more")]));

    expect(after.byId.has("b-2")).toBe(false);
    expect(after.late).toBe(1);
  });

  it("still refuses a removal-only tail for a closed message", () => {
    const state = applyAll([
      frame("m-1", [text("b-1", "m-1", "the answer")]),
      frame("m-1", [], { complete: true }),
    ]);

    const after = applyUpdate(state, frame("m-1", [], { removes: ["b-1"] }));

    expect(after.byId.has("b-1")).toBe(true);
    expect(after.late).toBe(1);
  });
});
