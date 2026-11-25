import { describe, expect, it, vi } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { createRendererBridge, type RendererBridgeSurface } from "../bridge.js";
import type { ContentUpdateBody } from "@haruyuki/protocol";
import type { TerminalRouter } from "@haruyuki/ui";

/** A bridge surface whose subscriptions can be driven by the test. */
function fakeBridge(): {
  surface: RendererBridgeSurface;
  handlers: Map<string, Array<(payload: unknown) => void>>;
  invoke: ReturnType<typeof vi.fn>;
} {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();

  const invoke = vi.fn(() => Promise.resolve({ ok: true }));

  const surface: RendererBridgeSurface = {
    invoke,
    on(channel, listener) {
      handlers.set(channel, [...(handlers.get(channel) ?? []), listener]);

      return () => {
        handlers.set(
          channel,
          (handlers.get(channel) ?? []).filter((candidate) => candidate !== listener),
        );
      };
    },
  };

  return { surface, handlers, invoke };
}

/** A terminal router that records deliveries instead of writing to xterm. */
function fakeTerminal(): { terminal: TerminalRouter; delivered: string[] } {
  const delivered: string[] = [];

  return {
    delivered,
    terminal: {
      register: () => () => {},
      deliver: (body) => delivered.push(body.text),
      notice: () => {},
      dispose: () => {},
      stats: { delivered: 0, noSink: 0, ackedBytes: 0, notices: 0 },
    },
  };
}

const BOOT = { appVersion: "0.1.0", bridgeVersion: "1", frameProtocolVersion: 1 };

function termFrame(text: string): string {
  return JSON.stringify({
    v: 1,
    ch: "stream",
    seq: 1,
    t: "term.output",
    body: {
      terminal_id: "t1",
      slice: 0,
      slices: 1,
      offset: 0,
      bytes: text.length,
      final: true,
      text,
    },
  });
}

function controlFrame(t: string): string {
  return JSON.stringify({ v: 1, ch: "control", seq: 1, t, body: {} });
}

describe("createRendererBridge", () => {
  it("sends bridge.ready as the first invoke", async () => {
    const { surface, invoke } = fakeBridge();
    const { terminal } = fakeTerminal();

    createRendererBridge({ bridge: surface, boot: BOOT, terminal, onNotice: () => {} });
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[0]).toBe(BRIDGE_CHANNEL_NAMES.frameSubmit);
    expect(String(invoke.mock.calls[0]?.[1])).toContain('"bridge.ready"');
  });

  it("routes a term.output frame to the terminal router", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal, delivered } = fakeTerminal();

    createRendererBridge({ bridge: surface, boot: BOOT, terminal, onNotice: () => {} });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];
    listener?.(termFrame("hello"));

    expect(delivered).toEqual(["hello"]);
  });

  it("does not route a non-terminal stream frame", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal, delivered } = fakeTerminal();

    createRendererBridge({ bridge: surface, boot: BOOT, terminal, onNotice: () => {} });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];
    listener?.(
      JSON.stringify({ v: 1, ch: "stream", seq: 1, t: "something.else", body: { text: "x" } }),
    );

    expect(delivered).toEqual([]);
  });

  it("passes a terminal notice to onNotice", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const onNotice = vi.fn();

    createRendererBridge({ bridge: surface, boot: BOOT, terminal, onNotice });

    handlers.get(BRIDGE_CHANNEL_NAMES.terminalNotice)?.[0]?.({
      terminal_id: "t1",
      droppedBytes: 4096,
    });

    expect(onNotice).toHaveBeenCalledWith({ terminal_id: "t1", droppedBytes: 4096 });
  });

  it("reports bridge.accept once, even when the frame is repeated", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const onAccepted = vi.fn();

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onAccepted,
    });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.control)?.[0];

    // `bridge.ready` is c2s; `bridge.accept` is the s2c fact that the current
    // generation's handshake succeeded. A duplicate must not restart whatever
    // the caller starts on acceptance.
    listener?.(controlFrame("bridge.accept"));
    listener?.(controlFrame("bridge.accept"));

    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it("does not report acceptance on a reject or an unrelated frame", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const onAccepted = vi.fn();

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onAccepted,
    });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.control)?.[0];

    listener?.(controlFrame("bridge.reject"));
    listener?.(controlFrame("app.ping"));

    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("hands every control frame to the session sink, unread", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const seen: string[] = [];

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onSessionView: (payload) => seen.push(payload),
    });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.control)?.[0];

    // A handshake frame counts too: this sink is not a frame-type branch, it is
    // the whole channel. The store that reads it tells one selector's answers
    // from another's, so narrowing here would put a second reader in the path.
    listener?.(controlFrame("bridge.accept"));
    listener?.(controlFrame("session.view"));

    expect(seen).toHaveLength(2);
    expect(JSON.parse(seen[1] ?? "{}")).toMatchObject({ t: "session.view" });
  });

  it("keeps the stream channel's frames apart from the control sink", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const seen: string[] = [];
    const updates: unknown[] = [];

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onSessionView: (payload) => seen.push(payload),
      onContentUpdate: (body) => updates.push(body),
    });

    const stream = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];

    stream?.(
      JSON.stringify({
        v: 1,
        ch: "stream",
        seq: 1,
        t: "content.update",
        body: {
          conversationId: "conv-1",
          messageId: "m-1",
          upserts: [{ id: "b-1", text: "hi" }],
          removes: [],
          complete: false,
        },
      }),
    );

    // A live update is not a session answer: a sink fed by both channels would
    // read every content frame as an unreadable view.
    expect(seen).toHaveLength(0);
    expect(updates).toHaveLength(1);
  });

  it("does not report acceptance after dispose", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const onAccepted = vi.fn();

    const bridge = createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onAccepted,
    });
    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.control)?.[0];

    bridge.dispose();
    listener?.(controlFrame("bridge.accept"));

    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("ignores deliveries after dispose", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal, delivered } = fakeTerminal();

    const bridge = createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
    });
    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];

    bridge.dispose();
    listener?.(termFrame("late"));

    expect(delivered).toEqual([]);
    expect(handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)).toHaveLength(0);
  });

  it("refuses a garbled boot instead of starting a dead bridge", () => {
    const { surface } = fakeBridge();
    const { terminal } = fakeTerminal();

    expect(() =>
      createRendererBridge({
        bridge: surface,
        boot: { ...BOOT, frameProtocolVersion: Number.NaN },
        terminal,
        onNotice: () => {},
      }),
    ).toThrow(RangeError);
  });

  it("routes a live content update to its own sink, not to the terminal", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal, delivered } = fakeTerminal();
    const updates: unknown[] = [];

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onContentUpdate: (body) => updates.push(body),
    });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];

    listener?.(
      JSON.stringify({
        v: 1,
        ch: "stream",
        seq: 7,
        t: "content.update",
        body: {
          conversationId: "conv-1",
          messageId: "m-1",
          upserts: [{ id: "b-1", text: "hi" }],
          removes: [],
          complete: false,
        },
      }),
    );

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ conversationId: "conv-1", messageId: "m-1" });
    // The terminal router must not see another type's frame: a page's text
    // reaching xterm would print the conversation into the shell.
    expect(delivered).toEqual([]);
  });

  it("carries the correction mark through the boundary", () => {
    // This parser rebuilds the body from named parts, so a field the protocol has
    // and this literal does not is dropped without a word. `correction` was exactly
    // that field: the main process emitted a real correction, the renderer received
    // a copy without the mark, and the live feed discarded it as a late frame for a
    // message that had already closed. The card then said "waiting for approval"
    // forever. Asserting the mark arrives is the only thing that catches it.
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const updates: ContentUpdateBody[] = [];

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onContentUpdate: (body) => updates.push(body),
    });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];

    listener?.(
      JSON.stringify({
        v: 1,
        ch: "stream",
        seq: 9,
        t: "content.update",
        body: {
          conversationId: "conv-1",
          messageId: "m-1",
          upserts: [],
          removes: [],
          complete: false,
          correction: true,
        },
      }),
    );

    expect(updates).toHaveLength(1);
    expect(updates[0]?.correction).toBe(true);
  });

  it("does not invent a correction on an ordinary update", () => {
    // The mark is what grants permission to draw into a closed message, so adding
    // it where the frame did not state it would disable the guard for every update.
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const updates: ContentUpdateBody[] = [];

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onContentUpdate: (body) => updates.push(body),
    });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];

    listener?.(
      JSON.stringify({
        v: 1,
        ch: "stream",
        seq: 10,
        t: "content.update",
        body: {
          conversationId: "conv-1",
          messageId: "m-1",
          upserts: [],
          removes: [],
          complete: false,
        },
      }),
    );

    expect(updates).toHaveLength(1);
    expect(updates[0] && "correction" in updates[0]).toBe(false);
  });

  it("drops a content update whose body is not one", () => {
    const { surface, handlers } = fakeBridge();
    const { terminal } = fakeTerminal();
    const updates: unknown[] = [];

    createRendererBridge({
      bridge: surface,
      boot: BOOT,
      terminal,
      onNotice: () => {},
      onContentUpdate: (body) => updates.push(body),
    });

    const listener = handlers.get(BRIDGE_CHANNEL_NAMES.frameDeliver.stream)?.[0];

    listener?.(JSON.stringify({ v: 1, ch: "stream", seq: 8, t: "content.update", body: {} }));
    listener?.(
      JSON.stringify({
        v: 1,
        ch: "stream",
        seq: 9,
        t: "content.update",
        body: { conversationId: "", messageId: "m", upserts: [], removes: [], complete: false },
      }),
    );

    expect(updates).toEqual([]);
  });
});
