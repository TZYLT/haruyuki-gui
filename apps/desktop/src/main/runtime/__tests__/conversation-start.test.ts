/**
 * What a bind sends about the permission tier.
 *
 * The engine applies `mode` only when the field is present, and it loads the
 * session's stored tier when the listener starts. That makes omission the only
 * way a rebind can preserve a tier the reader already chose. A new agent has no
 * stored tier yet, so its creation still names the safe starting value: the
 * engine's own default is `unrestricted`.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createConversationStarter } from "../conversation-start.js";

/** What the engine answers when a runtime started. */
const STARTED: CommandReply = {
  ok: true,
  completion: "answered",
  data: {
    type: "runtime_start_response",
    success: true,
    runtime: { agent_id: "agent-1", conversation_id: "default" },
  },
};

/** Collect the calls an invoker was given while answering with one reply. */
function recording(): {
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  readonly calls: CommandCall[];
} {
  const calls: CommandCall[] = [];

  return {
    calls,
    invoke: async (call: CommandCall) => {
      calls.push(call);

      return STARTED;
    },
  };
}

/** The one body field the mode travels in, or `undefined` when it is absent. */
function modeOf(call: CommandCall | undefined): unknown {
  return call?.body["mode"];
}

describe("binding an existing conversation", () => {
  it("sends no mode, so the engine's stored tier survives a reopen", async () => {
    const rig = recording();
    const starter = createConversationStarter({ invoke: rig.invoke });

    const result = await starter.ensure({ agentId: "agent-1", conversationId: "default" });

    expect(result.ok).toBe(true);

    const bind = rig.calls.at(-1);

    expect(bind?.capability).toBe("conversation.switch");
    expect(modeOf(bind)).toBeUndefined();
    // The explicit agent is the one the Composer sends into; this path must not
    // create a second agent merely because the runtime was not remembered yet.
    expect(bind?.body).not.toHaveProperty("create_agent");
    // The approvals still have to be recovered; omitting the mode is the only
    // field this path drops.
    expect(bind?.body["recover_approvals"]).toBe(true);
    expect(bind?.runtime).toEqual({ agent_id: "agent-1", conversation_id: "default" });
  });

  it("keeps a changed tier across a reconnect by never restating the old default", async () => {
    // First connection: a fresh home has no agent, so this is a genuine create
    // and it must carry the safe tier.
    const first = recording();
    const created = createConversationStarter({ invoke: first.invoke });

    await created.ensure(null);

    expect(modeOf(first.calls.at(-1))).toBe("standard");

    // The reader changes the tier (a separate write the settings page owns).
    // Then the engine is replaced, which builds a fresh starter, and the same
    // pair is bound again. This bind must not name a tier: the engine's stored
    // value is the one the reader chose, and `standard` here would silently undo
    // it after a reconnect.
    const second = recording();
    const rebound = createConversationStarter({ invoke: second.invoke });

    await rebound.ensure({ agentId: "agent-1", conversationId: "default" });

    expect(modeOf(second.calls.at(-1))).toBeUndefined();
  });

  it("sends a tier only when the caller explicitly names one", async () => {
    const rig = recording();
    const starter = createConversationStarter({
      invoke: rig.invoke,
      permissionMode: "acceptEdits",
    });

    await starter.ensure({ agentId: "agent-1", conversationId: "default" });

    expect(modeOf(rig.calls.at(-1))).toBe("acceptEdits");
  });
});
