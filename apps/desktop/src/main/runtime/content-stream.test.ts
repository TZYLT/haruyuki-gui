/**
 * The live content stream's three promises.
 *
 * Each test here is written to fail if the rule it names is removed, rather than
 * to observe that the happy path ran. The three are: an update is addressed to the
 * conversation the change names, a message that reported its close stops accepting
 * updates, and a change with no conversation is dropped rather than filed
 * somewhere.
 */

import { describe, expect, it } from "vitest";

import type { Block, ContentUpdateBody, Frame } from "@haruyuki/protocol";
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

/** One delta change carrying the given text, filed under `conversationId`. */
function delta(
  messageId: string,
  text: string,
  runSeq = 1,
  conversationId = "conv-1",
): MergerChange {
  return {
    kind: "message.delta",
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId,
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

/**
 * Collect the frames one stream produced.
 *
 * @returns the stream and the frames it emitted
 */
function collect(): {
  readonly stream: ReturnType<typeof createContentStream>;
  readonly frames: Frame[];
} {
  const frames: Frame[] = [];
  const stream = createContentStream({ send: (frame) => frames.push(frame) });

  return { stream, frames };
}

/**
 * The text one conversation's frames carried, in arrival order.
 *
 * @param bodies the frame bodies one run produced
 * @param conversationId the conversation whose frames to read
 * @returns the concatenated text, so a crossed or glued block is visible
 */
function textOf(bodies: readonly ContentUpdateBody[], conversationId: string): string {
  return bodies
    .filter((body) => body.conversationId === conversationId)
    .flatMap((body) => body.upserts)
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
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
  it("drops a change whose conversation id is empty", () => {
    const { stream, frames } = collect();

    // The merger always fills the id, so this shape only exists for a hand-built
    // change. The rule that `null` and `""` are not an address belongs to the
    // shared stream; the desktop policy just passes on what the change carries.
    stream.ingest(delta("m-1", "hello", 1, ""));

    expect(frames).toHaveLength(0);
    expect(stream.stats().dropped).toBe(1);
  });

  it("addresses a frame to the conversation the change carries", () => {
    const { stream, frames } = collect();

    stream.ingest(delta("m-1", "hello\n", 1, "conv-7"));

    expect(frames.length).toBeGreaterThan(0);

    for (const frame of frames) {
      expect(frame.ch).toBe("stream");
      expect(frame.t).toBe("content.update");
      expect((frame.body as ContentUpdateBody).conversationId).toBe("conv-7");
    }
  });

  it("keeps two conversations' changes in separate models", () => {
    const { stream, frames } = collect();

    // The same message id in two conversations: a model keyed by the window's
    // conversation would put both texts in one block, glued together.
    stream.ingest(delta("m-1", "first\n", 1, "conv-1"));
    stream.ingest(delta("m-1", "second\n", 1, "conv-2"));

    const bodies = frames.map((frame) => frame.body as ContentUpdateBody);

    expect(textOf(bodies, "conv-1")).toContain("first");
    expect(textOf(bodies, "conv-1")).not.toContain("second");
    expect(textOf(bodies, "conv-2")).toContain("second");
    expect(textOf(bodies, "conv-2")).not.toContain("first");
  });

  it("stops accepting updates for a message that reported its close", () => {
    const { stream, frames } = collect();

    stream.ingest(delta("m-1", "hello\n"));
    stream.ingest(complete("m-1"));

    const afterClose = frames.length;

    stream.ingest(delta("m-1", " more text\n", 9));

    expect(frames.length).toBe(afterClose);
    // One refused change is one drop, not one per withheld update: the counting
    // this shell has always done, kept apart from the attribution question.
    expect(stream.stats().dropped).toBe(1);
  });

  it("never throws when the model refuses a change", () => {
    const { stream } = collect();

    // A change with an unusable shape: the model answers with no updates rather
    // than an exception, and this call must survive it.
    expect(() =>
      stream.ingest({
        kind: "passthrough",
        type: "x",
        raw: {},
        conversationId: "conv-1",
      } as MergerChange),
    ).not.toThrow();
  });
});
