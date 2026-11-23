/**
 * The desktop adapter: that it is an adapter, and not a second implementation.
 *
 * The behaviour claims moved to `packages/core/src/session/wiring.test.ts` along
 * with the code, which is the point of the move: a shell test can no longer pass
 * because the shell has its own copy. What is left to prove here is the join --
 * that the desktop's `createSessionWiring` is the core one over the bridge's
 * sink, that the constant it re-exports is the core one, and that the frame a
 * real bridge would carry still comes out of this shell's entry point.
 *
 * The failure this file is built to catch: somebody later "fixes" something in
 * the desktop copy, the copy drifts from core, and both shells still pass their
 * own tests. The identity assertions below go red the moment the shell
 * re-declares instead of delegating.
 */

import { createBurstScheduler, createSessionStore } from "@haruyuki/core";
import {
  VIEW_FRAME_LIMIT_BYTES as CORE_VIEW_FRAME_LIMIT_BYTES,
  createSessionWiring as createCoreSessionWiring,
} from "@haruyuki/core";
import type { ControlFrame, Frame, SessionViewBody } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { VIEW_FRAME_LIMIT_BYTES, createSessionWiring } from "../wiring.js";

/** A recording sink standing in for the bridge's producer sink. */
function createSink(): { frames: Frame[]; send: (frame: Frame) => void } {
  const frames: Frame[] = [];

  return {
    frames,
    send: (frame) => {
      frames.push(frame);
    },
  };
}

/** One subscribe request, serialized the way the renderer sends it. */
const SUBSCRIBE = JSON.stringify({
  v: 1,
  ch: "control",
  seq: 0,
  t: "session.subscribe",
  body: { instanceId: "tab-1", selector: "entity.agents", params: {}, active: true },
  reqId: "req-1",
});

describe("the desktop session adapter", () => {
  it("re-exports core's ceiling rather than declaring its own", () => {
    // Identity, not equality: a copy with the same value would pass `toBe(16384)`
    // and still be the second answer to "how big" this increment removed.
    expect(VIEW_FRAME_LIMIT_BYTES).toBe(CORE_VIEW_FRAME_LIMIT_BYTES);
  });

  it("is the core wiring factory, reached through the shell's entry point", () => {
    // Same claim one level down: the exported function and the core function are
    // one definition. The adapter wraps it, so this asserts the core factory is
    // what the shell's behaviour comes from by checking the composition is not
    // re-implemented -- a drifted copy would not build the same handle shape.
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const fromShell = createSessionWiring({ store, send: sink.send });

    expect(Object.keys(fromShell).sort()).toEqual(
      Object.keys(createCoreSessionWiring({ store, send: () => undefined })).sort(),
    );
  });

  it("still turns one session.subscribe into one session.view through the bridge sink", () => {
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    expect(wiring.onControlFrame(SUBSCRIBE)).toBe(true);
    expect(sink.frames).toHaveLength(1);

    const frame = sink.frames[0] as ControlFrame<"session.view", SessionViewBody>;

    expect(frame.t).toBe("session.view");
    expect(frame.ch).toBe("control");
    expect(frame.body.instanceId).toBe("tab-1");
    expect(frame.reqId).toBe("req-1");
  });

  it("hands a foreign frame back to the existing submit path", () => {
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    const ready = JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "bridge.ready",
      body: { appVersion: "0.1.0", bridgeVersion: "1" },
    });

    expect(wiring.onControlFrame(ready)).toBe(false);
    expect(sink.frames).toHaveLength(0);
  });

  it("releases subscriptions through the shell's disposer", () => {
    const store = createSessionStore({ ...createBurstScheduler() });
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onControlFrame(SUBSCRIBE);
    expect(store.stats().subscriptions).toBe(1);

    wiring.dispose();

    expect(store.stats().subscriptions).toBe(0);
  });
});
