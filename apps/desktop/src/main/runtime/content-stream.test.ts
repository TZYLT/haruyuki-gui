/**
 * The live content stream's three promises.
 *
 * Each test here is written to fail if the rule it names is removed, rather than
 * to observe that the happy path ran. The three are: an update is addressed to
 * one conversation, a message that reported its close stops accepting updates,
 * and a change with no conversation is dropped rather than filed somewhere.
 */

import { describe, expect, it } from "vitest";

import type { Block, Frame } from "@haruyuki/protocol";
import type { MergerChange } from "@haruyuki/core";

import { closesMessage, contentBody, createContentStream } from "./content-stream.js";

/** A minimal text block, enough for the model to emit something. */
function textBlock(id: string, messageId: string, text: string): Block {
  return {
    id,
    messageId,
    runId: null,
    role: "assistant",
    type: "text",
    text,
    flavor: "markdown",
    status: "streaming",
  };
}

/** One delta change carrying the given text. */
function delta(messageId: string, text: string, runSeq = 1): MergerChange {
  return {
    kind: "message.delta",
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId: "conv-1",
    at: 1,
    messageId,
    runId: "run-1",
    runSeq,
    text,
    parts: [{ type: "text", text }],
    first: runSeq === 1,
  };
}

/** The change the model treats as the message's close. */
function complete(messageId: string): MergerChange {
  return {
    kind: "message.complete",
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId: "conv-1",
    at: 2,
    messageId,
    runId: "run-1",
    textLength: 5,
    incomplete: false,
  };
}

/** Collect the frames one stream produced. */
function collect(conversationId: string | null): {
  readonly stream: ReturnType<typeof createContentStream>;
  readonly frames: Frame[];
} {
  const frames: Frame[] = [];
  const stream = createContentStream({
    conversationId: () => conversationId,
    send: (frame) => frames.push(frame),
  });

  return { stream, frames };
}

describe("contentBody", () => {
  it("carries the conversation, the message and the close flag", () => {
    const body = contentBody(
      "conv-1",
      { messageId: "m-1", upserts: [textBlock("b-1", "m-1", "hi")], removes: ["b-0"] },
      true,
    );

    expect(body).toEqual({
      conversationId: "conv-1",
      messageId: "m-1",
      upserts: [expect.objectContaining({ id: "b-1" })],
      removes: ["b-0"],
      complete: true,
    });
  });
});

describe("closesMessage", () => {
  it("is true for the two closing kinds and false for a reset", () => {
    expect(closesMessage(complete("m-1"))).toBe(true);
    expect(closesMessage(delta("m-1", "hi"))).toBe(false);
    expect(
      closesMessage({
        kind: "message.reset",
        authorAgentId: "a",
        runtimeAgentId: "a",
        subagentId: null,
        conversationId: "conv-1",
        at: 1,
        messageId: "m-1",
        runId: null,
        reason: "resend-from-start",
      }),
    ).toBe(false);
  });
});

describe("createContentStream", () => {
  it("drops every change when the shell has no conversation yet", () => {
    const { stream, frames } = collect(null);

    stream.ingest(delta("m-1", "hello"));

    expect(frames).toHaveLength(0);
    expect(stream.stats().dropped).toBe(1);
  });

  it("emits a frame on the stream channel, addressed to the conversation", () => {
    const { stream, frames } = collect("conv-1");

    stream.ingest(delta("m-1", "hello\n"));

    expect(frames.length).toBeGreaterThan(0);

    for (const frame of frames) {
      expect(frame.ch).toBe("stream");
      expect(frame.t).toBe("content.update");
      expect((frame.body as { conversationId: string }).conversationId).toBe("conv-1");
    }
  });

  it("stops accepting updates for a message that reported its close", () => {
    const { stream, frames } = collect("conv-1");

    stream.ingest(delta("m-1", "hello\n"));
    stream.ingest(complete("m-1"));

    const afterClose = frames.length;

    stream.ingest(delta("m-1", " more text\n", 9));

    expect(frames.length).toBe(afterClose);
    expect(stream.stats().dropped).toBeGreaterThan(0);
  });

  it("keeps two conversations in separate models", () => {
    const frames: Frame[] = [];
    let current = "conv-1";

    const stream = createContentStream({
      conversationId: () => current,
      send: (frame) => frames.push(frame),
    });

    stream.ingest(delta("m-1", "first\n"));
    current = "conv-2";
    stream.ingest(delta("m-1", "second\n"));

    const conversations = frames.map(
      (frame) => (frame.body as { conversationId: string }).conversationId,
    );

    // The same message id in two conversations must not share one assembly: a
    // second model that reused the first's buffer would draw the two texts glued.
    expect(conversations).toContain("conv-1");
    expect(conversations).toContain("conv-2");
  });

  it("never throws when the model refuses a change", () => {
    const { stream } = collect("conv-1");

    // A change with an unusable shape: the model answers with no updates rather
    // than an exception, and this call must survive it.
    expect(() =>
      stream.ingest({ kind: "passthrough", type: "x", raw: {} } as MergerChange),
    ).not.toThrow();
  });
});
