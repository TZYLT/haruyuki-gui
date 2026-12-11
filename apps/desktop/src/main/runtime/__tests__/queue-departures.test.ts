/**
 * The queue-departure frame.
 *
 * The frame rides the renderer's existing `session.view` path, so the cases pin
 * what a receiver relies on: the selector the queue store matches, and a value that
 * names the conversation and the rows that left it.
 */

import { describe, expect, it } from "vitest";

import { queueDeparturesFrame } from "../queue-departures.js";

describe("queueDeparturesFrame", () => {
  it("builds one session.view frame carrying the conversation and its departures", () => {
    const frame = queueDeparturesFrame({
      conversationId: "conv-1",
      departures: [
        { itemId: "row-1", disposition: "dequeued" },
        { itemId: "row-2", disposition: null },
      ],
    });

    expect(frame).toMatchObject({
      v: 1,
      ch: "control",
      t: "session.view",
      body: {
        selector: "view.queueDepartures",
        params: { conversationId: "conv-1" },
        value: {
          conversationId: "conv-1",
          departures: [
            { itemId: "row-1", disposition: "dequeued" },
            { itemId: "row-2", disposition: null },
          ],
        },
      },
    });
  });
});
