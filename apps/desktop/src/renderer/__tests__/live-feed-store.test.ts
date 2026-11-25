/**
 * The desktop's live conversation store.
 *
 * The store had no test before the approval correction passed through it, which is
 * how a correction could be refused at this layer with nothing red anywhere. The
 * cases here are about the two ways a frame can fail to reach the page: aimed at
 * another conversation, or refused because its message already closed.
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
  it("draws what arrives for the conversation on screen", () => {
    const store = createLiveFeedStore(() => "conv-1");

    store.apply(body());

    expect(store.getSnapshot().blocks).toHaveLength(1);
  });

  it("drops a frame for another conversation, and says so", () => {
    // Before this, the drop was counted and never reported: a page showing the
    // wrong conversation looked exactly like one whose engine had gone quiet.
    const diag = vi.fn();
    const store = createLiveFeedStore(() => "conv-1", diag);

    store.apply(body({ conversationId: "conv-2" }));

    expect(store.getSnapshot().blocks).toHaveLength(0);
    expect(store.droppedForOtherConversation()).toBe(1);
    expect(diag).toHaveBeenCalledWith("content.dropped-conversation", {
      conversationId: "conv-2",
      onScreen: "conv-1",
    });
  });

  it("applies a correction aimed at a message that already closed", () => {
    // The defect: the engine asks for approval as a finished message, so the
    // correction after an answer is aimed at a closed one. The guard refused it on
    // the way through this store and the card never moved.
    const store = createLiveFeedStore(() => "conv-1", vi.fn());

    store.apply(body({ complete: true }));
    store.apply(body({ upserts: [call("running")], correction: true }));

    expect(store.getSnapshot().blocks[0]).toMatchObject({ status: "running" });
    expect(store.getSnapshot().late).toBe(0);
  });

  it("draws a tool result that arrives after the message closed", () => {
    // A tool's message reports its close as soon as the call is *asked*, so the
    // running state and the result each arrive for a message already closed. Both
    // are status corrections, not prose, and both must be drawn.
    const store = createLiveFeedStore(() => "conv-1", vi.fn());

    store.apply(body({ complete: true }));
    store.apply(body({ upserts: [call("running")], complete: true }));

    expect(store.getSnapshot().blocks[0]).toMatchObject({ status: "running" });
    expect(store.getSnapshot().late).toBe(0);
  });

  it("refuses late text, and says so", () => {
    // The guard still has to work, and a refusal has to be visible: a correction
    // that never arrives must not look like one that was applied and ignored.
    const diag = vi.fn();
    const store = createLiveFeedStore(() => "conv-1", diag);

    store.apply(
      body({
        messageId: "m-text",
        upserts: [
          {
            id: "b-1",
            messageId: "m-text",
            runId: null,
            role: "assistant",
            type: "text",
            text: "the answer",
            flavor: "markdown",
            status: "complete",
          },
        ],
        complete: true,
      }),
    );

    store.apply(
      body({
        messageId: "m-text",
        upserts: [
          {
            id: "b-2",
            messageId: "m-text",
            runId: null,
            role: "assistant",
            type: "text",
            text: "late",
            flavor: "markdown",
            status: "streaming",
          },
        ],
      }),
    );

    expect(store.getSnapshot().blocks).toHaveLength(1);
    expect(store.getSnapshot().late).toBe(1);
    expect(diag).toHaveBeenCalledWith("content.refused", {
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
    expect(store.droppedForOtherConversation()).toBe(1);
  });
});
