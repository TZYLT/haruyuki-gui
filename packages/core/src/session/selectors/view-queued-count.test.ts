/**
 * The queued count, pinned from the three directions a line on the page needs it.
 *
 * `view.queuedCount` exists so a page can say how many turns are waiting without
 * counting anything itself. Three properties make that honest, and each has a
 * wrong rule it catches:
 *
 * - **The figure is the queue's own length.** Reading the entity the fold
 *   published, rather than counting frame text or the items a page happens to
 *   hold, keeps one number in one place.
 * - **An absent row is an empty queue.** The page draws nothing when nothing is
 *   waiting, so this row has to answer zero rather than refuse. `entity.queue`
 *   deliberately refuses the same case; the difference is the reader, not the
 *   data.
 * - **One conversation at a time.** A total across conversations would put one
 *   tab's backlog on another tab's line.
 *
 * The last case runs through the real store, because the count's value is only
 * half of what a page depends on: the other half is that the subscription is
 * re-run when the queue moves and stays quiet when it does not.
 */

import { describe, expect, it } from "vitest";

import type { QueueEntity, SessionSnapshot } from "@haruyuki/protocol";

import { createSessionStore } from "../store.js";
import { createViewSelectors } from "./view.js";

/** One queue entity holding the given number of entries. */
function queueOf(conversationId: string, length: number): QueueEntity {
  return Object.freeze({
    conversationId,
    items: Object.freeze(
      Array.from({ length }, (_unused, index) => Object.freeze({ id: `row-${index}` })),
    ),
    count: length,
  });
}

/** The smallest snapshot these cases need: no rows but the queues. */
function snapshot(queues: ReadonlyMap<string, QueueEntity>): SessionSnapshot {
  return {
    revision: 1,
    epoch: 1,
    agents: new Map(),
    conversations: new Map(),
    turns: new Map(),
    blocks: new Map(),
    queues,
    subagents: new Map(),
    usage: new Map(),
    approvals: new Map(),
    devices: new Map(),
  };
}

/** Run the count over one snapshot and require an answer. */
function countOver(queues: ReadonlyMap<string, QueueEntity>, conversationId: string): unknown {
  const selectors = createViewSelectors({ snapshot: () => snapshot(queues) });
  const outcome = selectors.run("view.queuedCount", { conversationId });

  expect(outcome.ok).toBe(true);

  return outcome.ok ? outcome.value : undefined;
}

describe("view.queuedCount", () => {
  it("answers the queue's own length", () => {
    expect(countOver(new Map([["c-1", queueOf("c-1", 3)]]), "c-1")).toBe(3);
  });

  it("answers zero for a conversation no queue frame has arrived for", () => {
    // A refusal here would leave the page choosing between inventing a zero and
    // drawing an error for the ordinary state of a session that just started.
    expect(countOver(new Map(), "c-1")).toBe(0);
  });

  it("answers zero for a queue the engine emptied", () => {
    // Distinct from the case above only in what the store holds, and it has to
    // read the same: an empty queue is nothing waiting, not nothing known.
    expect(countOver(new Map([["c-1", queueOf("c-1", 0)]]), "c-1")).toBe(0);
  });

  it("keeps one conversation's queue out of another's figure", () => {
    const queues = new Map([
      ["c-1", queueOf("c-1", 1)],
      ["c-2", queueOf("c-2", 5)],
    ]);

    expect(countOver(queues, "c-1")).toBe(1);
    expect(countOver(queues, "c-2")).toBe(5);
    // A conversation with no row of its own is zero even while others are busy.
    expect(countOver(queues, "c-3")).toBe(0);
  });

  it("refuses a request without a conversation id", () => {
    const selectors = createViewSelectors({ snapshot: () => snapshot(new Map()) });

    for (const params of [{}, { conversationId: 42 }, { conversationId: "" }]) {
      const outcome = selectors.run("view.queuedCount", params);

      expect(outcome.ok, `accepted ${JSON.stringify(params)}`).toBe(false);
    }
  });
});

describe("view.queuedCount through the store", () => {
  /** One queue snapshot, as the engine reports it. */
  function queueFrame(at: number, conversationId: string, ids: readonly string[]) {
    return {
      conversationId,
      at,
      subagentId: null,
      kind: "state.queue",
      value: {
        type: "update_queue",
        queue: ids.map((id) => ({ id: `row-${id}`, client_message_id: id, kind: "message" })),
        removed: [],
      },
      authorAgentId: "agent-a",
      runtimeAgentId: "agent-a",
    } as never;
  }

  /** A store seeded with two conversations, so "another one" is real. */
  function seeded() {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a", name: "Agent A" }]);
    store.ingestConversations(
      [
        { id: "c-1", agent_id: "agent-a", last_message_at: "2026-11-19T00:00:00.000Z" },
        { id: "c-2", agent_id: "agent-a", last_message_at: "2026-11-19T00:00:00.000Z" },
      ],
      { hasMore: false },
    );

    return store;
  }

  it("is answered from the store, and re-run only when this queue moves", () => {
    const store = seeded();
    const frames: unknown[] = [];
    const release = store.subscribe(
      { instanceId: "tab-1", selector: "view.queuedCount", params: { conversationId: "c-1" } },
      (result) => frames.push(result.value),
    );

    // Nothing queued yet: the line has nothing to say, and the store says so
    // rather than refusing the question.
    expect(frames).toEqual([0]);

    store.ingest(queueFrame(2, "c-1", ["m-1", "m-2"]));

    expect(frames.at(-1)).toBe(2);

    // Another conversation's queue is none of this subscription's business: the
    // affinity entry scopes the row to `queues` narrowed by `conversationId`, and
    // without that scope this figure would be re-sent per change in the session.
    const before = frames.length;

    store.ingest(queueFrame(3, "c-2", ["m-3", "m-4", "m-5"]));

    expect(frames).toHaveLength(before);
    expect(frames.at(-1)).toBe(2);

    // The engine reports this queue empty. The count follows it down; a line that
    // only ever grew would keep claiming turns that already started.
    store.ingest(queueFrame(4, "c-1", []));

    expect(frames.at(-1)).toBe(0);

    release();
  });
});
