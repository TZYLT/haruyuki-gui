/**
 * Who an unowned `default` draft belongs to.
 *
 * The judgement is the whole point: an entry written before drafts had an owner
 * is only safe to attribute when the answer cannot be another agent's. The cases
 * that must stay put -- two agents, no agents, another agent -- are as important
 * as the one that may move.
 */

import { describe, expect, it } from "vitest";

import {
  legacyDefaultDraftVerdict,
  soleLegacyDefaultDraftAgent,
  UNOWNED_DEFAULT_CONVERSATION,
} from "./legacy-default-draft.js";

describe("soleLegacyDefaultDraftAgent", () => {
  it("names the candidate when it is the one agent the host knows", () => {
    expect(soleLegacyDefaultDraftAgent(1, "agent-a")).toBe("agent-a");
  });

  it("refuses zero agents and several agents alike", () => {
    expect(soleLegacyDefaultDraftAgent(0, "agent-a")).toBeNull();
    expect(soleLegacyDefaultDraftAgent(2, "agent-a")).toBeNull();
  });

  it("refuses a candidate it cannot name", () => {
    expect(soleLegacyDefaultDraftAgent(1, null)).toBeNull();
    expect(soleLegacyDefaultDraftAgent(1, "")).toBeNull();
  });
});

describe("legacyDefaultDraftVerdict", () => {
  it("adopts when exactly one real agent exists and it is the one asking", () => {
    expect(
      legacyDefaultDraftVerdict({
        conversationId: UNOWNED_DEFAULT_CONVERSATION,
        agentId: "agent-a",
        agents: ["agent-a"],
      }),
    ).toBe("adopt");
  });

  it("leaves the entry alone when two agents could own it", () => {
    expect(
      legacyDefaultDraftVerdict({
        conversationId: "default",
        agentId: "agent-a",
        agents: ["agent-a", "agent-b"],
      }),
    ).toBe("leave");
  });

  it("leaves the entry alone when no agent exists to own it", () => {
    expect(
      legacyDefaultDraftVerdict({
        conversationId: "default",
        agentId: "agent-a",
        agents: [],
      }),
    ).toBe("leave");
  });

  it("leaves the entry alone when the one agent is not the one asking", () => {
    expect(
      legacyDefaultDraftVerdict({
        conversationId: "default",
        agentId: "agent-a",
        agents: ["agent-b"],
      }),
    ).toBe("leave");
  });

  it("only ever speaks about the unowned conversation key", () => {
    expect(
      legacyDefaultDraftVerdict({
        conversationId: "conv-1",
        agentId: "agent-a",
        agents: ["agent-a"],
      }),
    ).toBe("leave");
  });

  it("takes the host's spelling of the unowned key", () => {
    expect(
      legacyDefaultDraftVerdict({
        conversationId: "legacy",
        agentId: "agent-a",
        agents: ["agent-a"],
        unownedConversationId: "legacy",
      }),
    ).toBe("adopt");

    // The default spelling is not adopted when the host named another one.
    expect(
      legacyDefaultDraftVerdict({
        conversationId: "default",
        agentId: "agent-a",
        agents: ["agent-a"],
        unownedConversationId: "legacy",
      }),
    ).toBe("leave");
  });

  it("refuses an empty agent id", () => {
    expect(
      legacyDefaultDraftVerdict({
        conversationId: "default",
        agentId: "",
        agents: [""],
      }),
    ).toBe("leave");
  });
});
