/**
 * The queue-removal channel's two readers.
 *
 * The request narrowing is what keeps a half-claim out of the main process; the
 * reply narrowing is what keeps an answer this renderer does not know from being
 * drawn as "already gone". Both are checked against the exact shapes the route
 * sends.
 */

import { describe, expect, it } from "vitest";

import {
  QUEUE_DEPARTURES_SELECTOR,
  QUEUE_REMOVE_CHANNEL,
  readQueueDeparturesPush,
  readQueueRemoveReply,
  readQueueRemoveRequest,
} from "../queue.js";

const REQUEST = {
  itemId: "row-1",
  token: "token-1",
  agentId: "agent-a",
  conversationId: "conv-1",
};

describe("readQueueRemoveRequest", () => {
  it("reads a complete request", () => {
    expect(readQueueRemoveRequest(REQUEST)).toEqual(REQUEST);
  });

  it("refuses a request missing any member of the claim", () => {
    expect(readQueueRemoveRequest({ ...REQUEST, token: "" })).toBeNull();
    expect(readQueueRemoveRequest({ ...REQUEST, agentId: undefined })).toBeNull();
    expect(readQueueRemoveRequest({ ...REQUEST, conversationId: 7 })).toBeNull();
    expect(readQueueRemoveRequest({ ...REQUEST, itemId: "" })).toBeNull();
  });

  it("refuses a body that is not a record", () => {
    expect(readQueueRemoveRequest(null)).toBeNull();
    expect(readQueueRemoveRequest([REQUEST])).toBeNull();
  });
});

describe("readQueueRemoveReply", () => {
  it("reads a confirmed removal", () => {
    expect(readQueueRemoveReply({ ok: true, removed: true, itemId: "row-1" })).toEqual({
      ok: true,
      removed: true,
      itemId: "row-1",
    });
  });

  it("reads the engine's no-receipt answer as already gone", () => {
    expect(readQueueRemoveReply({ ok: true, removed: false })).toEqual({
      ok: true,
      removed: false,
    });
  });

  it("refuses a success that names no id", () => {
    expect(readQueueRemoveReply({ ok: true, removed: true })).toBeNull();
  });

  it("keeps a classified failure with the engine's sentence", () => {
    expect(
      readQueueRemoveReply({
        ok: false,
        kind: "failure",
        failure: { code: "not-claimed", message: "no claim", engineText: "denied" },
      }),
    ).toEqual({
      ok: false,
      kind: "failure",
      failure: { code: "not-claimed", message: "no claim", engineText: "denied" },
    });
  });

  it("keeps the no-route arm", () => {
    expect(readQueueRemoveReply({ ok: false, kind: "no-route" })).toEqual({
      ok: false,
      kind: "no-route",
    });
  });

  it("refuses an answer in an unknown shape", () => {
    expect(readQueueRemoveReply("nope")).toBeNull();
    expect(readQueueRemoveReply({ ok: false, kind: "failure" })).toBeNull();
  });
});

describe("readQueueDeparturesPush", () => {
  it("reads the rows a departure push named", () => {
    expect(
      readQueueDeparturesPush({
        conversationId: "conv-1",
        departures: [
          { itemId: "row-1", disposition: "dequeued" },
          { itemId: "row-2", disposition: "cancelled" },
          { itemId: "row-3", disposition: "something-else" },
        ],
      }),
    ).toEqual({
      conversationId: "conv-1",
      departures: [
        { itemId: "row-1", disposition: "dequeued" },
        { itemId: "row-2", disposition: "cancelled" },
        { itemId: "row-3", disposition: null },
      ],
    });
  });

  it("refuses a push with no conversation or no rows", () => {
    expect(readQueueDeparturesPush({ departures: [] })).toBeNull();
    expect(readQueueDeparturesPush({ conversationId: "conv-1" })).toBeNull();
  });
});

describe("the shared channel names", () => {
  it("names one removal channel and one departure selector", () => {
    expect(QUEUE_REMOVE_CHANNEL).toBe("bridge:control.queue.remove");
    expect(QUEUE_DEPARTURES_SELECTOR).toBe("view.queueDepartures");
  });
});
