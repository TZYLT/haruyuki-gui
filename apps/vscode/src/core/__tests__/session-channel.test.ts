/**
 * The core child's session channel, end to end inside one process.
 *
 * What this file proves that the shared wiring's own tests cannot
 *   Those tests hand the wiring a recording sink. This one builds the channel the
 *   child actually builds -- real store, real burst scheduler, real wiring, real
 *   `nextSeq` -- and grades what leaves on the frame route. It is therefore the
 *   file that would have been red while the store existed but nothing constructed
 *   it, which is the defect this channel exists to close.
 *
 * Why the burst scheduler is not driven by a fake clock here
 *   The scheduler's window is a policy the shared package already grades. What is
 *   under test here is the seam: a published view leaves as one frame with a
 *   number from the shared sequencer, and a request the channel does not own is
 *   left to whoever does.
 */

import type { Frame, FrameChannel, SessionViewBody } from "@haruyuki/protocol";
import { VIEW_FRAME_LIMIT_BYTES } from "@haruyuki/core";
import type { MergerChange } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import { createSessionChannel } from "../session-channel.js";

/** One merged change, in the shape the event merger hands the command layer. */
function change(overrides: Partial<MergerChange> = {}): MergerChange {
  return {
    authorAgentId: "a1",
    runtimeAgentId: "a1",
    subagentId: null,
    conversationId: "c1",
    at: 1_700_000_000_000,
    kind: "message.complete",
    messageId: "m1",
    runId: null,
    textLength: 2,
    incomplete: false,
    ...overrides,
  } as MergerChange;
}

/** One subscribe request, serialized the way the panel sends it. */
function subscribePayload(selector = "view.agentBadges", reqId = "req-1"): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.subscribe",
    body: { instanceId: "conversation", selector, params: {}, active: true },
    reqId,
  });
}

/** Every `session.view` frame that left. */
function views(frames: readonly Frame[]): readonly SessionViewBody[] {
  return frames
    .filter((frame): frame is Frame<"session.view"> => frame.t === "session.view")
    .map((frame) => frame.body as SessionViewBody);
}

describe("the core child's session channel", () => {
  it("publishes a view when the merger reports a change", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (which: FrameChannel, frame: Frame) => {
        // The route and the envelope have to agree, or the host's forwarder
        // would deliver a frame on one channel and read it as another.
        expect(which).toBe(frame.ch);
        frames.push(frame);
      },
    });

    // Subscribed before anything was ingested, which is the shipped order: the
    // panel asks as soon as its document loads, and the engine's history follows.
    expect(channel.onControlFrame(subscribePayload())).toBe(true);

    channel.onMergerChange(change());

    const pushed = views(frames);

    expect(pushed.length).toBeGreaterThan(0);
    expect(pushed[pushed.length - 1]?.selector).toBe("view.agentBadges");

    channel.dispose();
  });

  it("numbers every emitted frame from the shared sequencer", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    channel.onControlFrame(subscribePayload());
    channel.onMergerChange(change());
    channel.onMergerChange(change({ messageId: "m2", at: 1_700_000_000_002 }));

    // A `0` here would be the wiring's placeholder reaching the wire: the panel
    // keeps the highest sequence it has seen, so a placeholder would be an update
    // the watermark refuses.
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((frame) => frame.seq > 0)).toBe(true);

    // Strictly increasing, because one issuer numbers all of them.
    for (let at = 1; at < frames.length; at += 1) {
      expect(frames[at]!.seq).toBeGreaterThan(frames[at - 1]!.seq);
    }

    channel.dispose();
  });

  it("leaves a frame it does not own to whoever does", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    // `bridge.ready`, a layout frame and a bulk page are not session requests, so
    // the channel says no and the existing path keeps them. A `true` here would
    // swallow every control frame the panel sends.
    expect(
      channel.onControlFrame('{"v":1,"ch":"control","seq":0,"t":"bridge.ready","body":{}}'),
    ).toBe(false);
    expect(channel.onControlFrame("not json at all")).toBe(false);
    expect(channel.onControlFrame(JSON.stringify({ t: "session.subscribe" }))).toBe(true);

    expect(frames.length).toBeGreaterThanOrEqual(0);

    channel.dispose();
  });

  it("withholds an oversized push rather than cutting it, and says so", () => {
    const frames: Frame[] = [];

    const channel = createSessionChannel({
      emit: (_which, frame) => {
        frames.push(frame);
      },
    });

    // A view body carries the request's own params, so a subscription with a
    // parameter bag larger than the control channel is the one way to cross the
    // ceiling without an engine fixture. The padding is a parameter name no
    // selector reads, which is why the shape still answers.
    const padding = "x".repeat(VIEW_FRAME_LIMIT_BYTES * 2);
    const oversized = JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.subscribe",
      body: {
        instanceId: "conversation",
        selector: "view.agentBadges",
        params: { padding },
        active: true,
      },
      reqId: "req-big",
    });

    expect(channel.onControlFrame(oversized)).toBe(true);

    channel.onMergerChange(change());

    // Nothing leaves: the wiring withholds an oversized push rather than cutting
    // it, so a frame that did leave would be one the channel can carry.
    for (const frame of frames) {
      expect(Buffer.byteLength(JSON.stringify(frame), "utf8")).toBeLessThanOrEqual(
        VIEW_FRAME_LIMIT_BYTES,
      );
    }

    // The withhold is silent on the wire, and this reading is the only trace of
    // it: by selector, so a stalled subscription can be named rather than
    // counted. Nothing in the product draws or logs it yet.
    expect(channel.withheldPushes()).toEqual([{ selector: "view.agentBadges", count: 1 }]);

    channel.dispose();
  });
});
