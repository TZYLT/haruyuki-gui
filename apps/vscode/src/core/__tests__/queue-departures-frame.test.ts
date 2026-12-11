/**
 * The frame a queue-departure reading leaves the core child on.
 *
 * The panel side reads this frame by its selector and by the conversation in its
 * params; nothing about the reading survives if either is spelled differently
 * here. These cases pin the three facts the receiving side depends on: the frame
 * is a `session.view` control frame, the selector is the shared one, and the
 * value is the reading the store reported -- with zeros for the revision and
 * epoch, because this frame is not a selector answer.
 */

import { describe, expect, it } from "vitest";

import { QUEUE_DEPARTURES_SELECTOR } from "../../shared/queue-departures.js";
import { queueDeparturesFrame } from "../queue-departures-frame.js";

describe("queueDeparturesFrame", () => {
  it("carries the shared selector on a control frame", () => {
    const frame = queueDeparturesFrame({
      conversationId: "default",
      departures: [{ itemId: "q-1", disposition: "dequeued" }],
    });

    expect(frame.v).toBe(1);
    expect(frame.ch).toBe("control");
    expect(frame.t).toBe("session.view");
    expect(frame.body.selector).toBe(QUEUE_DEPARTURES_SELECTOR);
    expect(frame.body.params).toEqual({ conversationId: "default" });
  });

  it("carries the reading as the store stated it, with no invented position", () => {
    const frame = queueDeparturesFrame({
      conversationId: "default",
      departures: [
        { itemId: "q-1", disposition: "dequeued" },
        { itemId: "q-2", disposition: null },
      ],
    });

    expect(frame.body.value).toEqual({
      conversationId: "default",
      departures: [
        { itemId: "q-1", disposition: "dequeued" },
        { itemId: "q-2", disposition: null },
      ],
    });
    // The frame is not an answer to a subscription: a receiver that compared it
    // with a subscription's revision would either drop it or let it look newer
    // than the queue it belongs to.
    expect(frame.body.revision).toBe(0);
    expect(frame.body.epoch).toBe(0);
  });
});
