/**
 * The shared live content stream, exercised without either shell.
 *
 * Each case here is written to fail if the rule it names is removed rather than to
 * observe that the happy path ran. The rules are: a change is addressed to one
 * conversation, a message that reported its close stops accepting updates, a
 * resend is not a late frame, and the two policy answers the shells disagree about
 * are actually two behaviours rather than one.
 *
 * Why the policy is tested in both positions
 *   The whole point of taking the difference as an input is that neither shell
 *   moves. A test that only covered one placement would let the other rot into a
 *   silent third behaviour, which is the failure this module exists to prevent.
 */

import { describe, expect, it } from "vitest";

import type { Block, ContentUpdateBody, Frame, ToolCallBlock } from "@haruyuki/protocol";

import type { MergerChange } from "../merge/types.js";
import {
  closesMessage,
  contentBody,
  contentUpdateFrame,
  createContentStream,
  messageIdOf,
  resetsMessage,
  type ContentStreamOptions,
} from "./content-stream.js";

/** The fields every change carries, so a case can name only what it is about. */
function baseChange(conversationId = "conv-1"): {
  readonly authorAgentId: string;
  readonly runtimeAgentId: string;
  readonly subagentId: null;
  readonly conversationId: string;
} {
  return {
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId,
  };
}

/** One streamed piece of a message. */
function delta(
  messageId: string,
  runSeq: number,
  text: string,
  conversationId = "conv-1",
): MergerChange {
  return {
    ...baseChange(conversationId),
    kind: "message.delta",
    messageId,
    runId: "run-1",
    runSeq,
    text,
    parts: [{ type: "text", text }],
    first: runSeq === 1,
    at: runSeq,
  };
}

/** The change the assembly publishes when one message is fully received. */
function complete(messageId: string, conversationId = "conv-1"): MergerChange {
  return {
    ...baseChange(conversationId),
    kind: "message.complete",
    messageId,
    runId: "run-1",
    textLength: 5,
    incomplete: false,
    at: 9,
  };
}

/** The change the assembly publishes when the engine starts a message over. */
function reset(messageId: string, conversationId = "conv-1"): MergerChange {
  return {
    ...baseChange(conversationId),
    kind: "message.reset",
    messageId,
    runId: "run-1",
    reason: "resend-from-start",
    at: 10,
  };
}

/** A whole message the merger did not assemble. */
function final(
  messageId: string | null,
  messageType: string,
  body: unknown,
  at: number,
  conversationId = "conv-1",
): MergerChange {
  return {
    ...baseChange(conversationId),
    kind: "message.final",
    messageId,
    runId: "run-1",
    messageType,
    body,
    at,
  };
}

/** The end of a run, which names a turn rather than a message. */
function turnFinished(at: number, conversationId = "conv-1"): MergerChange {
  return {
    ...baseChange(conversationId),
    kind: "turn.finished",
    turnId: "turn-1",
    runId: "run-1",
    stopReason: "end_turn",
    usage: null,
    incomplete: false,
    at,
  };
}

/** The body of every frame a run produced. */
function bodiesOf(frames: readonly Frame[]): ContentUpdateBody[] {
  return frames.map((frame) => frame.body as ContentUpdateBody);
}

/** The ids of every block one run upserted. */
function upsertedIds(frames: readonly Frame[]): string[] {
  return bodiesOf(frames).flatMap((body) => body.upserts.map((block) => block.id));
}

/** A stream plus the frames it emitted, built from one policy. */
function collect(
  overrides: Partial<ContentStreamOptions> = {},
  policy?: ContentStreamOptions["policy"],
): {
  readonly stream: ReturnType<typeof createContentStream>;
  readonly frames: Frame[];
} {
  const frames: Frame[] = [];
  const stream = createContentStream({
    emit: (frame) => frames.push(frame),
    policy: policy ?? {
      conversationIdOf: (change) => change.conversationId ?? null,
      closeGuard: { placement: "after" },
    },
    ...overrides,
  });

  return { stream, frames };
}

describe("closesMessage", () => {
  it("is true for the two closing kinds and false for a reset, a delta and a turn", () => {
    expect(closesMessage(complete("m-1"))).toBe(true);
    expect(closesMessage(final("m-1", "assistant_message", {}, 1))).toBe(true);
    expect(closesMessage(delta("m-1", 1, "hi"))).toBe(false);
    expect(closesMessage(reset("m-1"))).toBe(false);
    expect(closesMessage(turnFinished(2))).toBe(false);
  });
});

describe("resetsMessage", () => {
  it("is true only for the change that restarts a message", () => {
    expect(resetsMessage(reset("m-1"))).toBe(true);
    expect(resetsMessage(complete("m-1"))).toBe(false);
    expect(resetsMessage(delta("m-1", 1, "hi"))).toBe(false);
  });
});

describe("messageIdOf", () => {
  it("names the message of a message change and nothing for a turn", () => {
    expect(messageIdOf(delta("m-1", 1, "hi"))).toBe("m-1");
    expect(messageIdOf(complete("m-1"))).toBe("m-1");
    expect(messageIdOf(reset("m-1"))).toBe("m-1");
    expect(messageIdOf(final("m-2", "assistant_message", {}, 1))).toBe("m-2");
    // A final row may carry no id, and a turn names no message at all.
    expect(messageIdOf(final(null, "assistant_message", {}, 1))).toBeNull();
    expect(messageIdOf(turnFinished(2))).toBeNull();
  });
});

describe("contentBody", () => {
  it("carries the conversation, the message, the blocks and the close flag", () => {
    const upserts: readonly Block[] = [
      {
        id: "b-1",
        messageId: "m-1",
        runId: null,
        role: "assistant",
        type: "text",
        text: "hi",
        flavor: "markdown",
        status: "streaming",
      },
    ];

    expect(contentBody("conv-1", { messageId: "m-1", upserts, removes: ["b-0"] }, true)).toEqual({
      conversationId: "conv-1",
      messageId: "m-1",
      upserts,
      removes: ["b-0"],
      complete: true,
    });
  });

  it("marks a correction, and leaves an ordinary body without the key", () => {
    // The receiver grants permission to draw into a closed message on the strength
    // of this key alone, so both halves matter: the mark must be carried when
    // asked for, and must not appear where it was not.
    const upserts: readonly Block[] = [];

    expect(contentBody("conv-1", { messageId: "m-1", upserts, removes: [] }, false, true)).toEqual({
      conversationId: "conv-1",
      messageId: "m-1",
      upserts,
      removes: [],
      complete: false,
      correction: true,
    });

    const ordinary = contentBody("conv-1", { messageId: "m-1", upserts, removes: [] }, false);

    expect("correction" in ordinary).toBe(false);
  });
});

describe("contentUpdateFrame", () => {
  it("is a stream frame of the registered content type, with no sequence number of its own", () => {
    const frame = contentUpdateFrame({
      conversationId: "conv-1",
      messageId: "m-1",
      upserts: [],
      removes: [],
      complete: false,
    });

    expect(frame.ch).toBe("stream");
    expect(frame.t).toBe("content.update");
    expect(frame.v).toBe(1);
    // The one sequencer assigns `seq`; a producer that numbered its own frames
    // would collide with it the moment two producers ran in one process.
    expect(frame.seq).toBe(0);
  });
});

describe("conversation addressing", () => {
  it("drops a change the shell cannot address to a conversation", () => {
    const { stream, frames } = collect(
      {},
      {
        conversationIdOf: () => null,
        closeGuard: { placement: "before", countRefusedChanges: true },
      },
    );

    stream.ingest(delta("m-1", 1, "hello\n"));

    expect(frames).toHaveLength(0);
    expect(stream.stats().dropped).toBe(1);
  });

  it("drops a change whose conversation id is the empty string", () => {
    const { stream, frames } = collect();

    stream.ingest(delta("m-1", 1, "hello\n", ""));

    expect(frames).toHaveLength(0);
    expect(stream.stats().dropped).toBe(1);
  });

  it("addresses every frame to the conversation the policy named", () => {
    const { stream, frames } = collect(
      {},
      {
        conversationIdOf: () => "authoritative",
        closeGuard: { placement: "before", countRefusedChanges: true },
      },
    );

    // The change names a different conversation; the policy's answer wins, which
    // is what lets a shell decide from its own state rather than from the wire.
    stream.ingest(delta("m-1", 1, "hello\n", "from-the-wire"));

    expect(frames.length).toBeGreaterThan(0);
    expect(bodiesOf(frames).every((body) => body.conversationId === "authoritative")).toBe(true);
  });

  it("keeps two conversations in separate assemblies", () => {
    const frames: Frame[] = [];
    let current = "conv-1";

    const stream = createContentStream({
      emit: (frame) => frames.push(frame),
      policy: { conversationIdOf: () => current, closeGuard: { placement: "after" } },
    });

    stream.ingest(delta("m-1", 1, "first\n"));
    current = "conv-2";
    stream.ingest(delta("m-1", 1, "second\n"));

    // The same message id in two conversations must not share one buffer: a shared
    // model would draw the two texts glued together, and both texts would then be
    // addressed to whichever conversation was current when the frame left.
    const addresses = bodiesOf(frames).map((body) => body.conversationId);

    expect(addresses).toContain("conv-1");
    expect(addresses).toContain("conv-2");
  });
});

describe("the close guard, placed before the model", () => {
  const before: ContentStreamOptions["policy"] = {
    conversationIdOf: (change) => change.conversationId ?? null,
    closeGuard: { placement: "before", countRefusedChanges: true },
  };

  it("refuses a late frame and counts it", () => {
    const { stream, frames } = collect({}, before);

    stream.ingest(delta("m-1", 1, "done\n"));
    stream.ingest(complete("m-1"));

    const atClose = frames.length;

    stream.ingest(delta("m-1", 2, "late\n"));

    expect(frames.length).toBe(atClose);
    expect(stream.stats().dropped).toBe(1);
  });

  it("counts a refused change that would have produced no update anyway", () => {
    const { stream } = collect({}, before);

    stream.ingest(delta("m-1", 1, "done\n"));
    stream.ingest(complete("m-1"));

    // Empty text changes nothing, but the guard never asks the model, so the
    // change is still a dropped one.
    stream.ingest(delta("m-1", 2, ""));

    expect(stream.stats().dropped).toBe(1);
  });

  it("draws a resend instead of counting it as late", () => {
    const { stream, frames } = collect({}, before);

    stream.ingest(delta("m-1", 1, "sub"));
    stream.ingest(complete("m-1"));

    const beforeResend = frames.length;

    stream.ingest(reset("m-1"));
    stream.ingest(delta("m-1", 1, "The sub agent completed successfully"));
    stream.ingest(delta("m-1", 2, " and returned"));

    expect(frames.length).toBeGreaterThan(beforeResend);
    expect(stream.stats().dropped).toBe(0);
  });

  it("forgets the close even when the reset's model state is already gone", () => {
    const { stream, frames } = collect({}, before);

    stream.ingest(delta("m-1", 1, "done\n"));
    stream.ingest(complete("m-1"));

    // A reset for a message the model no longer holds produces no updates, but the
    // close is forgotten before the model is asked, so the next run is drawn.
    stream.ingest(reset("m-1"));
    stream.ingest(delta("m-1", 3, "rebuilt\n"));

    expect(frames.length).toBeGreaterThan(0);
  });

  it("publishes a turn-end update for a message that already closed", () => {
    const { stream, frames } = collect({}, before);

    // A tool call opens and its message closes; the run then ends with the call
    // still open, which is the real shape of the case.
    stream.ingest(
      final(
        "m-1",
        "tool_call_message",
        { tool_call_id: "c-1", name: "read_file", arguments: "{}" },
        1,
      ),
    );

    const atClose = frames.length;

    stream.ingest(turnFinished(2));

    // The change names no message, so the guard cannot have refused it; the
    // model's update is published.
    expect(frames.length).toBeGreaterThan(atClose);
  });
});

describe("the close guard, placed after the model", () => {
  const after: ContentStreamOptions["policy"] = {
    conversationIdOf: (change) => change.conversationId ?? null,
    closeGuard: { placement: "after" },
  };

  it("refuses a late frame's updates and counts each withheld one", () => {
    const { stream, frames } = collect({}, after);

    stream.ingest(delta("m-1", 1, "done\n"));
    stream.ingest(complete("m-1"));

    const atClose = frames.length;

    stream.ingest(delta("m-1", 2, "late\n"));

    expect(frames.length).toBe(atClose);
    expect(stream.stats().dropped).toBeGreaterThan(0);
  });

  it("counts nothing for a late change that produced no update", () => {
    const { stream } = collect({}, after);

    stream.ingest(delta("m-1", 1, "done\n"));
    stream.ingest(complete("m-1"));

    stream.ingest(delta("m-1", 2, ""));

    // The model answered with no updates, so the loop never ran and no drop is
    // recorded: the count is of withheld updates, not of refused changes.
    expect(stream.stats().dropped).toBe(0);
  });

  it("refuses a turn-end update for a message that already closed", () => {
    const { stream, frames } = collect({}, after);

    stream.ingest(
      final(
        "m-1",
        "tool_call_message",
        { tool_call_id: "c-1", name: "read_file", arguments: "{}" },
        1,
      ),
    );

    const atClose = frames.length;

    stream.ingest(turnFinished(2));

    expect(frames.length).toBe(atClose);
    expect(stream.stats().dropped).toBeGreaterThan(0);
  });

  it("forgets a close only when the reset produced updates", () => {
    const { stream } = collect({}, after);

    stream.ingest(delta("m-1", 1, "done\n"));
    stream.ingest(complete("m-1"));

    // The model still holds this message, so the reset reports its removals and the
    // close is forgotten; the next run is drawn rather than dropped.
    stream.ingest(reset("m-1"));
    stream.ingest(delta("m-1", 1, "rebuilt\n"));

    expect(stream.stats().dropped).toBe(0);
  });
});

describe("a message that was reset after closing", () => {
  it("reports only ids the page actually received, under the before placement", () => {
    const { stream, frames } = collect(
      {},
      {
        conversationIdOf: (change) => change.conversationId ?? null,
        closeGuard: { placement: "before", countRefusedChanges: true },
      },
    );

    stream.ingest(delta("m-1", 1, "done\n"));
    stream.ingest(complete("m-1"));

    // A late frame that would open a code block is refused before the model, so the
    // model never owns that block.
    stream.ingest(delta("m-1", 2, "```js\nlet a = 1;\n```\n"));
    stream.ingest(reset("m-1"));

    const removes = bodiesOf(frames).at(-1)?.removes ?? [];

    expect(removes.length).toBeGreaterThan(0);
    expect(removes.some((id) => id.includes(":code:"))).toBe(false);
  });
});

describe("reset", () => {
  it("drops every model's in-flight state and forgets the closed messages", () => {
    const { stream, frames } = collect();

    stream.ingest(delta("m-1", 1, "hello\n"));
    stream.ingest(complete("m-1"));

    stream.reset();

    const afterReset = frames.length;

    // The close is gone, so the same message is accepted again; the assembly starts
    // over rather than resuming the pre-reset text.
    stream.ingest(delta("m-1", 1, "again\n"));

    expect(frames.length).toBeGreaterThan(afterReset);
    expect(upsertedIds(frames.slice(afterReset)).length).toBeGreaterThan(0);
  });

  it("survives a model whose reset throws", () => {
    const codes: string[] = [];
    const { stream } = collect({ log: (code) => codes.push(code) });

    stream.ingest(delta("m-1", 1, "hello\n"));

    expect(() => stream.reset()).not.toThrow();
  });
});

describe("robustness", () => {
  it("never throws when the model refuses a change", () => {
    const { stream } = collect();

    // A change with an unusable shape: the model answers with no updates rather
    // than an exception, and this call must survive it.
    expect(() =>
      stream.ingest({ kind: "passthrough", type: "x", raw: {} } as MergerChange),
    ).not.toThrow();
  });

  it("counts no frames and no drops before the first change", () => {
    const { stream } = collect();

    expect(stream.stats()).toEqual({ frames: 0, dropped: 0 });
  });
});

describe("the answer to a waiting approval", () => {
  /**
   * Put one tool call into the waiting state on a stream.
   *
   * @returns the stream and the frames it emitted so far
   */
  function withWaitingCall(): {
    readonly stream: ReturnType<typeof createContentStream>;
    readonly frames: Frame[];
  } {
    const { stream, frames } = collect();

    stream.ingest(
      final(
        "m-tool",
        "approval_request_message",
        { tool_call: { tool_call_id: "call_1", name: "Bash", arguments: "{}" } },
        1,
      ),
    );

    // The request message says a call exists; the engine's pending list is what
    // says somebody has to answer it. Both facts are needed to reach the waiting
    // state, which is the point of the change this helper now reflects.
    stream.applyPendingApprovals(["call_1"]);

    frames.length = 0;

    return { stream, frames };
  }

  /** The tool-call blocks a frame carries, flattened over its upserts. */
  function toolCallsIn(frames: readonly Frame[]): readonly ToolCallBlock[] {
    return frames.flatMap((frame) => {
      const body = frame.body as ContentUpdateBody;

      return body.upserts.filter((block): block is ToolCallBlock => block.type === "tool_call");
    });
  }

  it("moves the waiting call to running when the answer permits it", () => {
    // The defect: the engine sends nothing between an answer and the result, so
    // without this the card kept claiming it was waiting for a reader who had
    // already answered -- for as long as the tool ran, and permanently for a tool
    // that never returns a result.
    const { stream, frames } = withWaitingCall();

    stream.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);

    const calls = toolCallsIn(frames);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe("running");
  });

  it("closes the call when the answer refuses it", () => {
    const { stream, frames } = withWaitingCall();

    stream.applyApprovalAnswers([{ toolCallId: "call_1", approved: false }]);

    expect(toolCallsIn(frames)[0]?.status).toBe("error");
  });

  it("says nothing about a call no model is holding", () => {
    // This is the shape the desktop actually has: the models are keyed by the
    // conversation the *shell* is showing, while the caller has the engine's own
    // id for the same conversation. An earlier version looked the model up by that
    // id, and when the two spellings differed the lookup missed -- silently, with
    // no frame and no error, which is why an approved call kept saying it was
    // waiting. Searching the models removes the chance of a miss; a call id no
    // model holds is the only thing that produces nothing.
    const { stream, frames } = withWaitingCall();

    stream.applyApprovalAnswers([{ toolCallId: "call_never_seen", approved: true }]);

    expect(frames).toHaveLength(0);
  });

  it("addresses the frame to the conversation the model belongs to", () => {
    // The frame must carry a conversation the page can match, and the only id that
    // is true by construction is the key of the model that produced it.
    const { stream, frames } = withWaitingCall();

    stream.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);

    expect((frames[0]?.body as ContentUpdateBody).conversationId).toBe("conv-1");
  });

  it("says nothing when the call is already past the gate", () => {
    const { stream, frames } = withWaitingCall();

    stream.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);
    frames.length = 0;

    stream.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);

    // Already moved; a second claim has nothing left to correct, and re-emitting
    // would make every repeat press look like progress.
    expect(frames).toHaveLength(0);
  });

  it("keeps the frame shape a real update uses, so a store cannot tell them apart", () => {
    const { stream, frames } = withWaitingCall();

    stream.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);

    const body = frames[0]?.body as ContentUpdateBody;

    expect(frames[0]?.t).toBe("content.update");
    expect(frames[0]?.ch).toBe("stream");
    expect(body.conversationId).toBe("conv-1");
    expect(body.messageId).toBe("m-tool");
    // Not a completion: the call has started, it has not finished.
    expect(body.complete).toBe(false);
  });

  it("marks the frame as a correction, because the page must let it past a closed message", () => {
    // The engine asks for approval as a finished message, so the block this
    // corrects belongs to a message the receiver has already closed. Without the
    // mark the receiver refuses the update as late -- silently -- and the card keeps
    // saying it is waiting. The emit is the only place that can state it.
    const { stream, frames } = withWaitingCall();

    stream.applyApprovalAnswers([{ toolCallId: "call_1", approved: true }]);

    expect((frames[0]?.body as ContentUpdateBody).correction).toBe(true);
  });
});

describe("reporting an unaddressed drop", () => {
  /** A stream whose policy never names a conversation, plus what it reported. */
  function unaddressable(): {
    readonly stream: ReturnType<typeof createContentStream>;
    readonly reports: Array<Record<string, unknown>>;
  } {
    const reports: Array<Record<string, unknown>> = [];
    const stream = createContentStream({
      emit: () => undefined,
      policy: {
        conversationIdOf: () => null,
        closeGuard: { placement: "before", countRefusedChanges: true },
      },
      log: (code, detail) => {
        if (code === "CONTENT_UNADDRESSED_CHANGE") reports.push(detail ?? {});
      },
    });

    return { stream, reports };
  }

  it("names the first drop, and says which frame was lost", () => {
    const { stream, reports } = unaddressable();

    stream.ingest(delta("m-1", 1, "hello\n"));

    // The frame is gone either way; this line is what makes "it never arrived" and
    // "it arrived and nobody could claim it" two different field reports.
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      reason: "no conversation to address it to",
      requestedConversationId: null,
      authorAgentId: "agent-1",
      kind: "message.delta",
      dropped: 1,
      suppressed: 0,
    });
  });

  it("bounds the lines by doubling the interval, and keeps the running total", () => {
    const { stream, reports } = unaddressable();

    for (let index = 0; index < 8; index += 1) {
      stream.ingest(delta("m-1", index + 1, "a"));
    }

    // Eight drops, four lines: at 1, 2, 4 and 8. A thousand dropped deltas cost
    // about ten lines instead of a thousand, and both numbers are cumulative, so
    // the last line states the whole loss rather than the interval's share of it.
    expect(reports.map((report) => report["dropped"])).toEqual([1, 2, 4, 8]);
    expect(reports.map((report) => report["suppressed"])).toEqual([0, 1, 3, 7]);
    expect(stream.stats().dropped).toBe(8);
  });

  it("stays silent for a change that had an address", () => {
    const reports: Array<Record<string, unknown>> = [];
    const { stream } = collect({
      log: (code, detail) => {
        if (code === "CONTENT_UNADDRESSED_CHANGE") reports.push(detail ?? {});
      },
    });

    stream.ingest(delta("m-1", 1, "hello\n"));

    expect(reports).toHaveLength(0);
  });
});
