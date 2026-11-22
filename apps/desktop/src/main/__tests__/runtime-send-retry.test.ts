/**
 * A send that races the channel's dial.
 *
 * The first turn of a fresh home binds a runtime and then sends into it. Binding
 * creates the channel, and the pool hands a channel out before its connection is
 * up, so the send can be refused as "the engine has not become ready" while the
 * channel is in fact connecting. These cases pin the one short retry that tells
 * the two apart -- and pin that it stays bounded, because a channel that never
 * comes up has to fail inside one send rather than hang the composer.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { sendMessage } from "../runtime/conversation-send.js";

/** The refusal a channel that is not connected yet answers with. */
const NOT_READY: CommandReply = { ok: false, code: "NOT_CONNECTED" };

/** What the engine answers when it takes the message. */
const ACCEPTED: CommandReply = {
  ok: true,
  completion: "answered",
  data: { type: "input_accepted", disposition: "started" },
};

const REQUEST = { agentId: "agent-1", conversationId: "default", text: "hello" };

/** Collect the calls an invoker was given, answering from a script. */
function scripted(answers: readonly CommandReply[]): {
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  readonly calls: CommandCall[];
} {
  const calls: CommandCall[] = [];
  let index = 0;

  return {
    calls,
    invoke: async (call: CommandCall) => {
      calls.push(call);

      // The last scripted answer repeats, so a case that expects one call can
      // still fail loudly instead of throwing when a second one arrives.
      const answer = answers[Math.min(index, answers.length - 1)];

      index += 1;

      return answer ?? NOT_READY;
    },
  };
}

describe("sending the first message of a fresh runtime", () => {
  it("retries once when the channel is still dialling", async () => {
    const rig = scripted([NOT_READY, ACCEPTED]);
    const result = await sendMessage(rig.invoke, REQUEST);

    // The second attempt is what turns a race into a delivered message.
    expect(rig.calls).toHaveLength(2);
    expect(result.ok).toBe(true);
  });

  it("reports the refusal when the channel never comes up", async () => {
    const rig = scripted([NOT_READY, NOT_READY]);
    const result = await sendMessage(rig.invoke, REQUEST);

    // Bounded on purpose: several attempts while the engine starts, never a loop
    // that outlives the send. The bound is what keeps a channel that is never
    // coming up from hanging the composer.
    expect(rig.calls.length).toBeGreaterThan(1);
    expect(result.ok).toBe(false);
  });

  it("does not retry a refusal that is not about the connection", async () => {
    const rig = scripted([{ ok: false, code: "COMMAND_BAD_PAYLOAD" }, ACCEPTED]);
    const result = await sendMessage(rig.invoke, REQUEST);

    // A refusal the engine gave on purpose is final; retrying would ask again a
    // question whose answer is already decided.
    expect(rig.calls).toHaveLength(1);
    expect(result.ok).toBe(false);
  });

  it("takes the message without a second call when the channel is ready", async () => {
    const rig = scripted([ACCEPTED]);
    const result = await sendMessage(rig.invoke, REQUEST);

    expect(rig.calls).toHaveLength(1);
    expect(result.ok).toBe(true);
  });
});
