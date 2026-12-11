/**
 * The frame one queue-departure reading leaves the core child on.
 *
 * ## Why this rides on an existing frame type
 *
 * A departure is a transition, not a state: the engine says a queued row was
 * dequeued or cancelled, and the session snapshot's queue entity only ever holds
 * what is still waiting. The protocol has no snapshot slot for it, so the store
 * reports the reading through a sink and this module projects it onto the
 * `session.view` control frame the panel already receives every other reading on.
 * A new frame type for one transient reading would be a new envelope, a new
 * reader and a second place a page learns what the engine said.
 *
 * ## Why the revision and epoch are zero
 *
 * This frame is not a selector answer: no subscription asked for it, so a
 * receiver that compared it with a subscription's revision would either drop it
 * or let it look newer than the queue it belongs to. The receiving rule is
 * "record the reading", and the zeros say so instead of inventing a position in
 * a sequence that does not exist.
 *
 * ## Why the selector name is not spelled here
 *
 * The name is the agreement between this process and the panel: it lives in the
 * shared layer both bundles import, so a rename is one edit rather than a frame
 * that silently stops being read.
 */

import type { QueueDeparturesReading } from "@haruyuki/core";
import type { ControlFrame, SessionViewBody } from "@haruyuki/protocol";

import { QUEUE_DEPARTURES_SELECTOR } from "../shared/queue-departures.js";

/** The instance id a departure reading is filed under; nothing subscribes to it. */
const DEPARTURES_INSTANCE_ID = "queue-departures";

/**
 * Build the frame one departure reading is delivered as.
 *
 * @param reading the store's reading
 * @returns the control frame to deliver
 */
export function queueDeparturesFrame(
  reading: QueueDeparturesReading,
): ControlFrame<"session.view", SessionViewBody> {
  return {
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    reqId: DEPARTURES_INSTANCE_ID,
    body: {
      instanceId: DEPARTURES_INSTANCE_ID,
      selector: QUEUE_DEPARTURES_SELECTOR,
      params: { conversationId: reading.conversationId },
      revision: 0,
      epoch: 0,
      value: { conversationId: reading.conversationId, departures: reading.departures },
    },
  };
}
