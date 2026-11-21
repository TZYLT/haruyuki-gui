/**
 * Which agent and conversation the shell shows.
 *
 * The conversation page can only read history if it names a pair the engine knows, and
 * the pair is not a preference anybody stored: it is the first agent the engine lists and
 * that agent's default conversation. The default conversation has a fixed id, and the
 * engine's conversation listing deliberately leaves that row out, so these cases pin both
 * halves: a listed default row and an empty list resolve to the same pair, while no agent,
 * a failed call or an unreadable answer resolves to none.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  currentShellConversation,
  firstListedAgent,
  mapConversationIdentity,
  rememberShellConversation,
  resolveShellConversation,
} from "../runtime/conversation.js";

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The refusal the runtime records when a call did not answer. */
const FAILED: CommandReply = { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };

/** An `agent.list` reply naming one agent per id, in the given order. */
function agentsReply(ids: readonly string[]): CommandReply {
  return answered({ agents: ids.map((id) => ({ id })) });
}

/** A `conversation.list` reply carrying the given rows. */
function conversationsReply(rows: readonly Record<string, unknown>[]): CommandReply {
  return answered({ conversations: rows });
}

/** A named conversation row for one agent. */
function namedOf(agentId: string): Record<string, unknown> {
  return { id: "local-conv-3", agent_id: agentId };
}

describe("the conversation the shell shows", () => {
  it("pairs the only agent with its default conversation", () => {
    // The engine's listing carries the agent's named conversations and leaves the
    // default one out, so an agent whose only conversation is the default lists nothing.
    // The pair is still that default conversation, by its engine id.
    expect(mapConversationIdentity(agentsReply(["agent-a"]), conversationsReply([]))).toEqual({
      agentId: "agent-a",
      conversationId: "default",
    });

    // The same answer when a backend does list the row: the pair does not depend on it.
    expect(
      mapConversationIdentity(
        agentsReply(["agent-a"]),
        conversationsReply([{ id: "default", agent_id: "agent-a" }, namedOf("agent-a")]),
      ),
    ).toEqual({ agentId: "agent-a", conversationId: "default" });
  });

  it("chooses the first agent the engine lists, and says so", () => {
    // The runtime state remembers no agent, so there is no remembered choice to prefer.
    // The first listed row is the whole rule; a different agent becomes the shown one
    // through a user action, not through a second rule here.
    const pair = mapConversationIdentity(
      agentsReply(["agent-a", "agent-b"]),
      conversationsReply([namedOf("agent-b")]),
    );

    expect(pair).toEqual({ agentId: "agent-a", conversationId: "default" });
  });

  it("records no conversation when the engine lists no agent", () => {
    expect(firstListedAgent(agentsReply([]))).toBeNull();
    expect(mapConversationIdentity(agentsReply([]), conversationsReply([]))).toBeNull();
  });

  it("records no conversation when a call failed", () => {
    expect(firstListedAgent(FAILED)).toBeNull();
    expect(mapConversationIdentity(FAILED, conversationsReply([]))).toBeNull();
    expect(mapConversationIdentity(agentsReply(["agent-a"]), FAILED)).toBeNull();
  });

  it("records no conversation when the conversation answer carries no rows", () => {
    // An `answered` reply that carries nothing is not a listing: reading it as "the agent
    // has no conversations" would be guessing from a malformed answer.
    expect(mapConversationIdentity(agentsReply(["agent-a"]), answered({}))).toBeNull();
  });
});

describe("resolving the pair through the command path", () => {
  it("asks for the first agent's conversations and returns the pair", async () => {
    const shapes: CommandReply[] = [agentsReply(["agent-a", "agent-b"]), conversationsReply([])];
    const calls: CommandCall[] = [];
    const invoke = vi.fn(async (call: CommandCall) => {
      calls.push(call);

      return shapes[calls.length - 1]!;
    });

    await expect(resolveShellConversation(invoke)).resolves.toEqual({
      agentId: "agent-a",
      conversationId: "default",
    });

    // Two calls, in this order: the agent is what the conversation query is scoped by.
    expect(calls.map((call) => call.capability)).toEqual(["agent.list", "conversation.list"]);
    expect(calls[1]?.body).toEqual({ query: { agent_id: "agent-a" } });
  });

  it("stops after the agent call when the engine names no agent", async () => {
    const invoke = vi.fn(async () => agentsReply([]));

    await expect(resolveShellConversation(invoke)).resolves.toBeNull();

    // Asking a conversation list for an agent that does not exist would be a second
    // question whose answer is already known.
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("does not retry a call that failed", async () => {
    const invoke = vi.fn(async () => FAILED);

    await expect(resolveShellConversation(invoke)).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("counts a thrown call as an unanswered one", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("the command channel is gone");
    });

    await expect(resolveShellConversation(invoke)).resolves.toBeNull();
  });
});

describe("the remembered pair", () => {
  it("is what a later window reads, and is cleared when the answer is none", () => {
    expect(currentShellConversation()).toBeNull();

    rememberShellConversation({ agentId: "agent-a", conversationId: "default" });
    expect(currentShellConversation()).toEqual({ agentId: "agent-a", conversationId: "default" });

    // "The engine named none" replaces an earlier pair: the next window must not paint a
    // conversation the current engine does not have.
    rememberShellConversation(null);
    expect(currentShellConversation()).toBeNull();
  });
});
