/**
 * The visibility lookup, case by case.
 *
 * The lookup is what stands between an approval bar and its one forbidden
 * sentence: "this belongs to the tool call shown above". If the answer is ever
 * `true` for a call the page is not drawing, that sentence becomes unreachable
 * and every request claims a card that is not there. So the cases below are the
 * ways the answer could be wrong, one per way:
 *
 * - a call that *is* drawn, which must be `true` or every bar would be silent
 *   about its own card;
 * - a call that is *not* drawn, which must be `false` -- the whole point;
 * - the two near-misses: a block that is not a tool call carrying the same id
 *   string (the answer must not come from anywhere) and a blank id (which the
 *   bar itself treats as "the engine named none", so the lookup must not answer
 *   `true` for it and make every unnamed request look related).
 *
 * The `orphan` case is asserted in the *positive* direction on purpose. An
 * orphaned block is still drawn with its id on it, so "not on screen" would be a
 * false sentence about something the reader can see.
 */

import { describe, expect, it } from "vitest";

import type { Block, ToolCallBlock } from "@haruyuki/protocol";

import { createToolCallLookup, NO_TOOL_CALLS, toolCallIdsIn } from "./tool-call-lookup.js";

/** One tool call, with the fields the lookup reads and nothing asserted about the rest. */
function call(toolCallId: string, overrides: Partial<ToolCallBlock> = {}): ToolCallBlock {
  const block: ToolCallBlock = {
    id: `block-${toolCallId}`,
    messageId: "message-1",
    runId: null,
    role: "tool",
    type: "tool_call",
    toolCallId,
    name: "Bash",
    argumentsText: '{"command":"ls"}',
    result: null,
    status: "awaiting_approval",
    orphan: false,
  };

  return Object.assign(block, overrides);
}

/** One text block, to prove a non-call block cannot answer for a call. */
function text(id: string, body: string): Block {
  return {
    id,
    messageId: "message-1",
    runId: null,
    role: "assistant",
    type: "text",
    text: body,
    flavor: "markdown",
    status: "complete",
  };
}

describe("the tool-call lookup", () => {
  it("finds the one call the list draws", () => {
    const visible = createToolCallLookup([call("call-1")]);

    expect(visible("call-1")).toBe(true);
  });

  it("does not find a call the list does not draw", () => {
    const visible = createToolCallLookup([call("call-1")]);

    expect(visible("call-2")).toBe(false);
  });

  it("finds every call when the list draws more than one", () => {
    const visible = createToolCallLookup([call("call-1"), call("call-2"), call("call-3")]);

    expect([visible("call-1"), visible("call-2"), visible("call-3")]).toEqual([true, true, true]);
  });

  it("answers nothing for an empty list", () => {
    const visible = createToolCallLookup([]);

    expect(visible("call-1")).toBe(false);
  });

  it("does not answer for an id that appears on a block that is not a tool call", () => {
    // The id string is present in the list, but no card draws it. Answering `true`
    // here would be the lookup reasoning from a stray field rather than from what
    // is on screen -- the exact substitution the bar forbids.
    const blocks: Block[] = [text("call-1", "a text block whose id happens to match")];
    const visible = createToolCallLookup(blocks);

    expect(visible("call-1")).toBe(false);
  });

  it("does not answer for a blank id", () => {
    const visible = createToolCallLookup([call("")]);

    expect(visible("")).toBe(false);
  });

  it("counts an orphaned card as drawn", () => {
    // The result arrived without its call, so the assembler marks it orphaned. The
    // card is still rendered with this id, so the honest answer is `true`.
    const visible = createToolCallLookup([call("call-1", { orphan: true })]);

    expect(visible("call-1")).toBe(true);
  });

  it("counts a card whatever its status", () => {
    // Status is about the call's progress, not about whether the page drew it.
    const visible = createToolCallLookup([
      call("pending", { status: "awaiting_approval" }),
      call("running", { status: "running" }),
      call("done", { status: "success" }),
      call("failed", { status: "error" }),
      call("partial", { status: "incomplete" }),
    ]);

    expect(["pending", "running", "done", "failed", "partial"].map((id) => visible(id))).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("collects the ids as a set", () => {
    const ids = toolCallIdsIn([call("call-1"), text("t", "body"), call("call-2")]);

    expect([...ids]).toEqual(["call-1", "call-2"]);
  });

  it("has an empty answer for a page with no cards at all", () => {
    expect(NO_TOOL_CALLS("call-1")).toBe(false);
  });
});
