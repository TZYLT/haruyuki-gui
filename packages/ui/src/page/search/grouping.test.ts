/**
 * Grouping tests.
 *
 * The ordering rules are the interesting part: the engine owns ranking, so the
 * grouping must preserve first-seen order at both levels and the engine's order
 * inside one conversation. A sort here would be a second definition of "best".
 */

import { describe, expect, it } from "vitest";

import { groupSearchHits } from "./grouping.js";
import { hit } from "./test-fixtures.js";

describe("groupSearchHits", () => {
  it("returns no groups for no hits", () => {
    expect(groupSearchHits([])).toEqual([]);
  });

  it("groups by agent and then by conversation", () => {
    const groups = groupSearchHits([
      hit({ agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" }),
      hit({ agentId: "agent-a", conversationId: "conversation-1", messageId: "message-2" }),
      hit({ agentId: "agent-a", conversationId: "conversation-2", messageId: "message-3" }),
      hit({ agentId: "agent-b", conversationId: "conversation-3", messageId: "message-4" }),
    ]);

    expect(groups.map((group) => group.agentId)).toEqual(["agent-a", "agent-b"]);
    expect(groups[0]?.conversations.map((group) => group.conversationId)).toEqual([
      "conversation-1",
      "conversation-2",
    ]);
    expect(groups[0]?.conversations[0]?.hits.map((entry) => entry.messageId)).toEqual([
      "message-1",
      "message-2",
    ]);
    expect(groups[1]?.conversations[0]?.hits.map((entry) => entry.messageId)).toEqual([
      "message-4",
    ]);
  });

  it("keeps first-seen order rather than sorting the ids", () => {
    const groups = groupSearchHits([
      hit({ agentId: "agent-z", conversationId: "conversation-z" }),
      hit({ agentId: "agent-a", conversationId: "conversation-a" }),
    ]);

    expect(groups.map((group) => group.agentId)).toEqual(["agent-z", "agent-a"]);
  });

  it("keeps the engine's order inside one conversation", () => {
    const groups = groupSearchHits([
      hit({ messageId: "rank-1" }),
      hit({ messageId: "rank-2" }),
      hit({ messageId: "rank-3" }),
    ]);

    expect(groups[0]?.conversations[0]?.hits.map((entry) => entry.messageId)).toEqual([
      "rank-1",
      "rank-2",
      "rank-3",
    ]);
  });

  it("does not mutate or re-order the input array", () => {
    const hits = [
      hit({ agentId: "agent-b", messageId: "message-b" }),
      hit({ agentId: "agent-a", messageId: "message-a" }),
    ];
    const snapshot = [...hits];

    groupSearchHits(hits);

    expect(hits).toEqual(snapshot);
  });
});
