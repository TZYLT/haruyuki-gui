/**
 * A message the engine starts over.
 *
 * The engine can send the same message id twice: a short run that closed, then a
 * full one that rebuilds it from the first piece. The close of the first run used
 * to be remembered forever, so every frame of the second run was counted as a
 * late arrival and dropped -- the reader saw only the short first run, and the
 * content of the resend never reached the page at all.
 */

import { describe, expect, it } from "vitest";

import type { Block } from "@haruyuki/protocol";
import type { MergerChange } from "@haruyuki/core";

import { createContentStream } from "./content-stream.js";

/** A minimal text block. */
function textBlock(id: string, messageId: string, text: string): Block {
  return {
    id,
    messageId,
    runId: "run-1",
    role: "assistant",
    type: "text",
    text,
    flavor: "markdown",
    status: "streaming",
  };
}

/** One streamed piece of a message. */
function delta(messageId: string, runSeq: number, text: string): MergerChange {
  return {
    kind: "message.delta",
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId: "conv-1",
    at: runSeq,
    messageId,
    runId: "run-1",
    runSeq,
    text,
    parts: [{ type: "text", text }],
    first: runSeq === 1,
  } as MergerChange;
}

/** The change the model treats as a message's close. */
function complete(messageId: string): MergerChange {
  return {
    kind: "message.complete",
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId: "conv-1",
    at: 9,
    messageId,
    runId: "run-1",
    textLength: 5,
    incomplete: false,
  } as MergerChange;
}

/** The change the assembly reports when the engine starts a message over. */
function reset(messageId: string): MergerChange {
  return {
    kind: "message.reset",
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId: "conv-1",
    at: 10,
    messageId,
    runId: "run-1",
    reason: "resend-from-start",
  } as MergerChange;
}

/** One stream and the frames it sent. */
function collect(): {
  readonly stream: ReturnType<typeof createContentStream>;
  readonly frames: unknown[];
} {
  const frames: unknown[] = [];
  const stream = createContentStream({
    conversationId: () => "conv-1",
    send: (frame) => frames.push(frame),
  });

  return { stream, frames };
}

describe("a message that comes back after closing", () => {
  it("draws the resend instead of counting it as late", () => {
    const { stream, frames } = collect();

    // The first run: one piece, then its close.
    stream.ingest(delta("m-1", 1, "sub"));
    stream.ingest(complete("m-1"));

    const beforeResend = frames.length;

    // The engine starts the same message over and rebuilds it.
    stream.ingest(reset("m-1"));
    stream.ingest(delta("m-1", 1, "The sub agent completed successfully"));
    stream.ingest(delta("m-1", 2, " and returned"));

    expect(frames.length).toBeGreaterThan(beforeResend);
    expect(stream.stats().dropped).toBe(0);
  });

  it("still refuses a late frame that arrives after the close", () => {
    const { stream } = collect();

    stream.ingest(delta("m-1", 1, "done"));
    stream.ingest(complete("m-1"));

    // No reset: this is the engine's final row arriving after the assembly's own
    // close. Drawing it would put text under a finished answer.
    stream.ingest(delta("m-1", 2, "late"));

    expect(stream.stats().dropped).toBe(1);
  });
});
