/**
 * The reason a queue row left: the reading the fold applies and the store
 * reports.
 *
 * Two things are pinned here, and they fail independently:
 *
 * - the queue table keeps the engine's own disposition beside the id it applies,
 *   so `dequeued` and `cancelled` are not collapsed into "gone";
 * - the store hands that reading to a shell sink when - and only when - a frame
 *   stated one, because the renderer's queue entity has no slot for a transition
 *   that already happened.
 *
 * A bare id is accepted as a departure with no reason: the id is a fact, the
 * reason is not, and guessing one would put a word on a transition nobody
 * described.
 */

import { describe, expect, it } from "vitest";

import type { MergerChange } from "../merge/types.js";
import { createQueueTable, queueDeparturesOf, QUEUE_DEPARTURE_DISPOSITIONS } from "./queue.js";
import type { QueueDeparturesReading } from "./queue.js";
import { createSessionStore } from "./store.js";

/** One queue entry as the engine sends it. */
function item(id: string): Record<string, unknown> {
  return { id: `row-${id}`, client_message_id: id, kind: "message", content: `body-${id}` };
}

/** A change carrying one queue payload for one conversation. */
function changeOf(
  payload: unknown,
  kind: "state.queue" | "state.subagents" = "state.queue",
  conversationId = "conv-1",
  at = 1,
): MergerChange {
  return {
    kind,
    authorAgentId: "agent-1",
    runtimeAgentId: "agent-1",
    subagentId: null,
    conversationId,
    at,
    value: payload,
  };
}

/** The departures a payload names, read through the selector. */
function departuresOf(payload: Record<string, unknown>): readonly unknown[] | null {
  return queueDeparturesOf(changeOf(payload))?.departures ?? null;
}

describe("the disposition the contract has", () => {
  it("is the two words the payload uses", () => {
    // Red when: a third word is invented here, or one of the engine's is
    // dropped. This tuple is the only spelling the reading publishes.
    expect([...QUEUE_DEPARTURE_DISPOSITIONS]).toEqual(["dequeued", "cancelled"]);
  });
});

describe("the queue table keeps the reason it applied", () => {
  it("publishes the disposition beside each removed id", () => {
    // Red when: the fold keeps only the id, which is exactly the loss this
    // reading exists to stop - a page can then say a row is gone but not why.
    const table = createQueueTable();

    table.apply(changeOf({ queue: [item("a"), item("b"), item("c"), item("d")], removed: [] }));

    const signal = table.apply(
      changeOf({
        queue: [item("a"), item("b"), item("c"), item("d")],
        removed: [
          { client_message_id: "a", disposition: "dequeued" },
          { client_message_id: "b", disposition: "cancelled" },
          { client_message_id: "c", disposition: "archived" },
          { client_message_id: "d" },
        ],
      }),
    );

    expect(signal.departures).toEqual([
      { itemId: "a", disposition: "dequeued" },
      { itemId: "b", disposition: "cancelled" },
      { itemId: "c", disposition: null },
      { itemId: "d", disposition: null },
    ]);
    expect(signal.removed).toEqual(["a", "b", "c", "d"]);
  });

  it("says nothing left when a frame states no departures", () => {
    const table = createQueueTable();

    const signal = table.apply(changeOf({ queue: [item("a")], removed: [] }));

    expect(signal.departures).toEqual([]);
  });

  it("reports no departures for a refused change", () => {
    const table = createQueueTable();

    const signal = table.apply(changeOf({ queue: "not a list" }));

    expect(signal.effect).toBe("ignored");
    expect(signal.departures).toEqual([]);
  });
});

describe("queueDeparturesOf", () => {
  it("reads the departures of a queue payload", () => {
    const reading = queueDeparturesOf(
      changeOf({
        queue: [item("a"), item("b")],
        removed: [{ client_message_id: "b", disposition: "cancelled" }],
      }),
    );

    expect(reading).toEqual({
      conversationId: "conv-1",
      departures: [{ itemId: "b", disposition: "cancelled" }],
    });
  });

  it("reads a bare id string as a departure with no stated reason", () => {
    expect(departuresOf({ queue: [item("a")], removed: ["a"] })).toEqual([
      { itemId: "a", disposition: null },
    ]);
  });

  it("answers an empty reading when the payload said nobody left", () => {
    // Red when: `[]` and "no statement" collapse into the same `null`. An empty
    // list is an answer, and a page may want to clear its own echo with it.
    expect(departuresOf({ queue: [item("a")], removed: [] })).toEqual([]);
  });

  it("skips records that name no entry", () => {
    // The id is what a departure is filed under; a record without one is counted
    // by the fold but cannot be a reading here.
    expect(departuresOf({ queue: [], removed: [{ disposition: "dequeued" }, 7] })).toEqual([]);
  });

  it("answers null for another kind, a missing conversation, or no payload", () => {
    expect(queueDeparturesOf(changeOf({ removed: [] }, "state.subagents"))).toBeNull();
    expect(queueDeparturesOf(changeOf({ removed: [] }, "state.queue", ""))).toBeNull();
    expect(queueDeparturesOf(changeOf("not an object"))).toBeNull();
    expect(queueDeparturesOf(changeOf(null))).toBeNull();
  });

  it("answers null rather than throwing on a hostile payload", () => {
    const hostile = {
      get removed(): unknown {
        throw new Error("a socket payload is not trusted");
      },
    };

    expect(queueDeparturesOf(changeOf(hostile))).toBeNull();
  });
});

describe("the store reports a departure to its sink", () => {
  /** One snapshot that also states which entries left, and why. */
  function departing(
    ids: readonly string[],
    removed: readonly Record<string, unknown>[],
    at = 2,
  ): MergerChange {
    return changeOf({ queue: ids.map(item), removed }, "state.queue", "conv-1", at);
  }

  it("hands the reason over when a frame states one", () => {
    // Red when: the store applies the departure but forgets to report it. The
    // mark comes off the page, and the page can never say whether the row
    // started or was withdrawn.
    const readings: QueueDeparturesReading[] = [];
    const store = createSessionStore({ onQueueDepartures: (reading) => readings.push(reading) });

    store.ingest(departing(["a", "b"], [], 1));
    expect(readings).toEqual([]);

    store.ingest(departing(["a", "b"], [{ client_message_id: "b", disposition: "dequeued" }], 2));

    expect(readings).toEqual([
      {
        conversationId: "conv-1",
        departures: [{ itemId: "b", disposition: "dequeued" }],
      },
    ]);
    expect(store.getSnapshot().queues.get("conv-1")?.count).toBe(1);
  });

  it("does not report a frame that stated no departure", () => {
    const readings: QueueDeparturesReading[] = [];
    const store = createSessionStore({ onQueueDepartures: (reading) => readings.push(reading) });

    store.ingest(departing(["a"], []));

    expect(readings).toEqual([]);
  });

  it("keeps the frame when the sink throws", () => {
    const store = createSessionStore({
      onQueueDepartures: () => {
        throw new Error("a shell sink is not trusted");
      },
    });

    store.ingest(departing(["a", "b"], [{ client_message_id: "a", disposition: "cancelled" }]));

    expect(store.getSnapshot().queues.get("conv-1")?.items).toEqual([item("b")]);
  });
});
