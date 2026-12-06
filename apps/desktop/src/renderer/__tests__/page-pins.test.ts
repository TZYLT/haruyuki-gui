/**
 * What a page tab's params pin, and what they refuse to pin.
 *
 * The two questions here are the ones a caller cannot answer for itself without
 * inventing a rule: whether a half-written pair counts, and what an absent or
 * malformed half reads as. Both answers are `null`, never a substitute, because
 * the callers that use them either fall back in the open or refuse -- and a
 * reader that mixed a pinned half with the window's other half would present a
 * pair nobody opened.
 */

import { describe, expect, it } from "vitest";

import { pinnedAgentOf, pinnedConversationOf, pinnedPairOf } from "../page-pins.js";

describe("what a page's params pin", () => {
  it("reads a complete pair", () => {
    expect(pinnedPairOf({ agentId: "agent-a", conversationId: "conv-1" })).toEqual({
      agentId: "agent-a",
      conversationId: "conv-1",
    });
  });

  it("pins nothing when only the agent is named", () => {
    // Half a pair is not a pair: a caller that filled in the conversation from
    // the window would be presenting a conversation this tab never named.
    expect(pinnedPairOf({ agentId: "agent-a" })).toBeNull();
    expect(pinnedAgentOf({ agentId: "agent-a" })).toBe("agent-a");
    expect(pinnedConversationOf({ agentId: "agent-a" })).toBeNull();
  });

  it("pins nothing when only the conversation is named", () => {
    // The other half of the same rule: a conversation with no owner is not this
    // tab's to attribute, so the whole pair falls back rather than half of it.
    expect(pinnedPairOf({ conversationId: "conv-1" })).toBeNull();
    expect(pinnedConversationOf({ conversationId: "conv-1" })).toBe("conv-1");
    expect(pinnedAgentOf({ conversationId: "conv-1" })).toBeNull();
  });

  it("pins nothing for a tab that names neither half", () => {
    expect(pinnedPairOf({})).toBeNull();
    expect(pinnedPairOf({ section: "graph" })).toBeNull();
  });

  it("refuses an empty string, a number and a null as a name", () => {
    for (const value of ["", 7, null, undefined, {}, ["agent-a"]]) {
      expect(pinnedAgentOf({ agentId: value })).toBeNull();
      expect(pinnedConversationOf({ conversationId: value })).toBeNull();
    }
  });
});
