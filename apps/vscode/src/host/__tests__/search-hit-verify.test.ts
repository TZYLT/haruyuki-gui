/**
 * The production reads behind an open: the pair check and the message walk.
 *
 * `./search-hit-open.ts` proves a triple with two ports; this file pins that the
 * ports it is given in this shell answer from the engine rather than from the hit:
 *
 * - the agent is checked by id, in the home the child serves;
 * - a conversation's record is checked, and its own `agent_id` must be the agent the
 *   hit named -- the case a widened search produces;
 * - the primary conversation of a verified agent needs no record read, because the
 *   engine has none to read for it;
 * - the message reader answers with the shared feed's own page, including its
 *   refusal sentence, so "gone" and "unreadable" stay different answers.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { ConversationActionRuntime } from "../workspace-conversation-action-io.js";
import { createSearchHitReader, createSearchHitVerifier } from "../search-hit-verify.js";

/** The home every read is made in. */
const HOME = "J:/engine-home";

/** One hit whose owner this file checks. */
const HIT = { agentId: "agent-a", conversationId: "conversation-7", messageId: "message-2" };

/** One answered reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One refused reply. */
function refused(engineText: string): CommandReply {
  return {
    ok: false,
    code: "REJECTED",
    detail: "the engine refused the read",
    engineText,
  };
}

/** One page of messages, newest first as the engine answers it. */
function messagePage(messageIds: readonly string[], hasMore = false, cursor: string | null = null) {
  return {
    messages: messageIds.map((id) => ({
      id,
      message_type: "user_message",
      content: [{ type: "text", text: `body of ${id}` }],
    })),
    has_more: hasMore,
    next_before: cursor,
  };
}

/**
 * Build a runtime whose reads a case scripted.
 *
 * @param answer what each capability answers
 * @returns the runtime and the calls it recorded
 */
function runtimeOf(answer: (call: CommandCall) => CommandReply): {
  readonly runtime: ConversationActionRuntime;
  readonly calls: CommandCall[];
} {
  const calls: CommandCall[] = [];

  return {
    calls,
    runtime: {
      connection: () => ({ home: HOME, generation: 1, phase: "connected" }),
      invoke: async (_home, call) => {
        calls.push(call);

        return answer(call);
      },
    },
  };
}

describe("the pair check", () => {
  it("accepts an agent this home lists and a conversation its own record gives to that agent", async () => {
    const { runtime } = runtimeOf((call) =>
      call.capability === "agent.get"
        ? answered({ agent: { id: HIT.agentId } })
        : answered({ conversation: { id: HIT.conversationId, agent_id: HIT.agentId } }),
    );

    const verify = createSearchHitVerifier({ runtime, home: () => HOME });

    expect(await verify(HIT)).toEqual({ ok: true });
  });

  it("refuses an agent this home does not list, without reading a conversation", async () => {
    const { runtime, calls } = runtimeOf(() => refused("no such agent"));

    const verify = createSearchHitVerifier({ runtime, home: () => HOME });
    const outcome = await verify(HIT);

    expect(outcome).toMatchObject({ ok: false, reason: "unknown-agent" });
    expect(calls.map((call) => call.capability)).toEqual(["agent.get"]);
  });

  it("refuses a conversation whose record names another agent", async () => {
    const { runtime } = runtimeOf((call) =>
      call.capability === "agent.get"
        ? answered({ agent: { id: HIT.agentId } })
        : answered({ conversation: { id: HIT.conversationId, agent_id: "agent-c" } }),
    );

    const verify = createSearchHitVerifier({ runtime, home: () => HOME });
    const outcome = await verify(HIT);

    expect(outcome).toMatchObject({ ok: false, reason: "wrong-agent" });

    if (outcome.ok) throw new Error("expected a refusal");

    expect(outcome.message).toContain("agent-c");
  });

  it("refuses a conversation this home has no record of", async () => {
    const { runtime } = runtimeOf((call) =>
      call.capability === "agent.get"
        ? answered({ agent: { id: HIT.agentId } })
        : refused("conversation not found"),
    );

    const verify = createSearchHitVerifier({ runtime, home: () => HOME });

    expect(await verify(HIT)).toMatchObject({ ok: false, reason: "unknown-conversation" });
  });

  it("refuses a conversation record that names no owner instead of trusting the hit", async () => {
    const { runtime } = runtimeOf((call) =>
      call.capability === "agent.get"
        ? answered({ agent: { id: HIT.agentId } })
        : answered({ conversation: { id: HIT.conversationId } }),
    );

    const verify = createSearchHitVerifier({ runtime, home: () => HOME });

    expect(await verify(HIT)).toMatchObject({ ok: false, reason: "unreadable" });
  });

  it("accepts the agent's primary conversation without a record read", async () => {
    const { runtime, calls } = runtimeOf(() => answered({ agent: { id: HIT.agentId } }));

    const verify = createSearchHitVerifier({ runtime, home: () => HOME });

    expect(await verify({ ...HIT, conversationId: "default" })).toEqual({ ok: true });
    expect(calls.map((call) => call.capability)).toEqual(["agent.get"]);
  });

  it("refuses a hidden conversation", async () => {
    const { runtime } = runtimeOf((call) =>
      call.capability === "agent.get"
        ? answered({ agent: { id: HIT.agentId } })
        : answered({
            conversation: { id: HIT.conversationId, agent_id: HIT.agentId, hidden: true },
          }),
    );

    const verify = createSearchHitVerifier({ runtime, home: () => HOME });

    expect(await verify(HIT)).toMatchObject({ ok: false, reason: "unknown-conversation" });
  });
});

describe("the message walk's reader", () => {
  it("reads the named conversation's page in blocks, with the engine's cursor", async () => {
    const invoke = vi.fn(async (_call: CommandCall): Promise<CommandReply> =>
      answered(messagePage(["message-2", "message-1"], true, "message-1")),
    );
    const read = createSearchHitReader({ invoke, generation: () => 1 });

    const page = await read(HIT, null);

    expect(page.error).toBeNull();
    expect(page.blocks.map((block) => block.messageId)).toEqual(["message-1", "message-2"]);
    expect(page.hasMore).toBe(true);
    expect(page.cursor).toBe("message-1");
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "message.list",
        body: expect.objectContaining({ conversation_id: HIT.conversationId }),
      }),
    );
  });

  it("hands back the engine's refusal sentence as the page's error", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => refused("conversation gone"));

    const read = createSearchHitReader({ invoke, generation: () => 1 });
    const page = await read(HIT, null);

    expect(page.blocks).toEqual([]);
    expect(page.error).toBe("conversation gone");
  });
});
