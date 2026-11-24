/**
 * The update an answered approval entitles a page to draw.
 *
 * Both shells have the same gap and must close it the same way: the engine sends
 * nothing between an answer and a result, so the block has to leave the approval
 * gate on the strength of the answer alone. The decision lives in one function so
 * a window and a panel cannot draw different states for the same act.
 *
 * These cases are written to fail if the rule they name is removed, not to observe
 * that the happy path ran.
 */

import type { Block, ToolCallBlock } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { answeredApprovalUpdate } from "./approval-blocks.js";

/** One tool call block, with every field the protocol declares. */
function call(overrides: Partial<ToolCallBlock> = {}): ToolCallBlock {
  return {
    id: "tool:call_1",
    messageId: "m-tool",
    runId: "run-1",
    role: "tool",
    type: "tool_call",
    toolCallId: "call_1",
    name: "Bash",
    argumentsText: "{}",
    result: null,
    status: "awaiting_approval",
    orphan: false,
    ...overrides,
  };
}

describe("answeredApprovalUpdate", () => {
  it("moves a waiting call to running when the answer permits it", () => {
    const body = answeredApprovalUpdate(
      [call()],
      { toolCallId: "call_1", approved: true },
      "conv-1",
    );

    const upsert = body?.upserts[0] as ToolCallBlock | undefined;

    expect(upsert?.status).toBe("running");
  });

  it("closes a refused call, because no result will ever arrive for it", () => {
    const body = answeredApprovalUpdate(
      [call()],
      { toolCallId: "call_1", approved: false },
      "conv-1",
    );

    const upsert = body?.upserts[0] as ToolCallBlock | undefined;

    // Terminal rather than pending: leaving it waiting would draw a spinner for a
    // call the engine has finished refusing.
    expect(upsert?.status).toBe("error");
  });

  it("files the update under the message that owns the call", () => {
    // The page applies an update by message, so a body filed under the wrong one
    // would either be dropped or rewrite a block on another turn.
    const body = answeredApprovalUpdate(
      [call({ messageId: "m-other" })],
      { toolCallId: "call_1", approved: true },
      "conv-1",
    );

    expect(body?.messageId).toBe("m-other");
  });

  it("says nothing about a call that is not waiting", () => {
    // Already running, already closed, or built from a result alone: none of them
    // has a wait on screen, and a claim that does not own a block must not rewrite
    // one -- the engine's own status is authoritative there.
    for (const status of ["running", "success", "error", "incomplete"] as const) {
      expect(
        answeredApprovalUpdate(
          [call({ status })],
          { toolCallId: "call_1", approved: true },
          "conv-1",
        ),
      ).toBeNull();
    }

    expect(
      answeredApprovalUpdate(
        [call({ orphan: true })],
        { toolCallId: "call_1", approved: true },
        "conv-1",
      ),
    ).toBeNull();
  });

  it("says nothing about a call this page never drew", () => {
    expect(
      answeredApprovalUpdate([call()], { toolCallId: "call_never_seen", approved: true }, "conv-1"),
    ).toBeNull();
  });

  it("does not close the message, because the call has started but not finished", () => {
    // `complete` tells a page to stop drawing a caret and to refuse later upserts.
    // Claiming it here would make the real result arrive as a late frame and vanish.
    const body = answeredApprovalUpdate(
      [call()],
      { toolCallId: "call_1", approved: true },
      "conv-1",
    );

    expect(body?.complete).toBe(false);
  });

  it("keeps the conversation the page is showing", () => {
    const body = answeredApprovalUpdate(
      [call()],
      { toolCallId: "call_1", approved: true },
      "conv-9",
    );

    expect(body?.conversationId).toBe("conv-9");
  });

  it("keeps the call's identity so the block is replaced in place", () => {
    const blocks: readonly Block[] = [call()];
    const body = answeredApprovalUpdate(blocks, { toolCallId: "call_1", approved: true }, "conv-1");

    const upsert = body?.upserts[0] as ToolCallBlock | undefined;

    expect(upsert?.id).toBe("tool:call_1");
    expect(upsert?.toolCallId).toBe("call_1");
  });
});
