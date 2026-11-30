/**
 * Fixtures shared by the view selector suites.
 *
 * Test support only: no runtime module imports this file, and it does not end
 * in `.test.ts`, so vitest never mistakes it for a suite. Each builder
 * constructs the smallest entity a case needs, once, so the per-selector suites
 * cannot drift into disagreeing about what a conversation with an open turn, a
 * decided approval or a departed row looks like.
 */

import type {
  AgentEntity,
  ApprovalEntity,
  ConversationEntity,
  SessionSnapshot,
  SubagentEntity,
  TurnEntity,
} from "@haruyuki/protocol";

import { createViewSelectors, type ViewSelectors } from "./view.js";

/** An agent holding three conversations, in engine order. */
export const AGENT: AgentEntity = {
  agentId: "agent-1",
  name: "Agent One",
  description: null,
  // Composed upstream; only the rows that are there can be returned.
  capabilities: {
    "agent.get": { state: "available" },
    "agent.list": { state: "unavailable", reason: "feature-off" },
    "memory.read": { state: "unknown", reason: "not-probed" },
  },
  conversations: ["conv-1", "conv-2", "conv-3"],
};

/** The agent's context view, as the usage fold publishes it. */
export const CONTEXT = {
  tokens: 2000,
  limit: 8000,
  source: "agent-config" as const,
  percentage: 25,
  parts: { system: 100, tools: 50, messages: 1850 },
  estimated: false,
};

/** A conversation that is fine and holds one open turn. */
export function conversation(
  conversationId: string,
  overrides: Partial<ConversationEntity> = {},
): ConversationEntity {
  return {
    conversationId,
    agentId: AGENT.agentId,
    row: { title: `title-${conversationId}` },
    lastActivityAt: `2026-11-18T00:00:0${conversationId.slice(-1)}Z`,
    turns: [`turn-${conversationId}`],
    context: CONTEXT,
    incompleteTurnRefs: [],
    ...overrides,
  };
}

/** One turn, open unless a caller says otherwise. */
export function turn(turnRef: string, conversationId: string, open = true): TurnEntity {
  return {
    turnRef,
    turnId: open ? null : `turn-id-${turnRef}`,
    runId: null,
    conversationId,
    stopReason: open ? null : "end_turn",
    open,
    blocks: [],
    usage: null,
    incomplete: false,
    startedAt: 1,
    finishedAt: open ? null : 2,
  };
}

/** One approval request; `state` decides whether it counts as pending. */
export function approval(
  conversationId: string,
  state: ApprovalEntity["state"],
  requestId = `req-${conversationId}-${state}`,
): ApprovalEntity {
  return {
    requestId,
    agentId: AGENT.agentId,
    conversationId,
    toolName: "run",
    input: {},
    toolCallId: null,
    suggestions: [],
    blockedPath: null,
    state,
    requestedAt: 1,
  };
}

/** Build a snapshot out of the parts a test cares about. */
export function snapshot(parts: {
  agents?: readonly AgentEntity[];
  conversations?: readonly ConversationEntity[];
  turns?: readonly TurnEntity[];
  subagents?: ReadonlyMap<string, readonly SubagentEntity[]>;
  approvals?: ReadonlyMap<string, readonly ApprovalEntity[]>;
}): SessionSnapshot {
  return {
    revision: 1,
    epoch: 1,
    agents: new Map((parts.agents ?? [AGENT]).map((agent) => [agent.agentId, agent])),
    conversations: new Map(
      (parts.conversations ?? []).map((entity) => [entity.conversationId, entity]),
    ),
    turns: new Map((parts.turns ?? []).map((entity) => [entity.turnRef, entity])),
    blocks: new Map(),
    queues: new Map(),
    subagents: parts.subagents ?? new Map(),
    usage: new Map(),
    approvals: parts.approvals ?? new Map(),
    devices: new Map(),
  };
}

/** A snapshot holding the agent and its three conversations. */
export const FULL: SessionSnapshot = snapshot({
  conversations: [
    conversation("conv-1"),
    // A conversation that left the engine's list but keeps its row.
    conversation("conv-2", { turns: [] }),
    conversation("conv-3", { context: null, incompleteTurnRefs: ["turn-conv-3"] }),
  ],
  turns: [
    turn("turn-conv-1", "conv-1", true),
    turn("turn-conv-2", "conv-2", false),
    turn("turn-conv-3", "conv-3", false),
  ],
  approvals: new Map([
    [
      AGENT.agentId,
      [approval("conv-1", "pending"), approval("conv-1", "decided"), approval("conv-1", "expired")],
    ],
  ]),
});

/** The selectors over a fixed snapshot, with nothing else injected. */
export function selectorsOver(snap: SessionSnapshot): ViewSelectors {
  return createViewSelectors({ snapshot: () => snap });
}
