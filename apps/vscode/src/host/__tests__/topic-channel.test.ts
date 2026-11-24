/**
 * The topic route, on the host side.
 *
 * What the cases guard
 *   The wire name and the owning agent are both load-bearing and both invisible
 *   from the panel: the first cannot be spelled there at all, and a request for
 *   the implicit `default` conversation is refused without the second. So the
 *   cases below assert the call rather than the drawing.
 *
 * @vitest-environment node
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "@haruyuki/core";

import { createTopicChannel } from "../topic-channel.js";
import { readTopicBoundaries, topicBoundariesOf } from "../topic-commands.js";

/** A command reply the pipe answers with. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data } as CommandReply;
}

/** One topic index, as the engine sends it. */
function index(blocks: { boundary: string; title: string | null }[]): unknown {
  return {
    success: true,
    conversation_id: "conversation-1",
    markers: [],
    // The engine spells its fields in snake case; the parser narrows them into
    // the camel-case view the rest of the tree reads.
    blocks: blocks.map((block) => ({
      boundary_message_id: block.boundary,
      title: block.title,
      message_ids: [block.boundary],
    })),
    context_message_count: 4,
  };
}

describe("reading the topic index", () => {
  it("names the capability once, and carries the agent that owns the conversation", async () => {
    const calls: { capability: string; body: Record<string, unknown> }[] = [];

    await readTopicBoundaries(
      (call) => {
        calls.push({ capability: call.capability, body: call.body });

        return Promise.resolve(answered(index([{ boundary: "m1", title: null }])));
      },
      "conversation-1",
      "agent-1",
    );

    expect(calls).toHaveLength(1);
    // The agent is not optional decoration: the implicit `default` conversation
    // cannot be resolved from its id alone.
    expect(calls[0]?.body).toEqual({ conversation_id: "conversation-1", agent_id: "agent-1" });
  });

  it("drops the first block, which is the start of the context and not a boundary", async () => {
    const boundaries = topicBoundariesOf([
      { boundaryMessageId: "m1", title: "First" },
      { boundaryMessageId: "m5", title: "Second" },
      { boundaryMessageId: "m9", title: "Third" },
    ] as never);

    // Two blocks means one boundary: the point where the first topic ended. A
    // divider before the first block would announce a topic whose content is the
    // whole conversation.
    expect(boundaries).toEqual([
      { boundaryMessageId: "m5", title: "First" },
      { boundaryMessageId: "m9", title: "Second" },
    ]);
  });

  it("keeps a refusal apart from an empty index", async () => {
    const refused = await readTopicBoundaries(
      () => Promise.resolve({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" } as CommandReply),
      "conversation-1",
      "agent-1",
    );

    expect(refused.ok).toBe(false);

    const empty = await readTopicBoundaries(
      () => Promise.resolve(answered(index([]))),
      "conversation-1",
      "agent-1",
    );

    // "The engine would not answer" and "this conversation has no topics" are
    // different facts; collapsing them would hide a real failure.
    expect(empty).toEqual({ ok: true, boundaries: [] });
  });

  it("reports a malformed index rather than pretending it was empty", async () => {
    const reading = await readTopicBoundaries(
      () => Promise.resolve(answered({ success: false, error: "no index" })),
      "conversation-1",
      "agent-1",
    );

    expect(reading.ok).toBe(false);
  });
});

describe("the topic channel", () => {
  it("answers the page kind with boundaries and the conversation it asked about", async () => {
    const posted: unknown[] = [];

    const channel = createTopicChannel({
      invoke: () =>
        Promise.resolve(
          answered(
            index([
              { boundary: "m1", title: null },
              { boundary: "m2", title: "Done" },
            ]),
          ),
        ),
      post: (message) => posted.push(message),
      log: () => undefined,
    });

    channel.receive({ kind: "topic.read", conversationId: "conversation-1", agentId: "agent-1" });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posted).toEqual([
      {
        kind: "topic.read.result",
        conversationId: "conversation-1",
        boundaries: [{ boundaryMessageId: "m2", title: null }],
      },
    ]);
  });

  it("answers a failure with a reason rather than staying silent", async () => {
    const posted: unknown[] = [];
    const logged: string[] = [];

    const channel = createTopicChannel({
      invoke: () =>
        Promise.resolve({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" } as CommandReply),
      post: (message) => posted.push(message),
      log: (code) => logged.push(code),
    });

    channel.receive({ kind: "topic.read", conversationId: "conversation-1", agentId: "agent-1" });

    await new Promise((resolve) => setTimeout(resolve, 0));

    // A page that asked and heard nothing cannot tell "still working" from "no
    // engine", so the failure is said as well as logged.
    expect(posted).toHaveLength(1);
    expect(logged).toEqual(["TOPIC_READ_FAILED"]);
  });

  it("refuses a request that names no agent rather than inventing one", async () => {
    const posted: unknown[] = [];
    let called = false;

    const channel = createTopicChannel({
      invoke: () => {
        called = true;

        return Promise.resolve(answered(index([])));
      },
      post: (message) => posted.push(message),
      log: () => undefined,
    });

    channel.receive({ kind: "topic.read", conversationId: "conversation-1" });

    await new Promise((resolve) => setTimeout(resolve, 0));

    // No fallback to the panel's own pair: a question about a conversation
    // nobody named is not answered by guessing at one.
    expect(called).toBe(false);
    expect(posted).toEqual([]);
  });

  it("ignores messages that are not topic reads", () => {
    const posted: unknown[] = [];

    const channel = createTopicChannel({
      invoke: () => Promise.resolve(answered(index([]))),
      post: (message) => posted.push(message),
      log: () => undefined,
    });

    channel.receive({ kind: "conversation.history.request", requestId: "r1" });
    channel.receive(null);

    expect(posted).toEqual([]);
  });
});
