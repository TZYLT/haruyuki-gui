/**
 * The desktop rail's badge, end to end through the production chain:
 *
 *   real session store -> view.nav value -> the rail's own subscribe/read chain.
 *
 * The store and the rail's state module are the shipped ones; only the bridge
 * transport is a fake. The claim is the one the window can reach: switching the
 * rail from Agent A to Agent B, whose primary conversation is also `default`,
 * moves the badge to that agent's own count instead of carrying A's over, and a
 * pushed row that names another agent is not filed under this generation.
 */
import { describe, expect, it } from "vitest";

import type { MergerChange } from "@haruyuki/core";
import { createSessionStore } from "@haruyuki/core";
import type { SelectResult } from "@haruyuki/protocol";

import {
  createWorkspaceConversationListStore,
  type ConversationListTransport,
  type WorkspaceConversationListStore,
} from "../../../renderer/workspace-conversation-list-state.js";

const A = "agent-a";
const B = "agent-b";
const DEFAULT_ID = "default";

let at = 0;

function opened(conversationId: string, agentId: string, runId: string): MergerChange {
  at += 1;

  return {
    kind: "message.delta",
    conversationId,
    at,
    subagentId: null,
    messageId: `m-${runId}`,
    runId,
    runSeq: 1,
    text: "hello",
    parts: [],
    first: true,
    authorAgentId: agentId,
    runtimeAgentId: agentId,
  } as MergerChange;
}

function stopped(conversationId: string, agentId: string, runId: string): MergerChange {
  at += 1;

  return {
    kind: "turn.stopped",
    conversationId,
    at,
    subagentId: null,
    runId,
    turnId: null,
    stopReason: "end_turn",
    authorAgentId: agentId,
    runtimeAgentId: agentId,
  } as MergerChange;
}

function closeTurn(
  store: ReturnType<typeof createSessionStore>,
  conversationId: string,
  agentId: string,
  runId: string,
): void {
  store.ingest(opened(conversationId, agentId, runId));
  store.ingest(stopped(conversationId, agentId, runId));
}

/** Fetch one agent's page, as the rail does when the scope moves. */
function list(store: ReturnType<typeof createSessionStore>, agentId: string): void {
  store.ingestConversations(
    [{ id: DEFAULT_ID, agent_id: agentId, last_message_at: "2026-01-01T00:00:00.000Z" }],
    { hasMore: false },
  );
}

function navValue(store: ReturnType<typeof createSessionStore>, agentId: string): unknown {
  const result = store.select({
    instanceId: `nav-${agentId}`,
    selector: "view.nav",
    params: { agentId, pinned: [], hasMore: false },
  }) as SelectResult;

  return result.value;
}

/** One frame the rail submitted, as far as this suite reads it. */
interface SessionFrame {
  readonly t: string;
  readonly body: {
    readonly instanceId: string;
    readonly selector: string;
    readonly params: Record<string, unknown>;
  };
}

/** The fake bridge: one listing page per scope, and every frame it was handed. */
function bridge() {
  const frames: string[] = [];

  const transport: ConversationListTransport = {
    readPage: (request) =>
      Promise.resolve({
        ok: true,
        rows: [
          {
            conversationId: DEFAULT_ID,
            agentId: request.agentId,
            title: `Default of ${request.agentId}`,
          },
        ],
        next: null,
      }),
    subscribe: (frame) => {
      frames.push(frame);
    },
    unsubscribe: (frame) => {
      frames.push(frame);
    },
  };

  return { transport, frames };
}

function sessionFrames(frames: readonly string[]): SessionFrame[] {
  return frames
    .map((text) => JSON.parse(text) as SessionFrame)
    .filter((frame) => frame.t === "session.subscribe" || frame.t === "session.unsubscribe");
}

/** Settle the listing promise chain the rail is waiting on. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
  }
}

/** The last subscription the rail opened, which is the one being answered. */
function lastSubscribe(frames: readonly SessionFrame[]): SessionFrame {
  const found = [...frames].reverse().find((frame) => frame.t === "session.subscribe");

  if (found === undefined) throw new Error("the rail opened no subscription");

  return found;
}

/** Hand the rail one pushed navigation view, attributed to its open subscription. */
function pushView(
  rail: WorkspaceConversationListStore,
  frame: SessionFrame,
  value: unknown,
  revision = 1,
): void {
  rail.receive(
    JSON.stringify({
      t: "session.view",
      body: {
        instanceId: frame.body.instanceId,
        selector: "view.nav",
        params: frame.body.params,
        epoch: 1,
        revision,
        value,
      },
    }),
  );
}

/** The badge the rail draws for one conversation, or `null` when it draws no row. */
function badgeOf(rail: WorkspaceConversationListStore, conversationId: string): number | null {
  const reading = rail.get();

  if (reading.status !== "ready") return null;

  const row = reading.rows.find((entry) => entry.conversationId === conversationId);

  return row === undefined ? null : row.badge;
}

describe("the rail's badge through the production chain", () => {
  it("reads each agent's own default badge after the scope moves", async () => {
    const store = createSessionStore();

    store.ingestAgents([
      { id: A, name: "Agent A" },
      { id: B, name: "Agent B" },
    ]);

    list(store, A);
    closeTurn(store, DEFAULT_ID, A, "a-1");
    closeTurn(store, DEFAULT_ID, A, "a-2");

    const fake = bridge();
    const rail = createWorkspaceConversationListStore({
      transport: fake.transport,
      instanceId: "rail",
      openConversationId: () => null,
    });

    rail.watch(A);
    await settle();

    const frameA = lastSubscribe(sessionFrames(fake.frames));

    // The subscription itself is scoped by the agent: the rail asks for one
    // agent's rows, and the row states that agent again.
    expect(frameA.body.params["agentId"]).toBe(A);

    pushView(rail, frameA, navValue(store, A));

    expect(badgeOf(rail, DEFAULT_ID)).toBe(2);

    // The reader switches to Agent B, whose primary conversation is also
    // `default` and which finished one turn of its own.
    list(store, B);
    closeTurn(store, DEFAULT_ID, B, "b-1");

    rail.watch(B);
    await settle();

    const frameB = lastSubscribe(sessionFrames(fake.frames));

    expect(frameB.body.params["agentId"]).toBe(B);

    pushView(rail, frameB, navValue(store, B));

    // B's own one, not A's two carried across the scope change.
    expect(badgeOf(rail, DEFAULT_ID)).toBe(1);

    // The reader comes back to Agent A on the same home. The rail asks for A's
    // page again and draws A's own two, with none of B's one added.
    list(store, A);
    rail.watch(A);
    await settle();

    pushView(rail, lastSubscribe(sessionFrames(fake.frames)), navValue(store, A));

    expect(badgeOf(rail, DEFAULT_ID)).toBe(2);
  });

  it("does not file a pushed row that names another agent", async () => {
    const logs: { code: string; detail?: Record<string, unknown> }[] = [];
    const fake = bridge();
    const rail = createWorkspaceConversationListStore({
      transport: fake.transport,
      instanceId: "rail",
      openConversationId: () => null,
      log: (code, detail) => {
        logs.push({ code, ...(detail === undefined ? {} : { detail }) });
      },
    });

    rail.watch(A);
    await settle();

    const frame = lastSubscribe(sessionFrames(fake.frames));

    pushView(rail, frame, {
      rows: [
        {
          conversationId: DEFAULT_ID,
          agentId: A,
          badge: 2,
          unread: 2,
          streaming: false,
        },
      ],
      hasMore: false,
    });

    expect(badgeOf(rail, DEFAULT_ID)).toBe(2);

    pushView(
      rail,
      frame,
      {
        rows: [
          {
            conversationId: DEFAULT_ID,
            agentId: B,
            badge: 5,
            unread: 5,
            streaming: false,
          },
        ],
        hasMore: false,
      },
      2,
    );

    // The row says B, the generation is A: the conversation id alone would have
    // put B's five on A's rail, and A's own reading must not be replaced by it.
    expect(badgeOf(rail, DEFAULT_ID)).toBe(2);
    expect(logs.some((entry) => entry.code === "CONVERSATION_LIST_FOREIGN_VIEW")).toBe(true);
  });
});
