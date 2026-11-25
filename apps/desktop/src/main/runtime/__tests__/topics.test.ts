/**
 * The main process's topic-boundary read.
 *
 * Three layers are pinned here, each at the seam it owns: the engine's
 * `topic_list` answer becomes the two fields a divider is drawn from, an
 * untrusted IPC payload becomes a request or a refusal, and a command answer --
 * refusal, wrong completion, unreadable index or a thrown call -- becomes the
 * reply's `error` rather than an exception.
 *
 * The request body is asserted field by field, because the agent id travelling
 * with the conversation is the one thing this module has to get right and the one
 * thing a reader of the code cannot check by eye: the engine's backend resolves a
 * listed conversation's owner itself, but the implicit `default` conversation is
 * keyed per agent and a request without the id answers "not found".
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import {
  readTopicBoundaries,
  readTopicsRequest,
  registerTopicIpc,
  TOPICS_BAD_REQUEST,
  TOPICS_NO_COMMAND,
  type TopicsIpcMain,
} from "../topics.js";

/** The pair this shell reads. */
const REQUEST = { agentId: "agent-local-1", conversationId: "default" } as const;

/**
 * One `topic_list` answer, as the engine sends it.
 *
 * Two blocks: the first carries a title and the second is the trailing, still-open
 * topic whose title is null -- the shape the divider rule depends on, since only a
 * block with a title and a successor is drawn as a divider.
 */
const ANSWER = {
  success: true,
  conversation_id: "default",
  markers: [
    {
      id: "marker-1",
      title: "Setting up the project",
      created_by: "agent",
      anchor_message_id: "m-4",
      anchor_index: 3,
      created_at: "2026-11-24T10:00:00.000Z",
    },
  ],
  blocks: [
    {
      index: 1,
      title: "Setting up the project",
      marker_id: "marker-1",
      created_by: "agent",
      anchor_message_id: "m-4",
      absorbed_titles: [],
      boundary_message_id: "m-1",
      start_index: 0,
      end_index: 3,
      rewind_turns: 0,
      start_marker_anchor_message_id: null,
      message_count: 4,
      tokens: 1200,
      starts_at: "2026-11-24T09:00:00.000Z",
      sparse: false,
    },
    {
      index: 2,
      title: null,
      marker_id: null,
      created_by: null,
      anchor_message_id: null,
      absorbed_titles: [],
      boundary_message_id: "m-5",
      start_index: 4,
      end_index: 6,
      rewind_turns: 0,
      start_marker_anchor_message_id: null,
      message_count: 2,
      tokens: 800,
      starts_at: "2026-11-24T11:00:00.000Z",
      sparse: false,
    },
  ],
  context_message_count: 7,
};

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One IPC listener, as this module registers it. */
type Listener = (event: unknown, request?: unknown) => Promise<unknown> | unknown;

/** A fake `ipcMain` that keeps its handlers reachable by channel. */
function fakeIpc(): TopicsIpcMain & { handlers: Map<string, Listener> } {
  const handlers = new Map<string, Listener>();

  return {
    handlers,
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
}

describe("readTopicsRequest", () => {
  it("accepts a pair", () => {
    expect(readTopicsRequest({ ...REQUEST })).toEqual(REQUEST);
  });

  it("refuses half an identity and anything that is not a record", () => {
    expect(readTopicsRequest({ agentId: "agent-local-1" })).toBeNull();
    expect(readTopicsRequest({ conversationId: "default" })).toBeNull();
    expect(readTopicsRequest({ ...REQUEST, agentId: "" })).toBeNull();
    expect(readTopicsRequest({ ...REQUEST, conversationId: 7 })).toBeNull();
    expect(readTopicsRequest(null)).toBeNull();
    expect(readTopicsRequest("agent-local-1")).toBeNull();
    expect(readTopicsRequest([])).toBeNull();
  });
});

describe("readTopicBoundaries", () => {
  it("asks topic.list with both ids and narrows the answer to boundaries", async () => {
    const invoke = vi.fn((_call: CommandCall) => Promise.resolve(answered(ANSWER)));

    const reply = await readTopicBoundaries(invoke, REQUEST);

    // The three fields a divider reads, and nothing else: the engine's block carries
    // token counts and index ranges that no divider draws.
    //
    // Two positions, deliberately. `boundaryMessageId` is where the engine cut the
    // context; `anchorMessageId` is where the marker was set. They differ here by
    // three messages, which is the rewind the engine applies -- and the reason a
    // divider drawn from the cut appeared earlier than the reader's mark.
    expect(reply).toEqual({
      boundaries: [
        {
          boundaryMessageId: "m-1",
          anchorMessageId: "m-4",
          title: "Setting up the project",
        },
        // The trailing block ended at no marker, so it names no anchor.
        { boundaryMessageId: "m-5", title: null },
      ],
      error: null,
    });

    expect(invoke).toHaveBeenCalledTimes(1);

    const call = invoke.mock.calls[0]?.[0];

    expect(call?.capability).toBe("topic.list");
    // The agent id is stated, not left to the backend's resolution: the implicit
    // `default` conversation is keyed per agent and a request without it is
    // refused as "not found".
    expect(call?.body).toEqual({ conversation_id: "default", agent_id: "agent-local-1" });
  });

  it("reports an engine refusal in the engine's own words", async () => {
    const invoke = vi.fn(() =>
      Promise.resolve<CommandReply>({
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
        engineText: "topic_list requires the local backend",
      }),
    );

    const reply = await readTopicBoundaries(invoke, REQUEST);

    expect(reply.boundaries).toEqual([]);
    expect(reply.error).toBe("topic_list requires the local backend");
  });

  it("refuses an answer the parser cannot read, rather than reporting no topics", async () => {
    // A failed read and an empty index are different facts: the engine marks this
    // one `success: false`, and a reply that collapsed it into "no boundaries"
    // would tell the page the conversation has no topic markers.
    const invoke = vi.fn(() =>
      Promise.resolve(answered({ success: false, error: "the conversation is not held here" })),
    );

    const reply = await readTopicBoundaries(invoke, REQUEST);

    expect(reply.boundaries).toEqual([]);
    expect(reply.error).toMatch(/the conversation is not held here/);
  });

  it("is a refusal, never a throw, when the command path is absent or throws", async () => {
    const absent = await readTopicBoundaries(undefined, REQUEST);

    expect(absent).toEqual({ boundaries: [], error: TOPICS_NO_COMMAND });

    const thrown = await readTopicBoundaries(
      vi.fn(() => Promise.reject(new Error("the socket is closed"))),
      REQUEST,
    );

    expect(thrown).toEqual({ boundaries: [], error: "the socket is closed" });
  });

  it("refuses a call that was accepted but never answered", async () => {
    const invoke = vi.fn(() => Promise.resolve<CommandReply>({ ok: true, completion: "accepted" }));

    const reply = await readTopicBoundaries(invoke, REQUEST);

    expect(reply.error).toBe("the engine sent no topic index");
  });
});

describe("registerTopicIpc", () => {
  it("answers the topic channel and removes exactly that handler", async () => {
    const ipc = fakeIpc();
    const invoke = vi.fn((_call: CommandCall) => Promise.resolve(answered(ANSWER)));

    const dispose = registerTopicIpc({ ipc, invoke });
    const listener = ipc.handlers.get(BRIDGE_CHANNEL_NAMES.topicBoundaries);

    expect(listener).toBeDefined();

    await expect(listener?.({}, REQUEST)).resolves.toEqual({
      boundaries: [
        {
          boundaryMessageId: "m-1",
          anchorMessageId: "m-4",
          title: "Setting up the project",
        },
        { boundaryMessageId: "m-5", title: null },
      ],
      error: null,
    });

    // A payload that is not a pair is refused before a socket is touched.
    await expect(listener?.({}, { agentId: "agent-local-1" })).resolves.toEqual({
      boundaries: [],
      error: TOPICS_BAD_REQUEST,
    });
    expect(invoke).toHaveBeenCalledTimes(1);

    dispose();
    dispose();

    expect(ipc.handlers.has(BRIDGE_CHANNEL_NAMES.topicBoundaries)).toBe(false);
  });
});
