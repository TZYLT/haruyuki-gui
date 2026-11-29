/** @vitest-environment jsdom */
/**
 * The webview bridge: the handshake, the routing, and the terminal exception.
 *
 * The bridge is tested without a DOM on purpose -- it talks to a page handle and
 * to `window` messages, and neither is what these tests are about. `jsdom` is
 * the environment because the transport under test is loaded through the same
 * module graph the panel uses, and that graph imports React.
 *
 * Every case injects its own page handle. Nothing here reaches for the host
 * global except the one case whose subject is the acquisition rule.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BRIDGE_VERSION_MISMATCH,
  WEBVIEW_BRIDGE_VERSION,
  createWebviewBridge,
  resetWebviewApi,
  webviewApi,
  type VsCodeApi,
} from "../bridge.js";

/** The boot message a host posts before anything else. */
const BOOT = {
  kind: "boot",
  appVersion: "1.0.0",
  bridgeVersion: WEBVIEW_BRIDGE_VERSION,
  frameProtocolVersion: 1,
} as const;

/** One frame envelope, as the core serializes it. */
function frame(channel: string, type: string, body: unknown, seq = 1): string {
  return JSON.stringify({ v: 1, ch: channel, seq, t: type, body });
}

/** A page handle that records what it was handed. */
function createApi(): { api: VsCodeApi; posted: unknown[] } {
  const posted: unknown[] = [];

  return {
    posted,
    api: {
      postMessage(message: unknown): void {
        posted.push(message);
      },
    },
  };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

describe("webview bridge", () => {
  it("acquires the page handle once and reuses it for the session", () => {
    const handle = { postMessage: vi.fn() };
    const acquire = vi.fn(() => handle);

    Reflect.set(globalThis, "acquireVsCodeApi", acquire);
    resetWebviewApi();

    // Two bridges are two mounts of the same page, not two pages: the host
    // allows one acquisition per session, so both must post through one handle.
    const first = createWebviewBridge();
    const second = createWebviewBridge();

    expect(webviewApi()).toBe(handle);
    expect(webviewApi()).toBe(handle);
    expect(acquire).toHaveBeenCalledTimes(1);

    first.receive(BOOT);
    second.receive(BOOT);

    expect(handle.postMessage).toHaveBeenCalledTimes(2);
    expect(acquire).toHaveBeenCalledTimes(1);
  });

  it("stops at the first frame when the host announces another version", () => {
    const { api, posted } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive({ ...BOOT, bridgeVersion: "2" });

    const snapshot = bridge.snapshot();

    // The assertion that proves the stop: a terminal verdict carrying the code
    // and the two versions, so a notice can say which side is ahead.
    expect(snapshot).toMatchObject({
      state: "rejected",
      code: BRIDGE_VERSION_MISMATCH,
      versions: { expected: WEBVIEW_BRIDGE_VERSION, actual: "2" },
    });

    // Nothing was announced, and nothing can be: a `ready` would claim this
    // panel can read a protocol it cannot.
    expect(posted).toEqual([]);

    bridge.sendAction("openSettings");
    bridge.ackTerminal({ terminal_id: "t1", bytes: 8 });

    expect(posted).toEqual([]);
    expect(bridge.stats().refused).toBe(2);

    // A later boot cannot revive the verdict: the recovery is a reload.
    bridge.receive(BOOT);
    expect(bridge.snapshot().state).toBe("rejected");
  });

  it("announces itself once per boot and routes frames by channel", () => {
    const { api, posted } = createApi();
    const routed: string[] = [];
    const bridge = createWebviewBridge({ api, onFrame: (frame) => routed.push(frame.type) });

    bridge.receive(BOOT);

    expect(posted).toEqual([
      { kind: "ready", appVersion: "1.0.0", bridgeVersion: WEBVIEW_BRIDGE_VERSION },
    ]);

    bridge.receive({
      kind: "frame",
      channel: "control",
      payload: frame("control", "bridge.accept", {}),
    });
    bridge.receive({
      kind: "frame",
      channel: "bulk",
      payload: frame("bulk", "layout.snapshot", {}, 2),
    });
    bridge.receive({
      kind: "frame",
      channel: "stream",
      payload: frame("stream", "delta.message", {}, 3),
    });

    expect(bridge.snapshot().state).toBe("accepted");
    expect(bridge.stats().routed).toEqual({ control: 0, stream: 1, bulk: 1 });
    expect(routed).toEqual(["layout.snapshot", "delta.message"]);

    // The entry keeps counting every frame it admitted, terminal output included.
    expect(bridge.stats().admitted.perChannel).toEqual({ control: 1, stream: 1, bulk: 1 });
  });

  it("hands terminal bytes to the sink without touching the watched value", () => {
    const { api } = createApi();
    const slices: string[] = [];
    const bridge = createWebviewBridge({ api, onTerminal: (slice) => slices.push(slice.text) });

    bridge.receive(BOOT);

    const before = bridge.snapshot();
    const listener = vi.fn();

    bridge.subscribe(listener);

    for (let index = 0; index < 3; index += 1) {
      bridge.receive({
        kind: "frame",
        channel: "stream",
        payload: frame(
          "stream",
          "term.output",
          {
            terminal_id: "t1",
            slice: index,
            slices: 3,
            offset: 0,
            bytes: 4,
            final: index === 2,
            text: "ok",
          },
          index + 1,
        ),
      });
    }

    expect(slices).toEqual(["ok", "ok", "ok"]);
    expect(bridge.stats().terminalSlices).toBe(3);

    // The value a React consumer reads did not change, so it did not re-render:
    // the same object back, and no notification at all.
    expect(bridge.snapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();

    // Terminal output is not a routed frame either; only the entry saw it.
    expect(bridge.stats().routed).toEqual({ control: 0, stream: 0, bulk: 0 });
  });

  it("settles one command per call id and refuses a reply nobody asked for", async () => {
    const { api, posted } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);

    const answer = bridge.invoke({ capability: "diagnostics.ping", body: {} });
    const invoke = posted.at(-1);

    expect(invoke).toMatchObject({ kind: "command.invoke", callId: "wv-1" });

    bridge.receive({
      kind: "command.reply",
      callId: "wv-1",
      reply: { ok: true, completion: "accepted" },
    });
    bridge.receive({
      kind: "command.reply",
      callId: "wv-1",
      reply: { ok: true, completion: "accepted" },
    });

    await expect(answer).resolves.toEqual({ ok: true, completion: "accepted" });
    expect(bridge.stats().refused).toBe(1);
  });

  it("sends a reload as an intent and settles it on the same call id", async () => {
    const { api, posted } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);

    const answer = bridge.invokeReload({ agentId: "agent-a", conversationId: "conv-a" });
    const intent = posted.at(-1);

    // Two ids the host will check against its own binding, and no command
    // envelope: that type lives in a Node package this bundle cannot import.
    expect(intent).toEqual({
      kind: "reload.invoke",
      callId: "wv-1",
      agentId: "agent-a",
      conversationId: "conv-a",
    });

    bridge.receive({
      kind: "command.reply",
      callId: "wv-1",
      reply: { ok: true, completion: "answered", data: { output: "reloaded" } },
    });

    await expect(answer).resolves.toEqual({
      ok: true,
      completion: "answered",
      data: { output: "reloaded" },
    });
  });

  it("answers a reload with a failure arm when the page has no host", async () => {
    const bridge = createWebviewBridge({ api: null });

    await expect(
      bridge.invokeReload({ agentId: "agent-a", conversationId: "conv-a" }),
    ).resolves.toMatchObject({ ok: false, code: "SEND_FAILED" });
  });

  it("refuses a reply that arrives before any reload was sent", async () => {
    const { api } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);
    bridge.receive({
      kind: "command.reply",
      callId: "wv-1",
      reply: { ok: true, completion: "answered", data: { output: "nobody asked" } },
    });

    expect(bridge.stats().refused).toBe(1);
  });
});

/**
 * The host's shared reload receipt.
 *
 * A second document showing the same conversation cannot see a reload it did not
 * start, so the host keeps the state and pushes it here. What the bridge must do is
 * narrow it, keep the newest one per binding, and refuse anything it cannot read.
 */
describe("the host's reload receipt", () => {
  /** One receipt message, as the host posts it. */
  function receipt(options: {
    agentId?: string;
    conversationId?: string;
    seq?: number;
    state?: unknown;
  }): unknown {
    return {
      kind: "reload.state",
      agentId: options.agentId ?? "agent-a",
      conversationId: options.conversationId ?? "conv-a",
      seq: options.seq ?? 1,
      // `state` is present in every case, and `null` is one of its values, so a
      // default here would erase the message that clears a receipt.
      state: "state" in options ? options.state : { kind: "pending" },
    };
  }

  it("keeps the receipt the host posted", () => {
    const { api } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);
    bridge.receive(receipt({ seq: 3, state: { kind: "completed", output: "reloaded" } }));

    expect(bridge.lastReloadState()).toMatchObject({
      agentId: "agent-a",
      conversationId: "conv-a",
      seq: 3,
      state: { kind: "completed", output: "reloaded" },
    });
  });

  it("re-renders a subscriber when a receipt arrives", () => {
    const { api } = createApi();
    const bridge = createWebviewBridge({ api });
    const listener = vi.fn();

    bridge.receive(BOOT);

    const before = bridge.lastReloadState();

    bridge.subscribe(listener);
    bridge.receive(receipt({ seq: 1 }));

    expect(before).toBeNull();
    expect(listener).toHaveBeenCalled();
    expect(bridge.lastReloadState()).not.toBeNull();
  });

  it("drops a receipt older than the one already held for its binding", () => {
    const { api } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);
    bridge.receive(receipt({ seq: 5, state: { kind: "completed", output: "new" } }));
    bridge.receive(receipt({ seq: 4, state: { kind: "pending" } }));

    // An older moment must not be drawn as the current one: the document may have
    // rebound while the frame was in flight.
    expect(bridge.lastReloadState()).toMatchObject({ seq: 5 });
  });

  it("accepts the same number for a different binding", () => {
    const { api } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);
    bridge.receive(receipt({ conversationId: "conv-a", seq: 5 }));
    bridge.receive(receipt({ conversationId: "conv-b", seq: 1 }));

    // Numbering is per binding, so a small number on another conversation is the
    // newest thing that conversation has, not a stale frame.
    expect(bridge.lastReloadState()).toMatchObject({ conversationId: "conv-b", seq: 1 });
  });

  it("refuses a receipt it cannot read in full", () => {
    const { api } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);

    for (const bad of [
      { kind: "reload.state", agentId: "agent-a", conversationId: "conv-a", seq: 1 },
      { kind: "reload.state", agentId: "", conversationId: "conv-a", seq: 1, state: null },
      {
        kind: "reload.state",
        agentId: "agent-a",
        conversationId: "conv-a",
        seq: 1,
        state: { kind: "half" },
      },
      {
        kind: "reload.state",
        agentId: "agent-a",
        conversationId: "conv-a",
        seq: 1,
        state: { kind: "refused" },
      },
    ]) {
      bridge.receive(bad);
    }

    expect(bridge.lastReloadState()).toBeNull();
    expect(bridge.stats().refused).toBe(4);
  });

  it("carries a null state, which is how a document is told there is none", () => {
    const { api } = createApi();
    const bridge = createWebviewBridge({ api });

    bridge.receive(BOOT);
    bridge.receive(receipt({ seq: 2, state: null }));

    // `null` is a message, not an absence: a document that rebinds must be able to
    // clear a receipt it was showing.
    expect(bridge.lastReloadState()).toMatchObject({ seq: 2, state: null });
  });
});
