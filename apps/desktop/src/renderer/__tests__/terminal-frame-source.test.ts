/**
 * The renderer's frame source: bridge channels in, terminal signals out.
 *
 * What is under test
 *   The adapter that knows both contracts. Its frame half is one mapping that a
 *   raw string either survives or does not; its lifecycle half is the fact the
 *   phase machine could not previously hear -- whether this window is still
 *   talking to a running engine. The last cases therefore drive the real feed
 *   and the real reducer: a disconnected phase that only a test can produce is
 *   a sentence in the product nobody can reach.
 *
 * Why the fake bridge is a channel map
 *   `createBridgeFrameSource` asks for `on(channel, listener)` and nothing else.
 *   A map of listener sets is exactly that contract, and it lets a case deliver a
 *   payload on one named channel without Electron.
 */

import { describe, expect, it } from "vitest";

import { connectTerminalFeed, initialPanelState, reducePhase } from "@haruyuki/ui";
import type { TerminalPanelState } from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { createBridgeFrameSource } from "../terminal-frame-source.js";
import type { FrameChannelSurface, ReadinessSurface } from "../terminal-frame-source.js";

/** A bridge whose channels a test can deliver on. */
interface FakeBridge {
  readonly surface: FrameChannelSurface;
  /** Deliver one payload on one channel. */
  deliver(channel: string, payload: unknown): void;
  /** How many listeners are registered across every channel. */
  listenerCount(): number;
}

/**
 * Build a bridge over a channel map.
 *
 * @returns the surface the adapter consumes, and a deliver function
 */
function fakeBridge(): FakeBridge {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  const setFor = (channel: string): Set<(payload: unknown) => void> => {
    const existing = listeners.get(channel);

    if (existing !== undefined) return existing;

    const created = new Set<(payload: unknown) => void>();

    listeners.set(channel, created);

    return created;
  };

  const surface: FrameChannelSurface = {
    on(channel, listener) {
      const set = setFor(channel);

      set.add(listener);

      return () => {
        set.delete(listener);
      };
    },
  };

  return {
    surface,
    deliver(channel, payload): void {
      for (const listener of [...setFor(channel)]) listener(payload);
    },
    listenerCount(): number {
      let total = 0;

      for (const set of listeners.values()) total += set.size;

      return total;
    },
  };
}

/** A readiness store whose answer a test can move. */
interface FakeReadiness {
  readonly surface: ReadinessSurface;
  set(next: boolean): void;
}

/**
 * Build a readiness surface over one boolean.
 *
 * @param initial the answer before a test moves it
 * @returns the surface and the setter
 */
function fakeReadiness(initial: boolean): FakeReadiness {
  let value = initial;
  const listeners = new Set<() => void>();

  return {
    surface: {
      get: () => value,
      subscribe(listener) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    set(next): void {
      value = next;

      for (const listener of [...listeners]) listener();
    },
  };
}

/** The frame the engine sends when a session exists. */
const SPAWNED = JSON.stringify({
  t: "terminal_spawned",
  body: { terminal_id: "t-1", pid: 4242 },
});

describe("the frame half", () => {
  it("delivers a parsed frame from any of the three deliver channels", () => {
    const received: { readonly t: string }[] = [];
    const bridge = fakeBridge();
    const source = createBridgeFrameSource(bridge.surface);

    source.subscribe((frame) => received.push(frame));

    const channels = [
      BRIDGE_CHANNEL_NAMES.frameDeliver.control,
      BRIDGE_CHANNEL_NAMES.frameDeliver.stream,
      BRIDGE_CHANNEL_NAMES.frameDeliver.bulk,
    ];

    for (const channel of channels) bridge.deliver(channel, SPAWNED);

    expect(received).toHaveLength(3);
    expect(received[0]?.t).toBe("terminal_spawned");
  });

  it("drops a payload that is not a frame instead of throwing over it", () => {
    // A transport that delivers garbage is a build skew, not a reason to take the
    // terminal down: the frame is dropped and the feed counts what it refused.
    const received: unknown[] = [];
    const bridge = fakeBridge();
    const source = createBridgeFrameSource(bridge.surface);

    source.subscribe((frame) => received.push(frame));

    for (const payload of ["not json", 42, null, "{}", '{"t":""}']) {
      bridge.deliver(BRIDGE_CHANNEL_NAMES.frameDeliver.control, payload);
    }

    expect(received).toEqual([]);
  });

  it("unsubscribes every channel when the caller stops listening", () => {
    const bridge = fakeBridge();
    const source = createBridgeFrameSource(bridge.surface);
    const stop = source.subscribe(() => undefined);

    expect(bridge.listenerCount()).toBe(3);

    stop();

    expect(bridge.listenerCount()).toBe(0);
  });
});

describe("the lifecycle half", () => {
  it("reports the current readiness as soon as a listener subscribes, so a panel mounted after the drop learns it", () => {
    const readiness = fakeReadiness(false);
    const events: string[] = [];
    const source = createBridgeFrameSource(fakeBridge().surface, readiness.surface);

    source.subscribeLifecycle?.((event) => events.push(event.kind));

    expect(events).toEqual(["unavailable"]);
  });

  it("reports every change of the readiness answer", () => {
    const readiness = fakeReadiness(true);
    const events: string[] = [];
    const source = createBridgeFrameSource(fakeBridge().surface, readiness.surface);

    source.subscribeLifecycle?.((event) => events.push(event.kind));

    readiness.set(false);
    readiness.set(true);

    expect(events).toEqual(["ready", "unavailable", "ready"]);
  });

  it("offers no lifecycle source when the host has no readiness store, because the half is optional", () => {
    const source = createBridgeFrameSource(fakeBridge().surface);

    expect(source.subscribeLifecycle).toBeUndefined();
  });
});

describe("the adapter through the real feed and reducer", () => {
  /** One wired panel: its current state and the call that drives it. */
  interface Wired {
    readonly state: () => TerminalPanelState;
    readonly accept: (payload: unknown) => void;
    readonly setReady: (ready: boolean) => void;
    readonly dispose: () => void;
  }

  /**
   * Wire the real adapter to the real feed and reducer.
   *
   * @param initial the state the panel is in when it subscribes
   * @param ready the engine's readiness at that moment
   * @returns the wiring
   */
  function wired(initial: TerminalPanelState, ready: boolean): Wired {
    const bridge = fakeBridge();
    const readiness = fakeReadiness(ready);
    let state = initial;

    const connected = connectTerminalFeed(
      createBridgeFrameSource(bridge.surface, readiness.surface),
      {
        receive: (signal) => {
          state = reducePhase(state, signal);
        },
      },
    );

    return {
      state: () => state,
      accept: (payload) => {
        bridge.deliver(BRIDGE_CHANNEL_NAMES.frameDeliver.stream, payload);
      },
      setReady: (next) => readiness.set(next),
      dispose: connected.dispose,
    };
  }

  /**
   * The state of a panel that has asked for a session and is waiting for it.
   *
   * @param terminalId the terminal the panel owns
   * @returns the starting state
   */
  function starting(terminalId: string): TerminalPanelState {
    return reducePhase(initialPanelState(terminalId, undefined), { kind: "spawn-requested" });
  }

  it("turns a running panel into the disconnected phase when the engine's connection goes", () => {
    // The reachability claim: before the readiness store was the lifecycle
    // source, `applyReadiness` had no production caller, so this phase could not
    // happen outside a test. The sentence the panel shows for it was dead copy.
    const wiring = wired(starting("t-1"), true);

    wiring.accept(SPAWNED);

    expect(wiring.state().phase).toBe("running");

    wiring.setReady(false);

    expect(wiring.state().phase).toBe("disconnected");
    expect(wiring.state().pid).toBeNull();

    wiring.dispose();
  });

  it("leaves the disconnected phase for idle when readiness returns, so the panel offers a reopen without pretending the session survived", () => {
    const wiring = wired(starting("t-1"), true);

    wiring.accept(SPAWNED);
    wiring.setReady(false);
    wiring.setReady(true);

    expect(wiring.state().phase).toBe("idle");
    expect(wiring.state().terminalId).toBe("t-1");

    wiring.dispose();
  });

  it("adopts an engine that left before the panel mounted, because the subscription reports the standing answer", () => {
    // A reconnect is not the only way into `disconnected`: a panel can mount while
    // the engine is already gone. Reporting only changes would leave it claiming a
    // live connection it never checked.
    const running: TerminalPanelState = {
      ...initialPanelState("t-1", undefined),
      phase: "running",
      pid: 4242,
    };

    const wiring = wired(running, false);

    expect(wiring.state().phase).toBe("disconnected");

    wiring.dispose();
  });

  it("separates one terminal's exit from a sibling's on the shared feed", () => {
    // The isolation rule at the transport boundary: every panel reads the same
    // channels, and the id is what makes the frame addressable.
    const wiring = wired(starting("t-1"), true);

    wiring.accept(SPAWNED);
    wiring.accept(
      JSON.stringify({ t: "terminal_exited", body: { terminal_id: "t-2", exitCode: 7 } }),
    );

    expect(wiring.state().phase).toBe("running");

    wiring.accept(
      JSON.stringify({ t: "terminal_exited", body: { terminal_id: "t-1", exitCode: 0 } }),
    );

    expect(wiring.state().phase).toBe("exited");
    expect(wiring.state().exitCode).toBe(0);

    wiring.dispose();
  });

  it("stops delivering after disposal, because a disposed panel no longer exists to reduce anything", () => {
    const wiring = wired(starting("t-1"), true);

    wiring.accept(SPAWNED);
    wiring.dispose();
    wiring.accept(
      JSON.stringify({ t: "terminal_exited", body: { terminal_id: "t-1", exitCode: 0 } }),
    );

    expect(wiring.state().phase).toBe("running");
  });
});
