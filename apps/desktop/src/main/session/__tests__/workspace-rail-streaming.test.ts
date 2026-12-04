/**
 * The desktop rail's "still writing" flag, end to end through the production
 * chain:
 *
 *   session store -> view.nav value -> the rail's own subscribe/read chain.
 *
 * The store and the rail's state module are the shipped ones; only the bridge
 * transport is a fake. What the window can reach is the claim: a command's
 * transcript notices arrive as whole messages, so a change that carried one must
 * not make the rail draw its conversation as responding. The counter-case is the
 * row's other job -- a real turn must still read as responding while it is
 * writing and stop reading that way when it closes.
 *
 * The engine-side defect that produced the failing state lived in the shared
 * turn table, which both shells read through this same navigation value; this
 * file is the desktop half of the proof that the shared fix reached its surface.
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

const AGENT = "agent-a";
const CONVERSATION = "c-1";

let at = 0;

/** One whole message the merge loop hands the store. */
function final(messageType: string, messageId: string): MergerChange {
  at += 1;

  return {
    kind: "message.final",
    conversationId: CONVERSATION,
    at,
    subagentId: null,
    messageId,
    runId: null,
    messageType,
    body: {},
    authorAgentId: AGENT,
    runtimeAgentId: AGENT,
  } as MergerChange;
}

/** The engine's close signal for a turn. */
function stopped(): MergerChange {
  at += 1;

  return {
    kind: "turn.stopped",
    conversationId: CONVERSATION,
    at,
    subagentId: null,
    runId: "local-run-1",
    turnId: null,
    stopReason: "end_turn",
    authorAgentId: AGENT,
    runtimeAgentId: AGENT,
  } as MergerChange;
}

/** A store with one agent and one conversation, as the shell seeds it. */
function seededStore() {
  at = 0;

  const store = createSessionStore();

  store.ingestAgents([{ id: AGENT, name: "Agent A" }]);
  store.ingestConversations(
    [{ id: CONVERSATION, agent_id: AGENT, last_message_at: "2026-12-04T00:00:00.000Z" }],
    { hasMore: false },
  );

  return store;
}

/** The navigation value the store answers for the selected agent. */
function navValue(store: ReturnType<typeof createSessionStore>): unknown {
  const result = store.select({
    instanceId: "nav",
    selector: "view.nav",
    params: { agentId: AGENT, pinned: [], hasMore: false },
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
    readPage: () =>
      Promise.resolve({
        ok: true,
        rows: [{ conversationId: CONVERSATION, agentId: AGENT, title: "Conversation" }],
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

/** Settle the listing promise chain the rail is waiting on. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
  }
}

/** The last subscription the rail opened, which is the one being answered. */
function lastSubscribe(frames: readonly string[]): SessionFrame {
  const parsed = frames
    .map((text) => JSON.parse(text) as SessionFrame)
    .filter((frame) => frame.t === "session.subscribe");
  const found = [...parsed].reverse()[0];

  if (found === undefined) throw new Error("the rail opened no subscription");

  return found;
}

/** Hand the rail one pushed navigation view, attributed to its open subscription. */
function pushView(
  rail: WorkspaceConversationListStore,
  frame: SessionFrame,
  value: unknown,
  revision: number,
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

/** Whether the rail draws this conversation as still writing. */
function responding(rail: WorkspaceConversationListStore): boolean | null {
  const reading = rail.get();

  if (reading.status !== "ready") return null;

  const row = reading.rows.find((entry) => entry.conversationId === CONVERSATION);

  return row === undefined ? null : row.streaming;
}

describe("the desktop rail's responding flag through the production chain", () => {
  it("draws no responding row after a command's transcript notices", async () => {
    const store = seededStore();

    // A command's own start/end notices, exactly as the merge loop delivers
    // them: whole messages with a process message type and no turn around them.
    store.ingest(final("slash_command_start", "lifecycle-start-1"));
    store.ingest(final("slash_command_end", "lifecycle-end-1"));

    const fake = bridge();
    const rail = createWorkspaceConversationListStore({
      transport: fake.transport,
      instanceId: "rail",
      openConversationId: () => null,
    });

    rail.watch(AGENT);
    await settle();

    pushView(rail, lastSubscribe(fake.frames), navValue(store), 1);

    expect(responding(rail)).toBe(false);
    const reading = rail.get();

    expect(reading.status === "ready" ? reading.rows[0]?.badge : null).toBe(0);
  });

  it("still draws a real turn as responding while it writes, and stops when it closes", async () => {
    const store = seededStore();

    store.ingest(final("user_message", "user-msg-1"));

    const fake = bridge();
    const rail = createWorkspaceConversationListStore({
      transport: fake.transport,
      instanceId: "rail",
      openConversationId: () => null,
    });

    rail.watch(AGENT);
    await settle();

    const frame = lastSubscribe(fake.frames);
    pushView(rail, frame, navValue(store), 1);

    expect(responding(rail)).toBe(true);

    store.ingest(stopped());
    pushView(rail, frame, navValue(store), 2);

    expect(responding(rail)).toBe(false);
  });
});
