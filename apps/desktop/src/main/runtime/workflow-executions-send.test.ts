/**
 * The desktop sender for the shared workflow read: what it forwards, and what it
 * classifies.
 *
 * The shared read cannot be imported here (its export lands with the wiring), so
 * the sender is exercised on its own: the request object it builds is the whole
 * contract between the two halves, and every failure arm is one branch a caller
 * depends on.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply, CommandRequest } from "@haruyuki/core";
import type { CapabilityName } from "@haruyuki/protocol";

import { createWorkflowExecutionsSend } from "./workflow-executions-send.js";

/**
 * A stand-in capability name.
 *
 * The sender forwards whatever the shared read chose, so the test names one of
 * its own: a real capability literal in a shell file is the wiring smell the
 * capability gate refuses, and the fact under test is the forwarding, not the
 * spelling.
 */
const CAPABILITY = "test.capability" as CapabilityName;

/** The request the shared read builds: the capability, an empty body, the pair. */
const REQUEST: CommandRequest = {
  capability: CAPABILITY,
  body: {},
  runtime: { agent_id: "agent-a", conversation_id: "conversation-a" },
  timeoutMs: 10_000,
};

/** A sender over a fake command route that records each call. */
function senderAnswering(reply: CommandReply | Error) {
  const calls: CommandCall[] = [];
  const send = createWorkflowExecutionsSend(async (call) => {
    calls.push(call);

    if (reply instanceof Error) throw reply;

    return reply;
  });

  return { calls, send };
}

describe("the workflow read sender", () => {
  it("forwards the capability the read named, with its empty body and pair", async () => {
    const { calls, send } = senderAnswering({
      ok: true,
      completion: "answered",
      data: { success: true, runs: [], retention_ms: 300_000 },
    });

    const result = await send(REQUEST);

    expect(result.ok).toBe(true);
    expect(calls).toEqual([
      {
        capability: CAPABILITY,
        body: {},
        runtime: { agent_id: "agent-a", conversation_id: "conversation-a" },
      },
    ]);
  });

  it("turns a correlated answer into the port's ok arm", async () => {
    const data = { success: true, runs: [], retention_ms: 300_000 };
    const { send } = senderAnswering({ ok: true, completion: "answered", data });

    const result = await send(REQUEST);

    expect(result).toEqual({ ok: true, data, raw: data });
  });

  it("reports an acceptance where an answer was owed as unreadable bytes", async () => {
    const { send } = senderAnswering({ ok: true, completion: "accepted" });

    const result = await send(REQUEST);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("MALFORMED_RESPONSE");
  });

  it("classifies each command-layer refusal", async () => {
    const cases: readonly [CommandReply & { readonly ok: false }, string][] = [
      [{ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE", detail: "no pool" }, "NOT_CONNECTED"],
      [
        { ok: false, code: "COMMAND_UNKNOWN_CAPABILITY", detail: "not registered" },
        "UNKNOWN_COMMAND",
      ],
      [{ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE", detail: "no route" }, "REJECTED"],
      [{ ok: false, code: "COMMAND_SCOPE_REQUIRED", detail: "no pair" }, "REJECTED"],
      [{ ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "bad body" }, "REJECTED"],
      [{ ok: false, code: "TIMEOUT", detail: "too slow" }, "TIMEOUT"],
      [
        { ok: false, code: "REJECTED", detail: "refused", engineText: "the engine said no" },
        "REJECTED",
      ],
    ];

    for (const [reply, expected] of cases) {
      const { send } = senderAnswering(reply);
      const result = await send(REQUEST);

      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe(expected);
      expect(result.error.detail).not.toBe("");
    }
  });

  it("keeps the engine's own words beside a refusal", async () => {
    const { send } = senderAnswering({
      ok: false,
      code: "REJECTED",
      detail: "the command layer refused",
      engineText: "the workflow registry is unavailable right now",
    });

    const result = await send(REQUEST);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.engineText).toBe("the workflow registry is unavailable right now");
  });

  it("turns a command path that throws into a send failure", async () => {
    const { send } = senderAnswering(new Error("the route exploded"));

    const result = await send(REQUEST);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SEND_FAILED");
    expect(result.error.detail).not.toContain("exploded");
  });
});
