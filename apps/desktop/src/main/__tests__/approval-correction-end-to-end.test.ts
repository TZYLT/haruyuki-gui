/**
 * The approval correction, end to end through the pieces it crosses.
 *
 * Three separate fixes were reported as done and were not, because each was tested
 * only at the layer it touched. This file follows one correction across every hop
 * a real shell puts it through -- the content model, the frame body, the renderer's
 * boundary reader, and the live store -- and asserts the block the page would draw.
 *
 * A test that stops at any single hop cannot see the defect this describes: the
 * emit was correct, the body was correct, and the store refused what it received.
 *
 * Why it does not live beside the renderer sources
 *   It drives the content model, which is a value from a package the renderer may
 *   only type-import. The real renderer never loads that value, and a test is not a
 *   reason to relax the rule; the hops are checked here, and the renderer-side
 *   pieces have their own tests next to them.
 */

import { createContentModel } from "@haruyuki/core";
import type { ContentUpdateBody, ToolCallBlock } from "@haruyuki/protocol";
import { applyUpdate, blocksOf, INITIAL_LIVE_STATE, type LiveState } from "@haruyuki/ui";
import { describe, expect, it } from "vitest";

/** The frame body the content stream would emit for one model update. */
function bodyOf(
  conversationId: string,
  update: {
    readonly messageId: string;
    readonly upserts: readonly import("@haruyuki/protocol").Block[];
    readonly removes: readonly string[];
  },
  options: { readonly complete: boolean; readonly correction?: true },
): ContentUpdateBody {
  return {
    conversationId,
    messageId: update.messageId,
    upserts: update.upserts,
    removes: update.removes,
    complete: options.complete,
    ...(options.correction === true ? { correction: true as const } : {}),
  };
}

/** A tool call the engine is asking about. */
function approvalRequest(): unknown {
  return {
    type: "approval_request_message",
    tool_call: { tool_call_id: "call_1", name: "Bash", arguments: "{}" },
  };
}

describe("one answered approval, from the engine to the block the page draws", () => {
  it("reaches the page as running, through a message that already closed", () => {
    const model = createContentModel();

    // The engine asks for approval. Its message is reported finished, which is the
    // fact that made this defect: the close arrives before the answer.
    const asked = model.ingest({
      kind: "message.final",
      conversationId: "conv-1",
      messageId: "m-tool",
      runId: "run-1",
      messageType: "approval_request_message",
      body: approvalRequest(),
      at: 1,
    } as never);

    let live: LiveState = INITIAL_LIVE_STATE;

    for (const update of asked) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: true }));
    }

    expect(blocksOf(live)).toHaveLength(1);
    // Running after the request message alone: the engine names every call that
    // way whether or not anybody will be asked. The wait begins when its own
    // pending list says so.
    expect(blocksOf(live)[0]).toMatchObject({ type: "tool_call", status: "running" });

    for (const update of model.applyPendingApprovals(["call_1"])) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: false, correction: true }));
    }

    expect(blocksOf(live)[0]).toMatchObject({ status: "awaiting_approval" });

    // The reader answers. The model moves the call, and the shell emits a correction.
    const corrected = model.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);

    expect(corrected.length).toBeGreaterThan(0);

    for (const update of corrected) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: false, correction: true }));
    }

    const drawn = blocksOf(live)[0] as ToolCallBlock | undefined;

    // This is the assertion the three earlier fixes lacked: the block a page would
    // draw, after crossing every hop.
    expect(drawn?.status).toBe("running");
    expect(live.late).toBe(0);
  });

  it("reaches the page even without the mark, because a tool row is a status", () => {
    // The mark was the first fix, and it was necessary because a tool call's
    // message closes before it is answered. It was not sufficient: the *result*
    // arrives on the same closed message with no mark, so the guard had to learn
    // the difference between prose (never grows after a close) and a status (does).
    //
    // This case carries no mark at all and must still reach `running`.
    const model = createContentModel();

    const asked = model.ingest({
      kind: "message.final",
      conversationId: "conv-1",
      messageId: "m-tool",
      runId: "run-1",
      messageType: "approval_request_message",
      body: approvalRequest(),
      at: 1,
    } as never);

    let live: LiveState = INITIAL_LIVE_STATE;

    for (const update of asked) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: true }));
    }

    const corrected = model.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);

    for (const update of corrected) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: false }));
    }

    expect(blocksOf(live)[0]).toMatchObject({ status: "running" });
    expect(live.late).toBe(0);
  });

  it("draws the result of an approved call, after the outcome", () => {
    // The other half of the reported defect: approval worked, and the card said
    // "running" forever because the result was refused for the same closed message.
    const model = createContentModel();

    const asked = model.ingest({
      kind: "message.final",
      conversationId: "conv-1",
      messageId: "m-tool",
      runId: "run-1",
      messageType: "approval_request_message",
      body: approvalRequest(),
      at: 1,
    } as never);

    let live: LiveState = INITIAL_LIVE_STATE;

    for (const update of asked) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: true }));
    }

    for (const update of model.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }])) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: false, correction: true }));
    }

    // The engine reports the outcome on the same message id, complete again.
    const finished = model.ingest({
      kind: "message.final",
      conversationId: "conv-1",
      messageId: "m-tool",
      runId: "run-1",
      messageType: "tool_return_message",
      body: {
        tool_call_id: "call_1",
        status: "success",
        tool_return: "done",
        is_error: false,
      },
      at: 2,
    } as never);

    for (const update of finished) {
      live = applyUpdate(live, bodyOf("conv-1", update, { complete: true }));
    }

    const drawn = blocksOf(live)[0] as ToolCallBlock | undefined;

    expect(drawn?.status).not.toBe("running");
    expect(drawn?.status).not.toBe("awaiting_approval");
    expect(live.late).toBe(0);
  });
});
