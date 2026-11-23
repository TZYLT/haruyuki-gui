/**
 * Binding the first runtime of a launch.
 *
 * A cold launch meets an engine that is still coming up, and binding is the first
 * call that meets it: the channel exists before its connection does, so the bind
 * can be refused as "not ready" while the engine is in fact starting. A refused
 * bind fails the whole first send, which is exactly what a reader saw on every
 * cold launch. These cases pin the bounded retry that covers it.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createConversationStarter } from "../runtime/conversation-start.js";

/** The refusal a channel that is not connected yet answers with. */
const NOT_READY: CommandReply = { ok: false, code: "NOT_CONNECTED" };

/** What the engine answers when the runtime started. */
const STARTED: CommandReply = {
  ok: true,
  completion: "answered",
  data: {
    type: "runtime_start_response",
    success: true,
    runtime: { agent_id: "agent-1", conversation_id: "default" },
  },
};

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

      const answer = answers[Math.min(index, answers.length - 1)];

      index += 1;

      return answer ?? NOT_READY;
    },
  };
}

describe("binding on a cold launch", () => {
  it("retries a bind that met a channel which was still starting", async () => {
    const rig = scripted([NOT_READY, NOT_READY, STARTED]);
    const starter = createConversationStarter({ invoke: rig.invoke });
    const result = await starter.ensure(null);

    // The bind that a reader's first send depends on must survive the few
    // seconds the engine takes to become reachable.
    expect(result.ok).toBe(true);
    expect(rig.calls.length).toBeGreaterThan(1);
  });

  it("gives up inside one bind when the channel never comes up", async () => {
    const rig = scripted([NOT_READY]);
    const starter = createConversationStarter({ invoke: rig.invoke });
    const result = await starter.ensure(null);

    // Bounded: a retry loop that outlived the budget would hang the composer.
    expect(result.ok).toBe(false);
    expect(rig.calls.length).toBeGreaterThan(1);
  }, 20_000);

  it("asks the engine to ask before it acts", async () => {
    // The engine's own default is `unrestricted`: it decides everything and never
    // sends an approval. A launch that omitted the mode would therefore make the
    // approval surface unreachable no matter how correct it is, and nothing in
    // the app would say why - the only symptom is silence.
    const rig = scripted([STARTED]);
    const starter = createConversationStarter({ invoke: rig.invoke });

    await starter.ensure(null);

    const bind = rig.calls.at(-1);

    expect(bind?.capability).toBe("conversation.switch");
    expect(bind?.body["mode"]).toBe("standard");
  });

  it("puts the mode where the engine reads it instead of inside the scope", async () => {
    // `mode` is a top-level field of the command, beside the scope ids. Inside the
    // nested runtime object the engine does not read it, and the failure is
    // indistinguishable from never having sent one.
    const rig = scripted([STARTED]);
    const starter = createConversationStarter({ invoke: rig.invoke });

    await starter.ensure(null);

    const bind = rig.calls.at(-1);

    expect(bind?.runtime).not.toHaveProperty("mode");
  });
});
