/**
 * The queue-departure push: the reason a row left, forwarded to the renderer.
 *
 * ## Why this rides on an existing frame
 *
 * A departure is a transition, not a state: the engine says a row was dequeued or
 * cancelled, and the session snapshot's queue entity only ever holds what is still
 * waiting. The protocol has no snapshot slot for it, so the core store reports the
 * reading through a sink and the shell forwards it. The forwarding reuses the
 * existing `session.view` delivery path -- one serialized string on the control
 * channel the renderer already subscribes to -- rather than opening a new IPC
 * channel for one transient reading.
 *
 * ## Why the selector name is stated once, in the shared layer
 *
 * The renderer's queue store recognises this selector exactly as it recognises the
 * queue entity's, so the name lives beside that channel's declaration and both
 * processes import it from there. Nothing on the engine wire carries it.
 */

import type { QueueDeparturesReading } from "@haruyuki/core";
import type { ControlFrame, SessionViewBody } from "@haruyuki/protocol";

import { QUEUE_DEPARTURES_SELECTOR } from "../../shared/channels/queue.js";

/**
 * Build the frame one departure reading is delivered as.
 *
 * The revision and epoch are zero because this frame is not a selector answer: a
 * renderer that compared it with a subscription's revision would either drop it or
 * let it look newer than the queue it belongs to. The receiver's rule is "record
 * it": the reading is the engine's own list for one conversation.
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
    reqId: "queue-departures",
    body: {
      instanceId: "queue-departures",
      selector: QUEUE_DEPARTURES_SELECTOR,
      params: { conversationId: reading.conversationId },
      revision: 0,
      epoch: 0,
      value: { conversationId: reading.conversationId, departures: reading.departures },
    },
  };
}
