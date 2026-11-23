/**
 * The shared session wiring: the three jobs both shells hand it, and the two
 * answers it must never turn into a frame.
 *
 * The cases below were the desktop shell's own before the wiring moved here.
 * They are kept, not rewritten, because the move's whole claim is that no
 * behaviour changed: the same requests produce the same frames, the same change
 * produces the same store call, and the same oversized answer is still withheld
 * rather than truncated.
 *
 * The sink is a local function rather than a shell object on purpose. If any of
 * these cases needed the desktop's bridge or the panel's outlet, the port would
 * not be narrow enough and this file is where that would show.
 */

import type { ControlFrame, Frame, SessionViewBody } from "@haruyuki/protocol";
import { describe, expect, it, vi } from "vitest";

import type { MergerChange } from "../merge/types.js";
import { VIEW_FRAME_LIMIT_BYTES } from "../frame/limit.js";
import { createSessionStore } from "./store.js";
import { createSessionWiring } from "./wiring.js";

/** A recording sink; the shell's transport in production. */
function createSink(): { frames: Frame[]; send: (frame: Frame) => void } {
  const frames: Frame[] = [];

  return {
    frames,
    send: (frame) => {
      frames.push(frame);
    },
  };
}

/** The size the channel would actually carry for one frame, in UTF-8 bytes. */
function bytesOf(frame: Frame): number {
  return Buffer.byteLength(JSON.stringify(frame), "utf8");
}

/** Every `session.view` frame the sink received. */
function pushedViews(frames: readonly Frame[]): ControlFrame<"session.view", SessionViewBody>[] {
  return frames.filter(
    (frame): frame is ControlFrame<"session.view", SessionViewBody> => frame.t === "session.view",
  );
}

/** One subscribe request, serialized the way a renderer sends it. */
function subscribePayload(
  instanceId = "tab-1",
  selector = "entity.agents",
  reqId = "req-1",
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.subscribe",
    body: { instanceId, selector, params: {}, active: true },
    reqId,
  });
}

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

describe("createSessionWiring", () => {
  it("turns one session.subscribe into one session.view, and consumes the request", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    const consumed = wiring.onControlFrame(subscribePayload());

    expect(consumed).toBe(true);
    expect(sink.frames).toHaveLength(1);

    const frame = sink.frames[0] as ControlFrame<"session.view", SessionViewBody>;

    expect(frame.t).toBe("session.view");
    expect(frame.ch).toBe("control");
    expect(frame.body.instanceId).toBe("tab-1");
    expect(frame.body.selector).toBe("entity.agents");
    expect(frame.reqId).toBe("req-1");
  });

  it("hands an unrecognised frame back instead of consuming it", () => {
    const store = createSessionStore();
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
    expect(wiring.onControlFrame("not json")).toBe(false);
    expect(sink.frames).toHaveLength(0);
  });

  it("answers a session.select with a correlated session.result", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    const consumed = wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.select",
        body: { instanceId: "tab-1", selector: "entity.agents", params: {} },
        reqId: "req-9",
      }),
    );

    expect(consumed).toBe(true);

    const frame = sink.frames[0] as ControlFrame<"session.result", { ok: boolean }>;

    expect(frame.t).toBe("session.result");
    expect(frame.reqId).toBe("req-9");
    expect(frame.body.ok).toBe(true);
  });

  it("answers an unknown selector with the refusal arm rather than throwing", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.select",
        body: { instanceId: "tab-1", selector: "view.nothing", params: {} },
        reqId: "req-10",
      }),
    );

    const frame = sink.frames[0] as ControlFrame<"session.result", { ok: false; code: string }>;

    expect(frame.body.ok).toBe(false);
    expect(frame.body.code).toBe("SESSION_UNKNOWN_SELECTOR");
  });

  it("answers a session.select that names no instance, because a select is one-shot", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    const consumed = wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.select",
        body: { selector: "entity.agents", params: {} },
        reqId: "req-11",
      }),
    );

    expect(consumed).toBe(true);

    const frame = sink.frames[0] as ControlFrame<"session.result", { ok: boolean }>;

    expect(frame.t).toBe("session.result");
    expect(frame.body.ok).toBe(true);
  });

  it("refuses a session.select with no selector at all", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.select",
        body: { instanceId: "tab-1", params: {} },
        reqId: "req-12",
      }),
    );

    const frame = sink.frames[0] as ControlFrame<"session.result", { ok: false; code: string }>;

    expect(frame.body).toEqual({ ok: false, selector: "", code: "SESSION_BAD_PARAMS" });
  });

  it("stops pushing for an unsubscribed instance", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onControlFrame(subscribePayload());
    const afterSubscribe = sink.frames.length;

    wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.unsubscribe",
        body: { instanceId: "tab-1", selector: "entity.agents", params: {} },
        reqId: "req-2",
      }),
    );
    wiring.onMergerChange(change());

    expect(sink.frames.length).toBe(afterSubscribe);
  });

  it("feeds one merged change to the store's ingest", () => {
    const store = createSessionStore();
    const ingest = vi.spyOn(store, "ingest");
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onMergerChange(change());

    expect(ingest).toHaveBeenCalledWith(change());
    expect(store.stats().ingestCount).toBe(1);
  });

  it("pushes a fresh session.view when the subscribed value moves", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onControlFrame(subscribePayload());
    expect(sink.frames).toHaveLength(1);

    // A page of agents arrives the way the shell feeds it; the subscribed
    // selector reads that collection, so the push half has to answer it.
    store.ingestAgents([{ id: "a1", name: "Agent one" }]);

    expect(sink.frames.length).toBeGreaterThan(1);

    const pushed = sink.frames.at(-1) as ControlFrame<"session.view", SessionViewBody>;

    expect(pushed.t).toBe("session.view");
    expect(pushed.body.epoch).toBe(store.stats().epoch);
    expect(JSON.stringify(pushed.body.value)).toContain("a1");
  });

  it("releases every subscription on dispose and pushes nothing afterwards", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    wiring.onControlFrame(subscribePayload());
    const afterSubscribe = sink.frames.length;

    wiring.dispose();
    wiring.onMergerChange(change());

    expect(store.stats().subscriptions).toBe(0);
    expect(sink.frames.length).toBe(afterSubscribe);

    // A disposed wiring hands every later request back, so the shell's existing
    // path stays in charge once this object is gone.
    expect(wiring.onControlFrame(subscribePayload())).toBe(false);
  });

  it("keeps a content-sized selector off the push path and answers it in full on demand", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    // One turn, then the blocks of it: the shape that made the old advice
    // ("no view is large") wrong. 400 blocks of ordinary prose, which is what a
    // long tool-use turn actually holds.
    wiring.onMergerChange(
      change({
        kind: "message.delta",
        messageId: "m1",
        runId: "run-1",
        runSeq: 1,
        text: "opening the turn",
        parts: [],
        first: true,
      }),
    );
    store.ingestContent("c1", {
      messageId: "m1",
      upserts: Array.from({ length: 400 }, (_, index) => ({
        id: `b-${index}`,
        text: `block ${index} `.padEnd(112, "x"),
      })),
      removes: [],
    });

    const turnRef = [...store.getSnapshot().turns.keys()][0] as string;

    // A small subscription in the same sink, so "every pushed frame fits" is a
    // statement about frames that were actually sent rather than a rule that
    // held because nothing was sent at all.
    wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.subscribe",
        body: {
          instanceId: "tab-context",
          selector: "view.context",
          params: { conversationId: "c1" },
          active: true,
        },
        reqId: "req-context",
      }),
    );

    wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.subscribe",
        body: {
          instanceId: "tab-blocks",
          selector: "entity.blocks",
          params: { turnRef },
          active: true,
        },
        reqId: "req-1",
      }),
    );

    const views = pushedViews(sink.frames);
    const sizes = views.map(bytesOf);

    // The on-demand selector never became a push, even though its frame could
    // have been small enough on another day. The rule is the selector, not the
    // measurement: its size depends on the conversation, so it is never pushed.
    expect(views.some((view) => view.body.selector === "entity.blocks")).toBe(false);

    // The gate did not silence the subscription next to it.
    expect(views.length).toBeGreaterThan(0);
    expect(sizes.every((bytes) => bytes <= VIEW_FRAME_LIMIT_BYTES)).toBe(true);

    // Nothing was withheld from the reader: the one-shot answer is complete.
    const selected = store.select({
      instanceId: "",
      selector: "entity.blocks",
      params: { turnRef },
    });
    const blocks = selected.value as readonly unknown[];

    expect(blocks).toHaveLength(400);
  });

  it("withholds a push whose frame would be over the control channel limit", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    // A list selector with no shape-level ceiling: a page may legitimately
    // subscribe to it, and how much it returns depends on the session, not on the
    // page. This is the measurement doing the work, with nothing to fall back on.
    store.ingestAgents(
      Array.from({ length: 400 }, (_, index) => ({
        id: `a-${index}`,
        name: `Agent ${index}`,
        description: `agent ${index} `.padEnd(190, "y"),
      })),
    );

    wiring.onControlFrame(subscribePayload("tab-agents", "entity.agents", "req-1"));

    const views = pushedViews(sink.frames);
    const wouldBe = bytesOf({
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.view",
      body: {
        ...store.select({ instanceId: "", selector: "entity.agents", params: {} }),
        instanceId: "tab-agents",
      },
      reqId: "req-1",
    } as Frame);

    // The value is legitimate; only its size is not. Nothing was shortened.
    expect(wouldBe).toBeGreaterThan(VIEW_FRAME_LIMIT_BYTES);
    expect(views).toHaveLength(0);
    expect(
      store.select({ instanceId: "", selector: "entity.agents", params: {} }).value,
    ).toHaveLength(400);

    // A withheld push must not be silent. The value is still one select away, but
    // a page that only subscribed simply stops hearing about this selector, and
    // without a reading the stall is indistinguishable from "nothing changed".
    expect(wiring.withheldPushes()).toEqual([{ selector: "entity.agents", count: 1 }]);
  });

  it("counts every withholding, and only for the selectors that were withheld", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    store.ingestAgents(
      Array.from({ length: 400 }, (_, index) => ({
        id: `a-${index}`,
        name: `Agent ${index}`,
        description: `agent ${index} `.padEnd(190, "y"),
      })),
    );

    // Two refusals on the same selector and one on another accumulate by
    // selector; a single running total would say "something stalled" and stop.
    wiring.onControlFrame(subscribePayload("tab-a", "entity.agents", "req-1"));
    wiring.onControlFrame(subscribePayload("tab-b", "entity.agents", "req-2"));
    wiring.onControlFrame(subscribePayload("tab-c", "entity.agents", "req-3"));

    expect(wiring.withheldPushes()).toEqual([{ selector: "entity.agents", count: 3 }]);

    // The selector answered above is unaffected, so a clean one stays clean.
    expect(wiring.withheldPushes().some((entry) => entry.selector === "view.context")).toBe(false);
  });

  it("still pushes a small result, and keeps every pushed frame inside the limit", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    store.ingestAgents([{ id: "a1", name: "Agent one", description: "the only one" }]);

    wiring.onControlFrame(subscribePayload("tab-agent", "entity.agent", "req-agent"));
    wiring.onControlFrame(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "session.subscribe",
        body: {
          instanceId: "tab-context",
          selector: "view.context",
          params: { conversationId: "c1" },
          active: true,
        },
        reqId: "req-context",
      }),
    );

    const views = pushedViews(sink.frames);
    const sizes = views.map(bytesOf);

    expect(views).toHaveLength(2);
    expect(sizes.every((bytes) => bytes <= VIEW_FRAME_LIMIT_BYTES)).toBe(true);
    expect(views.map((view) => view.body.selector)).toEqual(["entity.agent", "view.context"]);
  });

  it.each([
    ["not an object at all", null],
    ["a bare string", "a string"],
    ["a number", 42],
    ["an array", [1, 2]],
  ])("answers a session.select whose body is %s instead of leaving it waiting", (_label, body) => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    const consumed = wiring.onControlFrame(
      JSON.stringify({ v: 1, ch: "control", seq: 0, t: "session.select", body, reqId: "req-bad" }),
    );

    // Consumed, so the request is not echoed back as a frame nobody decodes...
    expect(consumed).toBe(true);

    // ...and answered, because the caller is waiting on this correlation id.
    // Consuming without answering would leave that wait open for the page's
    // whole life, which is worse than a refusal.
    const frame = sink.frames[0] as ControlFrame<"session.result", { ok: boolean; code: string }>;

    expect(sink.frames).toHaveLength(1);
    expect(frame.reqId).toBe("req-bad");
    expect(frame.body.ok).toBe(false);
    expect(frame.body.code).toBe("SESSION_BAD_PARAMS");
  });

  it("answers nothing for a subscribe or an unsubscribe whose body is unusable", () => {
    const store = createSessionStore();
    const sink = createSink();
    const wiring = createSessionWiring({ store, send: sink.send });

    for (const t of ["session.subscribe", "session.unsubscribe"]) {
      expect(
        wiring.onControlFrame(
          JSON.stringify({ v: 1, ch: "control", seq: 0, t, body: null, reqId: "req-state" }),
        ),
      ).toBe(true);
    }

    // Neither is answered on the correlation id: both are state in the table,
    // and a request that could not be read asked for no state.
    expect(sink.frames).toHaveLength(0);
    expect(store.stats().subscriptions).toBe(0);
  });
});
