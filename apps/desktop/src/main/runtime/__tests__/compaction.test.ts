/**
 * The desktop shell's three compaction calls.
 *
 * What the cases guard
 *   The call shape is the only place this module decides anything, and every
 *   part of it is invisible from the renderer: the wire name, the owner's
 *   position inside the nested body, the absence of a runtime scope, and the
 *   fact that a commit or cancel does not carry an owner at all. Two more
 *   properties are pinned here because they are easy to undo later: the reply is
 *   returned untouched (reading it belongs to the renderer's store), and the
 *   module installs no timer of its own (the command path already gives the slow
 *   family its engine-declared budget).
 *
 * @vitest-environment node
 */

import type { CommandReply } from "@haruyuki/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cancelCompaction,
  commitCompaction,
  prepareCompaction,
  type CompactionInvoker,
} from "../compaction.js";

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
      calls.push(call as RecordedCall);

      return Promise.resolve(reply);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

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
    // All three capabilities are unscoped; a runtime here would be envelope
    // state the engine does not read.
    expect(calls[0]).not.toHaveProperty("runtime");
  });

  it("returns the engine's reply unread", async () => {
    const reply = answered({ prepare_id: "p-1", topic_report: { blocks: [] } });
    const { invoke } = createRig(reply);

    const returned = await prepareCompaction(invoke, {
      conversationId: "default",
      agentId: "agent-1",
    });

    // Reading is the renderer store's job through the core package; this module
    // must not re-shape or re-classify the answer on the way back.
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

describe("the command route's failures", () => {
  it("lets a thrown invoke reach the caller instead of inventing a reply", () => {
    const invoke: CompactionInvoker = () => {
      throw new Error("the command client is not wired");
    };

    // The call is a direct return of `invoke`, so a synchronous throw is not
    // converted into a rejected promise or a synthetic refusal.
    expect(() =>
      prepareCompaction(invoke, { conversationId: "default", agentId: "agent-1" }),
    ).toThrow("the command client is not wired");
  });

  it("lets a rejected invoke reach the caller unchanged", async () => {
    const failure = new Error("the pipe closed");
    const invoke: CompactionInvoker = () => Promise.reject(failure);

    await expect(
      commitCompaction(invoke, { conversationId: "default", prepareId: "p-1" }),
    ).rejects.toBe(failure);
  });
});

describe("the wait", () => {
  it("installs no timer and passes the promise through", async () => {
    vi.useFakeTimers();

    let deliver: (reply: CommandReply) => void = () => undefined;
    const pending = new Promise<CommandReply>((resolve) => {
      deliver = resolve;
    });

    const invoke: CompactionInvoker = () => pending;

    let settled = false;
    const answer = prepareCompaction(invoke, { conversationId: "default", agentId: "agent-1" });
    void answer.then(() => {
      settled = true;
    });

    // The command path owns the budget for the engine's slow family. A timer
    // here would be a second, smaller answer to how long compaction takes.
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(200_000);

    expect(settled).toBe(false);

    const reply = answered({ prepare_id: "p-1" });

    deliver(reply);

    await expect(answer).resolves.toBe(reply);
  });
});
