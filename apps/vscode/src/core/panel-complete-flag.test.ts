/**
 * What each shell tells the page about a message that has finished.
 *
 * The page uses `complete` for one thing: it stops drawing further frames under
 * an answer that already ended. Two shells that disagree about when a message is
 * finished therefore disagree about what the reader sees, and the page is the same
 * code in both.
 */

import { describe, expect, it } from "vitest";

import type { Frame } from "@haruyuki/protocol";
import type { MergerChange } from "@haruyuki/core";

import { createPanelContent } from "./panel-content.js";

/** Collect what one panel content path emits. */
function build(): {
  ingest: (change: MergerChange) => void;
  frames: Frame[];
} {
  const frames: Frame[] = [];
  const content = createPanelContent({
    emit: (_c, frame) => frames.push(frame),
    log: () => undefined,
  });

  return { ingest: content.ingest, frames };
}

/** One delta frame for a message. */
function delta(messageId: string, runSeq: number, text: string): MergerChange {
  return {
    kind: "message.delta",
    conversationId: "conv-1",
    messageId,
    runId: "run-1",
    runSeq,
    text,
    parts: [{ type: "text", text }],
    first: runSeq === 1,
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    at: runSeq,
  };
}

/** The change the assembly publishes when one message is fully received. */
function messageComplete(messageId: string, at: number): MergerChange {
  return {
    kind: "message.complete",
    conversationId: "conv-1",
    messageId,
    runId: "run-1",
    textLength: 7,
    incomplete: false,
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    at,
  };
}

describe("a message the assembly finished", () => {
  it("is marked complete for the page", () => {
    const { ingest, frames } = build();

    ingest(delta("m-1", 1, "answer "));
    ingest(messageComplete("m-1", 2));

    const bodies = frames.map(
      (frame) => (frame as { body?: { complete?: boolean } }).body?.complete,
    );

    // The page stops drawing frames under an answer once it has been told the
    // answer is finished. `message.complete` is the assembly saying exactly that.
    expect(bodies.at(-1)).toBe(true);
  });
});
