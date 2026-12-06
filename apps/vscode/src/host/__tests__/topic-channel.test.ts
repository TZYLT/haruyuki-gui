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

import type { Block } from "@haruyuki/protocol";

// The grouping the page draws from, imported by path so this case reads the
// worktree's copy rather than whatever a package junction happens to point at.
import {
  dividersFor,
  groupByMessage,
} from "../../../../../packages/ui/src/page/message/grouping.js";

import { createTopicChannel } from "../topic-channel.js";
import { readTopicBoundaries, topicBoundariesOf } from "../topic-commands.js";

/** One text block from one message, enough for grouping. */
function blockAt(id: string, messageId: string): Block {
  return {
    id,
    messageId,
    runId: null,
    role: "assistant",
    type: "text",
    text: id,
    flavor: "markdown",
    status: "complete",
  };
}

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

  it("hands every block over as the engine sent it, without pairing them", async () => {
    const boundaries = topicBoundariesOf([
      { boundaryMessageId: "m1", anchorMessageId: null, title: "First" },
      { boundaryMessageId: "m5", anchorMessageId: "m6", title: "Second" },
      { boundaryMessageId: "m9", anchorMessageId: null, title: "Third" },
    ] as never);

    // One block in, one boundary out. The page's grouping already pairs a block's
    // title with the following block's boundary, so a host that paired them here
    // would pair them twice and draw each divider one topic late.
    expect(boundaries).toEqual([
      { boundaryMessageId: "m1", title: "First" },
      { boundaryMessageId: "m5", anchorMessageId: "m6", title: "Second" },
      { boundaryMessageId: "m9", title: "Third" },
    ]);
  });

  it("draws the same dividers as the desktop's shape does", async () => {
    // The same engine index, seen through this host's projection and then through
    // the grouping the page runs. The desktop hands the same index over unchanged,
    // so both must produce one set of dividers: a host-side shift would show the
    // same conversation with a different separator, or none at all.
    const surfaces = groupByMessage([
      blockAt("b1", "m1"),
      blockAt("b2", "m5"),
      blockAt("b3", "m9"),
    ]);

    const desktopShape = [
      { boundaryMessageId: "m1", title: "First" },
      { boundaryMessageId: "m5", title: "Second" },
      { boundaryMessageId: "m9", title: null },
    ];

    const thisHostShape = topicBoundariesOf([
      { boundaryMessageId: "m1", anchorMessageId: null, title: "First" },
      { boundaryMessageId: "m5", anchorMessageId: null, title: "Second" },
      { boundaryMessageId: "m9", anchorMessageId: null, title: null },
    ] as never);

    expect(dividersFor(thisHostShape, surfaces)).toEqual(dividersFor(desktopShape, surfaces));
    expect(dividersFor(thisHostShape, surfaces)).toEqual([
      { beforeMessageId: "m5", title: "First" },
      { beforeMessageId: "m9", title: "Second" },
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
        // Every block, each with its own title. The page pairs a title with the
        // boundary that follows it, so dropping the first block here left it
        // pairing a list that had already been paired.
        boundaries: [
          { boundaryMessageId: "m1", title: null },
          { boundaryMessageId: "m2", title: "Done" },
        ],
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
