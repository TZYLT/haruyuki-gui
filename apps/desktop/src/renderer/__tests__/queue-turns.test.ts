/**
 * The queue-turns subscription.
 *
 * The store answers two questions a concurrent-work page depends on: the rows are
 * the engine's queue in its own order, and an answer for another conversation is
 * never applied. The frame mechanics are checked with a fake preload that records
 * what the store submitted and feeds back the frames the main process would
 * deliver.
 */

import { describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { createQueueTurnsStore, readQueueTurns } from "../queue-turns.js";

/** One `session.view` frame for the queue selector. */
function viewFrame(options: {
  readonly conversationId: string;
  readonly revision: number;
  readonly value: unknown;
}): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 1,
    t: "session.view",
    body: {
      instanceId: "test",
      selector: "entity.queue",
      params: { conversationId: options.conversationId },
      revision: options.revision,
      value: options.value,
    },
  });
}

/** A fake preload that records the submitted frames. */
function fakeBridge(): {
  readonly frames: string[];
  invoke: (channel: string, payload?: unknown) => Promise<unknown>;
} {
  const frames: string[] = [];

  return {
    frames,
    invoke: (channel, payload) => {
      if (channel === BRIDGE_CHANNEL_NAMES.frameSubmit && typeof payload === "string") {
        frames.push(payload);
      }

      return Promise.resolve(undefined);
    },
  };
}

describe("readQueueTurns", () => {
  it("projects the engine's items in their own order", () => {
    const turns = readQueueTurns({
      conversationId: "conv-1",
      items: [
        { id: "row-1", content: "first" },
        { id: "row-2", content: "second", paused: true },
      ],
      count: 2,
    });

    expect(turns).toEqual([
      { itemId: "row-1", text: "first", paused: false },
      { itemId: "row-2", text: "second", paused: true },
    ]);
  });

  it("refuses a value that is not a queue", () => {
    expect(readQueueTurns({ items: "nope" })).toBeNull();
    expect(readQueueTurns(null)).toBeNull();
    expect(readQueueTurns({ items: [1] })).toBeNull();
  });
});

describe("the queue-turns store", () => {
  it("subscribes on watch and applies a matching answer", () => {
    const bridge = fakeBridge();
    const store = createQueueTurnsStore({ bridge, instanceId: "tab-1" });

    expect(store.get()).toEqual({ kind: "loading" });

    store.watch("conv-1");

    expect(bridge.frames).toHaveLength(1);
    expect(JSON.parse(bridge.frames[0] ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: { selector: "entity.queue", params: { conversationId: "conv-1" } },
    });

    store.receive(
      viewFrame({
        conversationId: "conv-1",
        revision: 2,
        value: { conversationId: "conv-1", items: [{ id: "row-1", content: "hi" }], count: 1 },
      }),
    );

    expect(store.get()).toEqual({
      kind: "ready",
      turns: [{ itemId: "row-1", text: "hi", paused: false }],
    });
  });

  it("ignores an answer for another conversation", () => {
    const bridge = fakeBridge();
    const store = createQueueTurnsStore({ bridge, instanceId: "tab-1" });

    store.watch("conv-1");
    store.receive(
      viewFrame({
        conversationId: "conv-2",
        revision: 1,
        value: { conversationId: "conv-2", items: [{ id: "x", content: "other" }], count: 1 },
      }),
    );

    expect(store.get()).toEqual({ kind: "loading" });
  });

  it("draws a refusal for a conversation with no queue frame as an empty queue", () => {
    const bridge = fakeBridge();
    const store = createQueueTurnsStore({ bridge, instanceId: "tab-1" });

    store.watch("conv-1");
    store.receive(
      viewFrame({
        conversationId: "conv-1",
        revision: 1,
        value: { ok: false, code: "BAD_PARAMS" },
      }),
    );

    expect(store.get()).toEqual({ kind: "ready", turns: [] });
  });

  it("leaves the queue when the conversation is cleared", () => {
    const bridge = fakeBridge();
    const store = createQueueTurnsStore({ bridge, instanceId: "tab-1" });

    store.watch("conv-1");
    store.watch(null);

    expect(store.get()).toEqual({ kind: "loading" });
    expect(JSON.parse(bridge.frames.at(-1) ?? "{}")).toMatchObject({ t: "session.unsubscribe" });
  });
});

describe("the queue after a removal", () => {
  it("draws the shorter list the re-read answers with", () => {
    const bridge = fakeBridge();
    const store = createQueueTurnsStore({ bridge, instanceId: "tab-1" });

    store.watch("conv-1");
    store.receive(
      viewFrame({
        conversationId: "conv-1",
        revision: 1,
        value: {
          conversationId: "conv-1",
          items: [
            { id: "row-1", content: "first" },
            { id: "row-2", content: "second" },
          ],
          count: 2,
        },
      }),
    );

    expect(store.get().kind === "ready" ? store.get() : null).toMatchObject({
      turns: [{ itemId: "row-1" }, { itemId: "row-2" }],
    });

    // The reader pressed remove: the store re-asks, and the engine's next answer is
    // the queue without that row. One expansion of the list proves the re-read.
    store.refresh();

    expect(JSON.parse(bridge.frames.at(-1) ?? "{}")).toMatchObject({
      t: "session.subscribe",
      body: { selector: "entity.queue", params: { conversationId: "conv-1" } },
    });

    store.receive(
      viewFrame({
        conversationId: "conv-1",
        revision: 2,
        value: {
          conversationId: "conv-1",
          items: [{ id: "row-2", content: "second" }],
          count: 1,
        },
      }),
    );

    const reading = store.get();

    expect(reading.kind).toBe("ready");
    expect(reading.kind === "ready" ? reading.turns : []).toEqual([
      { itemId: "row-2", text: "second", paused: false },
    ]);
  });

  it("records the reason a row left when the push for it arrives", () => {
    const bridge = fakeBridge();
    const store = createQueueTurnsStore({ bridge, instanceId: "tab-1" });

    store.watch("conv-1");
    store.receive(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 1,
        t: "session.view",
        body: {
          instanceId: "queue-departures",
          selector: "view.queueDepartures",
          params: { conversationId: "conv-1" },
          revision: 0,
          epoch: 0,
          value: {
            conversationId: "conv-1",
            departures: [{ itemId: "row-1", disposition: "dequeued" }],
          },
        },
      }),
    );

    expect(store.departureOf("row-1")).toBe("dequeued");
    expect(store.departureOf("row-9")).toBeNull();
  });

  it("forgets a departure reason when another conversation is followed", () => {
    const bridge = fakeBridge();
    const store = createQueueTurnsStore({ bridge, instanceId: "tab-1" });

    store.watch("conv-1");
    store.receive(
      JSON.stringify({
        t: "session.view",
        body: {
          selector: "view.queueDepartures",
          params: { conversationId: "conv-1" },
          revision: 0,
          epoch: 0,
          value: {
            conversationId: "conv-1",
            departures: [{ itemId: "row-1", disposition: "cancelled" }],
          },
        },
      }),
    );

    store.watch("conv-2");

    expect(store.departureOf("row-1")).toBeNull();
  });
});
