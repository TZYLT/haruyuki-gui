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

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "../command/types.js";
import { firstListedAgent, listConversationPage, listedConversations } from "./identity.js";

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

describe("listConversationPage", () => {
  const primary = { agentId: "agent-a", conversationId: "default" };

  it("keeps the primary within the page limit and uses the last visible conversation as the cursor", async () => {
    const rows = Array.from({ length: 51 }, (_, index) => ({
      id: `conversation-${String(index + 1)}`,
      summary: `Conversation ${String(index + 1)}`,
    }));
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(answered({ conversations: rows }))
      .mockResolvedValueOnce(answered({ conversations: rows.slice(49) }));

    const first = await listConversationPage(invoke, primary, null);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.rows).toHaveLength(50);
    expect(first.rows[0]).toEqual({ ...primary, title: null });
    expect(first.rows[1]).toEqual({
      agentId: "agent-a",
      conversationId: "conversation-1",
      title: "Conversation 1",
    });

    const second = await listConversationPage(invoke, primary, first.next);
    expect(second).toEqual({
      ok: true,
      rows: [
        { agentId: "agent-a", conversationId: "conversation-50", title: "Conversation 50" },
        { agentId: "agent-a", conversationId: "conversation-51", title: "Conversation 51" },
      ],
      next: null,
    });
    expect(invoke).toHaveBeenLastCalledWith({
      capability: "conversation.list",
      body: {
        query: {
          agent_id: "agent-a",
          include_hidden: false,
          limit: 51,
          order: "desc",
          after: "conversation-49",
        },
      },
    });
  });

  it("recovers the current agent after the initial identity probe failed", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(answered({ agents: [{ id: "agent-a" }] }))
      .mockResolvedValueOnce(answered({ conversations: [{ id: "named" }] }));

    await expect(listConversationPage(invoke, null, null)).resolves.toEqual({
      ok: true,
      rows: [
        { ...primary, title: null },
        { agentId: "agent-a", conversationId: "named", title: null },
      ],
      next: null,
    });
  });

  it("returns the engine's refusal instead of a successful empty page", async () => {
    const invoke = vi.fn().mockResolvedValue({
      ok: false,
      code: "REJECTED",
      engineText: "List refused.",
    });

    await expect(listConversationPage(invoke, primary, null)).resolves.toEqual({
      ok: false,
      reason: "List refused.",
    });
  });

  it("projects the engine activity timestamp without changing its row order", async () => {
    const lastMessageAt = "2026-10-22T09:00:00Z";
    const updatedAt = "2026-10-23T12:00:00Z";
    const createdAt = "2026-10-21T09:00:00Z";
    const invoke = vi.fn().mockResolvedValue(
      answered({
        conversations: [
          {
            id: "last-message",
            agent_id: "agent-a",
            summary: "Renamed",
            last_message_at: lastMessageAt,
            updated_at: updatedAt,
          },
          { id: "updated", agent_id: "agent-a", last_message_at: null, updated_at: lastMessageAt },
          { id: "created", agent_id: "agent-a", created_at: createdAt },
          { id: "unknown", agent_id: "agent-a", created_at: "unknown" },
        ],
      }),
    );

    const page = await listConversationPage(invoke, { agentId: "agent-a" }, null);

    expect(page).toEqual({
      ok: true,
      rows: [
        {
          agentId: "agent-a",
          conversationId: "last-message",
          title: "Renamed",
          activityAt: lastMessageAt,
        },
        { agentId: "agent-a", conversationId: "updated", title: null, activityAt: lastMessageAt },
        { agentId: "agent-a", conversationId: "created", title: null, activityAt: createdAt },
        { agentId: "agent-a", conversationId: "unknown", title: null },
      ],
      next: null,
    });
  });

  it("projects the fields a page draws and nothing else", async () => {
    const invoke = vi.fn().mockResolvedValueOnce(
      answered({
        conversations: [
          { id: "conversation-1", summary: "With a window", context_window_limit: 400_000 },
          { id: "conversation-2", summary: "Without one" },
        ],
      }),
    );

    const page = await listConversationPage(invoke, primary, null);

    expect(page.ok).toBe(true);
    if (!page.ok) return;

    const [current, withWindow, withoutWindow] = page.rows;

    // The primary is addressable but the listing says nothing about its window.
    expect(current).toEqual({ agentId: "agent-a", conversationId: "default", title: null });
    // The window a row states is filed from the raw row by the store's own
    // path, so the projection neither carries it nor invents a key for it.
    expect(withWindow).toEqual({
      agentId: "agent-a",
      conversationId: "conversation-1",
      title: "With a window",
    });
    expect(withoutWindow).toEqual({
      agentId: "agent-a",
      conversationId: "conversation-2",
      title: "Without one",
    });
    expect(withWindow).not.toHaveProperty("context_window_limit");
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
