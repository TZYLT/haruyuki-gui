/**
 * The shared row pickers: the first listed agent, and whether a conversation
 * listing answered at all.
 *
 * The selection rule is the whole claim and it is deliberately small: the first
 * row is the choice, a row that cannot be read is reported as unread rather than
 * skipped in favour of the next one, and an unanswered reply is `null` rather
 * than an empty list, because "the engine answered no rows" and "the engine did
 * not answer" are different facts.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "../command/types.js";
import { firstListedAgent, listedConversations } from "./identity.js";

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The refusal a runtime records when a call did not answer. */
const FAILED: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/** An `agent.list` reply naming one agent per id, in the given order. */
function agentsReply(ids: readonly string[]): CommandReply {
  return answered({ agents: ids.map((id) => ({ id })) });
}

describe("firstListedAgent", () => {
  it("chooses the first row and does not prefer a later one", () => {
    expect(firstListedAgent(agentsReply(["agent-a", "agent-b"]))).toBe("agent-a");
  });

  it("answers null when the engine listed no agent", () => {
    expect(firstListedAgent(agentsReply([]))).toBeNull();
    expect(firstListedAgent(answered({}))).toBeNull();
  });

  it("refuses a first row that names no usable id instead of trying the next one", () => {
    expect(firstListedAgent(answered({ agents: [{ id: "" }, { id: "agent-b" }] }))).toBeNull();
    expect(
      firstListedAgent(answered({ agents: [{ name: "no id" }, { id: "agent-b" }] })),
    ).toBeNull();
    expect(firstListedAgent(answered({ agents: ["agent-a"] }))).toBeNull();
  });

  it("answers null for a reply that did not answer", () => {
    expect(firstListedAgent(FAILED)).toBeNull();
    expect(firstListedAgent({ ok: true, completion: "accepted" })).toBeNull();
  });
});

describe("listedConversations", () => {
  it("returns the rows the listing carried", () => {
    const rows = [{ id: "local-conv-3", agent_id: "agent-a" }];

    expect(listedConversations(answered({ conversations: rows }))).toEqual(rows);
  });

  it("distinguishes an empty listing from an answer that carried none", () => {
    expect(listedConversations(answered({ conversations: [] }))).toEqual([]);
    expect(listedConversations(answered({}))).toBeNull();
    expect(listedConversations(answered({ conversations: "none" }))).toBeNull();
  });

  it("answers null for a reply that did not answer", () => {
    expect(listedConversations(FAILED)).toBeNull();
    expect(listedConversations({ ok: true, completion: "accepted" })).toBeNull();
  });
});
