/**
 * The two adapters between the shell's vocabulary and the command layer's.
 *
 * The mapping is small and load-bearing: a request whose runtime is dropped
 * becomes device-wide, and a refusal classified as a success would let a page
 * render a write the engine never took. These drive each arm directly rather
 * than through the assembly, so the classification is pinned where it is made.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply, CommandRequest, MergerChange } from "@haruyuki/core";

import { callOf, isTurnEnd, resultOf } from "../command-port.js";

/** The runtime scope one scoped request carries. */
const SCOPE = { agent_id: "agent-1", conversation_id: "conversation-1" } as const;

/**
 * A merged change, reduced to the one field the predicate reads.
 *
 * @param kind the change kind under test
 * @returns a change, shaped only as far as the predicate looks
 */
function changeOf(kind: MergerChange["kind"]): MergerChange {
  return { kind } as unknown as MergerChange;
}

describe("callOf", () => {
  it("keeps the runtime a scoped request carries", () => {
    const request: CommandRequest = {
      capability: "agent.get",
      body: { id: "conversation-1" },
      runtime: SCOPE,
    };

    expect(callOf(request)).toEqual({
      capability: "agent.get",
      body: { id: "conversation-1" },
      runtime: SCOPE,
    });
  });

  it("leaves a device-wide request unscoped rather than giving it an empty pair", () => {
    const call = callOf({ capability: "workspace.list", body: { id: "device-1" } });

    expect(call).not.toHaveProperty("runtime");
  });

  it("forwards the body unchanged", () => {
    const body = { nested: { value: 1 }, list: [1, 2, 3] };

    expect(callOf({ capability: "workspace.list", body }).body).toBe(body);
  });
});

describe("resultOf", () => {
  it("reports an accepted write as a success carrying no payload", () => {
    expect(resultOf({ ok: true, completion: "accepted" })).toEqual({
      ok: true,
      data: undefined,
      raw: undefined,
    });
  });

  it("forwards an answered payload as both the decoded answer and the raw frame", () => {
    const data = { agents: [] };

    expect(resultOf({ ok: true, completion: "answered", data })).toEqual({
      ok: true,
      data,
      raw: data,
    });
  });

  it("keeps NOT_CONNECTED as the code the channel already classified", () => {
    const result = resultOf({ ok: false, code: "NOT_CONNECTED", detail: "no engine" });

    expect(result).toEqual({
      ok: false,
      error: { code: "NOT_CONNECTED", detail: "no engine" },
    });
  });

  it("classifies every other refusal as REJECTED and keeps its detail", () => {
    const result = resultOf({ ok: false, code: "TIMEOUT", detail: "the engine did not answer" });

    expect(result).toEqual({
      ok: false,
      error: { code: "REJECTED", detail: "the engine did not answer" },
    });
  });

  it("states the refusal itself when the dispatcher gave no detail", () => {
    const result = resultOf({ ok: false, code: "COMMAND_SCOPE_REQUIRED" });

    expect(result).toEqual({
      ok: false,
      error: { code: "REJECTED", detail: "the command was refused (COMMAND_SCOPE_REQUIRED)" },
    });
  });

  it("carries the engine's own words when it gave them", () => {
    const reply: CommandReply = { ok: false, code: "REJECTED", engineText: "no such tool" };
    const result = resultOf(reply);

    expect(result.ok).toBe(false);
    expect(result).toHaveProperty("error.engineText", "no such tool");
  });

  it("drops an engine text the failure did not state", () => {
    expect(resultOf({ ok: false, code: "REJECTED" })).not.toHaveProperty("error.engineText");
  });
});

describe("isTurnEnd", () => {
  it("is true for a finished turn", () => {
    expect(isTurnEnd(changeOf("turn.finished"))).toBe(true);
  });

  it("is true for a stopped turn", () => {
    expect(isTurnEnd(changeOf("turn.stopped"))).toBe(true);
  });

  it("is false for the frames a turn sends on the way", () => {
    expect(isTurnEnd(changeOf("message.complete"))).toBe(false);
    expect(isTurnEnd(changeOf("message.delta"))).toBe(false);
  });
});
