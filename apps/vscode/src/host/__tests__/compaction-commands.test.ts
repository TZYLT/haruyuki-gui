/**
 * The panel host's three compaction calls.
 *
 * What the cases guard
 *   The call shape is the only place this module decides anything, and every
 *   part of it is invisible from the panel: the wire name, the owner's position
 *   inside the nested body, the absence of a runtime scope, and the fact that a
 *   commit or cancel does not carry an owner at all. So the cases assert the
 *   exact call object rather than a rendering.
 *
 * @vitest-environment node
 */

import type { CommandReply } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import {
  cancelCompaction,
  commitCompaction,
  prepareCompaction,
  type CompactionInvoker,
} from "../compaction-commands.js";

/** One recorded call, without the properties a caller must not send. */
type RecordedCall = {
  readonly capability: string;
  readonly body: Record<string, unknown>;
  readonly runtime?: unknown;
};

/** A successful engine answer, as the command layer delivers it. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/**
 * Build an invoker that records every call and answers one fixed reply.
 *
 * @param reply the answer the fake command route returns
 * @returns the invoker and the calls it saw
 */
function createRig(reply: CommandReply = answered({ ok: true })): {
  readonly invoke: CompactionInvoker;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];

  return {
    calls,
    invoke(call) {
      // The measured call has exactly two fields; a runtime would be envelope
      // state for a `scope: none` capability.
      calls.push(call as RecordedCall);

      return Promise.resolve(reply);
    },
  };
}

describe("prepareCompaction", () => {
  it("names the prepare capability and carries the owner inside the body", async () => {
    const { invoke, calls } = createRig();

    await prepareCompaction(invoke, { conversationId: "default", agentId: "agent-1" });

    expect(calls).toHaveLength(1);
    // The owner is not decoration: without it the engine refuses the implicit
    // `default` conversation before it can build a preview.
    expect(calls[0]).toEqual({
      capability: "compaction.prepare",
      body: { conversation_id: "default", body: { agent_id: "agent-1" } },
    });
    expect(calls[0]).not.toHaveProperty("runtime");
  });

  it("returns the engine's reply unread", async () => {
    const reply = answered({ prepare_id: "p-1", topic_report: { blocks: [] } });
    const { invoke } = createRig(reply);

    const returned = await prepareCompaction(invoke, {
      conversationId: "default",
      agentId: "agent-1",
    });

    // Reading is the core package's job; this module must not re-shape or
    // re-classify the answer on the way back.
    expect(returned).toBe(reply);
  });
});

describe("commitCompaction", () => {
  it("carries the chosen row in the engine's own field", async () => {
    const { invoke, calls } = createRig();

    await commitCompaction(invoke, {
      conversationId: "default",
      prepareId: "p-1",
      blockIndex: 2,
    });

    expect(calls[0]).toEqual({
      capability: "compaction.commit",
      body: { conversation_id: "default", prepare_id: "p-1", block_index: 2 },
    });
    expect(calls[0]).not.toHaveProperty("runtime");
  });

  it("omits the row when the caller did not pick one", async () => {
    const { invoke, calls } = createRig();

    await commitCompaction(invoke, { conversationId: "default", prepareId: "p-1" });

    // Absent is what asks the engine for its own rate; a zero or a null would
    // name a row the preview does not have.
    expect(calls[0]?.body).toEqual({ conversation_id: "default", prepare_id: "p-1" });
    expect(calls[0]?.body).not.toHaveProperty("block_index");
  });

  it("does not carry an owner, because the handle already names the preview", async () => {
    const { invoke, calls } = createRig();

    await commitCompaction(invoke, {
      conversationId: "default",
      prepareId: "p-1",
      blockIndex: 1,
    });

    expect(calls[0]?.body).not.toHaveProperty("agent_id");
  });
});

describe("cancelCompaction", () => {
  it("names the cancel capability and carries only the handle", async () => {
    const { invoke, calls } = createRig();

    await cancelCompaction(invoke, { conversationId: "default", prepareId: "p-1" });

    expect(calls[0]).toEqual({
      capability: "compaction.cancel",
      body: { conversation_id: "default", prepare_id: "p-1" },
    });
    expect(calls[0]).not.toHaveProperty("runtime");
  });

  it("returns a stale-handle refusal byte for byte", async () => {
    const reply: CommandReply = {
      ok: false,
      code: "REJECTED",
      detail: "the engine refused request compaction_cancel",
      engineText: "prepare_expired: this compaction preview is no longer pending",
    };
    const { invoke } = createRig(reply);

    await expect(
      cancelCompaction(invoke, { conversationId: "default", prepareId: "p-1" }),
    ).resolves.toBe(reply);
  });
});
