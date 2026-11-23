/**
 * The panel's session requests, and the views it reads back.
 *
 * Why these two cases live together
 *   They are the two halves of one conversation: a request leaves as control-frame
 *   JSON, and an answer arrives as a `session.view` payload. A request whose body
 *   the core cannot read, or a view the page cannot decode, fails the same way --
 *   a panel that asks and is never told anything -- so both are graded here.
 *
 * The page handle is injected through the host global, exactly as the panel's
 * bridge resolves it. Nothing here posts to a real editor.
 */

/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from "vitest";

import { resetWebviewApi } from "../bridge.js";
import { postSessionRequest, sessionRequestFrame } from "../session-requests.js";
import { createSessionViews } from "../session-views.js";

/** A page handle that records what it was handed. */
function installApi(): unknown[] {
  const posted: unknown[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message);
    },
  }));

  resetWebviewApi();

  return posted;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

/** One `session.view` frame, as the core sends it. */
function viewFrame(body: unknown, seq = 1): string {
  return JSON.stringify({ v: 1, ch: "control", seq, t: "session.view", body });
}

describe("session requests leaving the panel", () => {
  it("builds a control frame the core's reader can consume", () => {
    const frame = JSON.parse(
      sessionRequestFrame("session.subscribe", {
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: { instanceId: "conversation", conversationId: "c1" },
        active: true,
        reqId: "panel-1",
      }),
    ) as Record<string, unknown>;

    expect(frame["v"]).toBe(1);
    expect(frame["ch"]).toBe("control");
    expect(frame["t"]).toBe("session.subscribe");
    expect(frame["reqId"]).toBe("panel-1");

    // A request takes no number from the sequencer: the one issuer numbers what
    // the core emits, and a renderer inventing one would move the panel's
    // watermark past frames it has not seen.
    expect(frame["seq"]).toBe(0);

    expect(frame["body"]).toEqual({
      instanceId: "conversation",
      selector: "view.tabActivity",
      params: { instanceId: "conversation", conversationId: "c1" },
      active: true,
    });
  });

  it("posts the request under the panel's own kind", () => {
    const posted = installApi();

    expect(
      postSessionRequest("session.subscribe", {
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: { instanceId: "conversation", conversationId: "c1" },
        active: true,
        reqId: "panel-1",
      }),
    ).toBe(true);

    expect(posted).toHaveLength(1);

    const message = posted[0] as { kind: string; payload: string };

    // The kind is not `frame`: that one runs the other way, and using it here
    // would make one kind mean two things.
    expect(message.kind).toBe("session.request");
    expect(JSON.parse(message.payload)).toMatchObject({ t: "session.subscribe" });
  });

  it("stays silent when the page has no host", () => {
    Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
    resetWebviewApi();

    // No host means no core to answer: a queued request would be one the page
    // believes is in flight.
    expect(
      postSessionRequest("session.subscribe", {
        instanceId: "conversation",
        selector: "view.tabActivity",
        reqId: "panel-1",
      }),
    ).toBe(false);
  });
});

describe("session views arriving at the panel", () => {
  it("applies the tab activity a view carries", () => {
    const views = createSessionViews(() => "req-1");

    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: {},
        revision: 4,
        epoch: 1,
        value: { streaming: true, approvals: 2, unread: 3 },
      }),
    );

    expect(views.getSnapshot().tabActivity).toEqual({
      streaming: true,
      approvals: 2,
      unread: 3,
    });
  });

  it("ignores a stale view and a view of another selector", () => {
    const views = createSessionViews(() => "req-1");

    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: {},
        revision: 9,
        epoch: 1,
        value: { streaming: false, approvals: 0, unread: 0 },
      }),
    );

    // An older revision is a reordering, not news: applying it would show a badge
    // that has already moved on.
    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: {},
        revision: 8,
        epoch: 1,
        value: { streaming: true, approvals: 5, unread: 5 },
      }),
    );

    expect(views.getSnapshot().tabActivity).toEqual({
      streaming: false,
      approvals: 0,
      unread: 0,
    });

    views.receive(
      viewFrame({
        instanceId: "conversation",
        selector: "view.agentBadges",
        params: {},
        revision: 10,
        epoch: 1,
        value: { unread: 9 },
      }),
    );

    // A selector this store does not read leaves the snapshot alone rather than
    // half-writing it.
    expect(views.getSnapshot().tabActivity).toEqual({
      streaming: false,
      approvals: 0,
      unread: 0,
    });
  });

  it("survives a payload that is not a frame", () => {
    const views = createSessionViews(() => "req-1");

    for (const payload of [
      "not json",
      JSON.stringify({ t: "content.update", body: {} }),
      JSON.stringify({ t: "session.view" }),
      viewFrame({ selector: "view.tabActivity", revision: 1, value: { streaming: "yes" } }),
    ]) {
      expect(() => {
        views.receive(payload);
      }, payload).not.toThrow();
    }

    expect(views.getSnapshot().tabActivity).toBeNull();
  });

  it("subscribes and releases one instance over the panel channel", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    views.watch("conversation", "c1", true);
    views.unwatch("conversation");

    const sent = posted.map(
      (message) => JSON.parse((message as { payload: string }).payload) as { t: string },
    );

    expect(sent.map((frame) => frame.t)).toEqual(["session.subscribe", "session.unsubscribe"]);
  });
});
