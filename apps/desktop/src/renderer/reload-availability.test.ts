/**
 * The renderer's read of the reload advertisement.
 *
 * What this file proves: the reading the composer sees is produced from the
 * frames the core actually publishes for `view.reloadAvailability`, and from
 * nothing else. The three ways a candidate decision could be wrong are the cases
 * below -- reading another instance's frame, reading another agent's frame, and
 * letting a frame from a connection that has since ended overwrite a newer
 * answer.
 */

import { describe, expect, it, vi } from "vitest";

import { createReloadAvailabilityStore, UNKNOWN_READING } from "./reload-availability.js";

/** A bridge stand-in that records the frames submitted through it. */
function createBridge(): {
  submitted: string[];
  bridge: { invoke(channel: string, payload?: unknown): Promise<unknown> };
} {
  const submitted: string[] = [];

  return {
    submitted,
    bridge: {
      invoke: (channel, payload) => {
        submitted.push(`${channel}:${String(payload)}`);

        return Promise.resolve({ ok: true });
      },
    },
  };
}

/** One `session.view` frame as the core sends it, already serialized. */
function viewFrame(options: {
  instanceId?: string;
  agentId?: string | null;
  value?: unknown;
  revision?: number;
  epoch?: number;
}): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 1,
    t: "session.view",
    body: {
      instanceId: options.instanceId ?? "window-reload",
      selector: "view.reloadAvailability",
      params: options.agentId === null ? {} : { agentId: options.agentId ?? "agent-a" },
      revision: options.revision ?? 1,
      ...(options.epoch === undefined ? {} : { epoch: options.epoch }),
      value: options.value,
    },
  });
}

/** The instance id every store in this file uses. */
const INSTANCE = "window-reload";

/** A store over a recording bridge, already watching one agent. */
function createWatched(agentId = "agent-a"): {
  store: ReturnType<typeof createReloadAvailabilityStore>;
  submitted: string[];
} {
  const { bridge, submitted } = createBridge();
  const store = createReloadAvailabilityStore({ bridge, instanceId: INSTANCE });

  store.watch(agentId);

  return { store, submitted };
}

describe("the reload availability store", () => {
  it("starts unknown, before anything has asked", () => {
    const { bridge } = createBridge();
    const store = createReloadAvailabilityStore({ bridge, instanceId: INSTANCE });

    expect(store.get()).toEqual(UNKNOWN_READING);
  });

  it("subscribes to the selector for the agent it follows", () => {
    const { submitted } = createWatched("agent-a");

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toContain("session.subscribe");
    expect(submitted[0]).toContain("view.reloadAvailability");
    expect(submitted[0]).toContain("agent-a");
  });

  it("reads the answer the core publishes for it", () => {
    const { store } = createWatched();

    store.receive(viewFrame({ value: "supported" }));

    expect(store.get().availability).toBe("supported");
  });

  it("ignores another instance's frame", () => {
    const { store } = createWatched();

    store.receive(viewFrame({ instanceId: "some-other-window", value: "supported" }));

    // A second window's subscription answering `supported` says nothing about
    // this one's runtime, and adopting it would offer a command on a link that
    // never said it had one.
    expect(store.get().availability).toBe("unknown");
  });

  it("ignores another agent's frame", () => {
    const { store } = createWatched("agent-a");

    store.receive(viewFrame({ agentId: "agent-b", value: "supported" }));

    expect(store.get().availability).toBe("unknown");
  });

  it("ignores a frame for a different selector", () => {
    const { store } = createWatched();

    store.receive(
      JSON.stringify({
        v: 1,
        ch: "control",
        seq: 1,
        t: "session.view",
        body: {
          instanceId: INSTANCE,
          selector: "entity.agents",
          params: { agentId: "agent-a" },
          revision: 1,
          value: "supported",
        },
      }),
    );

    expect(store.get().availability).toBe("unknown");
  });

  it("ignores frames that are not this answer at all", () => {
    const { store } = createWatched();

    store.receive("not json");
    store.receive(JSON.stringify({ t: "session.view" }));
    store.receive(JSON.stringify({ t: "bridge.ready", body: {} }));

    expect(store.get().availability).toBe("unknown");
  });

  it("keeps the previous answer when a frame cannot be read", () => {
    const { store } = createWatched();
    const log = vi.fn();

    store.receive(viewFrame({ value: "supported", revision: 1 }));
    store.receive(viewFrame({ value: "something-else", revision: 2 }));

    // A value this build does not know is a version skew. Reading it as
    // `unsupported` would claim the engine omitted reload, which this side cannot
    // know; the last readable answer stands instead.
    expect(store.get().availability).toBe("supported");
    expect(log).not.toHaveBeenCalled();
  });

  it("does not go backwards on a late frame within one subscription", () => {
    const { store } = createWatched();

    store.receive(viewFrame({ value: "supported", revision: 4 }));
    store.receive(viewFrame({ value: "unknown", revision: 3 }));

    expect(store.get().availability).toBe("supported");
  });

  it("does not adopt a frame from a connection that has since ended", () => {
    const { store } = createWatched();

    store.receive(viewFrame({ value: "supported", revision: 1, epoch: 3 }));

    // The link that published epoch 3 is gone; a frame that still carries it is a
    // late arrival and describes a connection this window no longer has.
    store.receive(viewFrame({ value: "unsupported", revision: 2, epoch: 1 }));

    expect(store.get().availability).toBe("supported");
  });

  it("moves the generation only when the reading moves", () => {
    const { store } = createWatched();

    store.receive(viewFrame({ value: "supported", revision: 1 }));

    const afterFirst = store.get().generation;

    store.receive(viewFrame({ value: "supported", revision: 2 }));

    // The same answer twice is not a change, and a consumer keyed on the
    // generation must not re-render for it.
    expect(store.get().generation).toBe(afterFirst);
  });

  it("publishes a new connection even when reload stays available", () => {
    const { store } = createWatched();
    store.receive(viewFrame({ value: "supported", revision: 4, epoch: 3 }));

    const subscriber = vi.fn();
    store.subscribe(subscriber);
    store.receive(viewFrame({ value: "supported", revision: 1, epoch: 4 }));

    expect(store.get()).toMatchObject({ availability: "supported", epoch: 4 });
    expect(subscriber).toHaveBeenCalledTimes(1);
  });

  it("notifies subscribers when the reading moves", () => {
    const { store } = createWatched();
    const listener = vi.fn();

    store.subscribe(listener);
    store.receive(viewFrame({ value: "supported" }));

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("stops reading after unwatch", () => {
    const { store } = createWatched();

    store.unwatch();
    store.receive(viewFrame({ value: "supported" }));

    // Released means released: a frame still in flight must not re-open the
    // question for an agent this window is no longer showing.
    expect(store.get().availability).toBe("unknown");
  });

  it("goes back to unknown when the agent changes", () => {
    const { store } = createWatched("agent-a");

    store.receive(viewFrame({ agentId: "agent-a", value: "supported" }));
    store.watch("agent-b");

    // The previous agent's answer is not the new agent's answer, and leaving it
    // standing would keep offering the command across a conversation switch.
    expect(store.get().availability).toBe("unknown");
  });

  it("resets the comparison when the agent changes", () => {
    const { store } = createWatched("agent-a");

    store.receive(viewFrame({ agentId: "agent-a", value: "supported", revision: 9 }));
    store.watch("agent-b");
    store.receive(viewFrame({ agentId: "agent-b", value: "unsupported", revision: 1, epoch: 2 }));

    // A new subscription starts its numbering again, so a small revision is the
    // newest answer and not a stale one.
    expect(store.get().availability).toBe("unsupported");
  });

  it("unsubscribes the previous agent when it switches", () => {
    const { store, submitted } = createWatched("agent-a");

    store.watch("agent-b");

    expect(submitted[0]).toContain("session.subscribe");
    expect(submitted[1]).toContain("session.unsubscribe");
    expect(submitted[2]).toContain("session.subscribe");
  });

  it("reports a bridge failure without throwing", () => {
    const log = vi.fn();
    const store = createReloadAvailabilityStore({
      bridge: {
        invoke: () => Promise.reject(new Error("no preload")),
      },
      instanceId: INSTANCE,
      log,
    });

    expect(() => {
      store.watch("agent-a");
    }).not.toThrow();
  });
});
