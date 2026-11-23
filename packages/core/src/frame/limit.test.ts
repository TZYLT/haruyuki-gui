/**
 * The control channel's ceiling: one number, measured on the wire, inclusive.
 *
 * Two things are pinned here that a reader cannot get from the constant alone.
 *
 * 1. **Which side of the boundary is refused.** The desktop shell shipped
 *    `bytes > LIMIT` as the drop test, so a frame of exactly
 *    {@link VIEW_FRAME_LIMIT_BYTES} bytes still travels and one byte more does
 *    not. That sense is preserved here rather than re-decided: shifting it by
 *    one byte while "moving the constant" is the kind of silent change this
 *    module exists to prevent.
 * 2. **What is measured.** The whole serialized frame, envelope included, is
 *    what the channel carries. A body sized to exactly the ceiling therefore
 *    does not fit, because `t`, `reqId` and `instanceId` sit around it. The test
 *    below constructs that case on purpose, so an implementation that measured
 *    only `body` fails here instead of dropping a frame in production.
 */

import type { ControlFrame, SessionViewBody } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { VIEW_FRAME_LIMIT_BYTES, fitsControlChannel, frameByteLength } from "./limit.js";

/** A body with a filler of exactly `bytes` UTF-8 bytes inside its value. */
function viewBody(bytes: number): SessionViewBody {
  return {
    instanceId: "tab-1",
    selector: "entity.agents",
    params: {},
    revision: 1,
    epoch: 1,
    value: "x".repeat(bytes),
  };
}

/** A complete `session.view` frame around one body. */
function viewFrame(body: SessionViewBody): ControlFrame<"session.view", SessionViewBody> {
  return { v: 1, ch: "control", seq: 0, t: "session.view", body, reqId: "req-1" };
}

/**
 * The filler length that makes one frame of `target` bytes.
 *
 * Each `x` is one byte of UTF-8 and needs no JSON escape, so the length grows
 * one byte at a time and the target is exact rather than approximate.
 */
function bodyForFrameSize(target: number): SessionViewBody {
  const overhead = frameByteLength(viewFrame(viewBody(0))) ?? 0;

  return viewBody(target - overhead);
}

describe("VIEW_FRAME_LIMIT_BYTES", () => {
  it("is the 16 KiB control-channel ceiling both shells had", () => {
    // Pinned by value: a change to the ceiling has to be a deliberate act with a
    // red test, not an edit that slides through because nothing asserted it.
    expect(VIEW_FRAME_LIMIT_BYTES).toBe(16384);
  });
});

describe("frameByteLength", () => {
  it("counts UTF-8 bytes, not string length", () => {
    const ascii = viewFrame(viewBody(3));
    const wide = viewFrame({ ...viewBody(0), value: "语".repeat(3) });

    // Three characters, three bytes each: nine bytes and a length-based measure
    // would read three. Both frames are otherwise identical, so the whole
    // difference is the encoding of the value.
    const asciiBytes = frameByteLength(ascii);
    const wideBytes = frameByteLength(wide);

    expect(asciiBytes).not.toBeNull();
    expect(wideBytes).not.toBeNull();
    expect((wideBytes as number) - (asciiBytes as number)).toBe(6);
  });

  it("answers null for a frame no channel could carry, rather than throwing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;

    const frame = { v: 1, ch: "control", seq: 0, t: "session.view", body: cyclic, reqId: "r" };

    expect(frameByteLength(frame as never)).toBeNull();
  });
});

describe("fitsControlChannel", () => {
  it("accepts a frame of exactly the ceiling", () => {
    const frame = viewFrame(bodyForFrameSize(VIEW_FRAME_LIMIT_BYTES));

    // The construction is exact, not approximate: if this is off by one byte the
    // boundary assertion below would be testing the wrong side.
    expect(frameByteLength(frame)).toBe(VIEW_FRAME_LIMIT_BYTES);
    expect(fitsControlChannel(frame)).toBe(true);
  });

  it("refuses a frame one byte over the ceiling", () => {
    const frame = viewFrame(bodyForFrameSize(VIEW_FRAME_LIMIT_BYTES + 1));

    expect(frameByteLength(frame)).toBe(VIEW_FRAME_LIMIT_BYTES + 1);
    expect(fitsControlChannel(frame)).toBe(false);
  });

  it("measures the envelope too, so a body of exactly the ceiling does not fit", () => {
    // The body alone is exactly the ceiling; the envelope around it is what
    // pushes the frame over. An implementation that measured `body` would send
    // this and the consumer would drop it, which is the failure this prevents.
    const frame = viewFrame(viewBody(VIEW_FRAME_LIMIT_BYTES));
    const bytes = frameByteLength(frame);

    expect(bytes as number).toBeGreaterThan(VIEW_FRAME_LIMIT_BYTES);
    expect(fitsControlChannel(frame)).toBe(false);
  });

  it("refuses a frame that cannot be serialized at all", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;

    const frame = { v: 1, ch: "control", seq: 0, t: "session.view", body: cyclic, reqId: "r" };

    expect(fitsControlChannel(frame as never)).toBe(false);
  });

  it("keeps a small frame well inside the ceiling", () => {
    expect(fitsControlChannel(viewFrame(viewBody(0)))).toBe(true);
  });
});
