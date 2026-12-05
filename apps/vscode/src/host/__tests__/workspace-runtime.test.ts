/**
 * The workspace runtime's frame stamp.
 *
 * A frame belongs to the connection that was live when the core host took it off
 * the pipe, not to whichever connection is live when a listener happens to run.
 * The runtime asks the host to read that connection at acceptance and hands the
 * value to every frame listener, so a frame that outlives its connection is still
 * delivered as the old one and each consumer's own generation fence can drop it.
 *
 * The pipe in production is synchronous today, so these cases drive the seam
 * directly -- a host that accepts a frame now and delivers it later -- rather
 * than sleeping: a deferred delivery is the only thing that lets a frame outlive
 * its connection, and the runtime must not re-stamp it when that happens.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "@haruyuki/core";

import type { CoreFrame } from "../../core/ipc.js";
import type { WorkspaceConnection } from "../controller-contract.js";
import type { FrameListener } from "../core-host.js";
import { createWorkspaceRuntime } from "../workspace-runtime.js";

const HOME_A = "dh-aaaaaaaaaaaaaaaa";
const HOME_B = "dh-bbbbbbbbbbbbbbbb";
const GENERATION = 2;

const REPLY: CommandReply = { ok: true, completion: "accepted" };

/** One frame as the runtime forwards it; only its identity matters here. */
function frameOf(payload = "{}"): CoreFrame {
  return { kind: "frame", channel: "control", payload };
}

/** @param home one engine home @param generation one connection @returns the connection */
function connectionOf(home: string, generation: number): WorkspaceConnection {
  return { home, generation, phase: "connected" };
}

/**
 * A core host whose pipe accepts a frame now and hands it to the listener later.
 *
 * `accept` is the host's dispatch: it reads the registered stamp and remembers
 * it, which is what the real host does. `deliver` is the deferred half -- the
 * listener runs after the connection may already have moved.
 */
function deferredHostOf(options: { readonly acceptStamp?: () => unknown } = {}) {
  const listeners = new Set<FrameListener>();
  const accepted: { readonly frame: CoreFrame; readonly stamp: unknown }[] = [];
  const logs: string[] = [];
  let stamp: (() => unknown) | null = null;

  return {
    core: {
      invoke: async (): Promise<CommandReply> => REPLY,
      sessionRequest: (): boolean => true,
      onFrame(listener: FrameListener): () => void {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
      stampFrames(supplier: () => unknown): () => void {
        stamp = supplier;

        return () => {
          if (stamp === supplier) stamp = null;
        };
      },
    },
    logs,
    /** Take one frame off the pipe, as dispatch does, without delivering it. */
    accept(frame: CoreFrame): void {
      accepted.push({
        frame,
        stamp: options.acceptStamp === undefined ? stamp?.() : options.acceptStamp(),
      });
    },
    /** Deliver every accepted frame to the listeners now registered. */
    deliver(): void {
      for (const entry of accepted.splice(0)) {
        for (const listener of [...listeners]) listener(entry.frame, entry.stamp);
      }
    },
    /** @returns whether a stamp is registered on this host */
    stamped(): boolean {
      return stamp !== null;
    },
  };
}

/** A core host with no stamp seam at all: the older contract. */
function unstampedHostOf() {
  const listeners = new Set<FrameListener>();

  return {
    core: {
      invoke: async (): Promise<CommandReply> => REPLY,
      sessionRequest: (): boolean => true,
      onFrame(listener: FrameListener): () => void {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    deliver(frame: CoreFrame): void {
      for (const listener of [...listeners]) listener(frame);
    },
  };
}

/** @param host a deferred host @param current the live-connection getter @returns the runtime */
function runtimeOf(
  host: ReturnType<typeof deferredHostOf>,
  current: () => WorkspaceConnection,
): ReturnType<typeof createWorkspaceRuntime> {
  return createWorkspaceRuntime({
    connection: current,
    connect: async () => undefined,
    available: () => true,
    core: host.core,
    log: {
      failure: (code) => {
        host.logs.push(code);
      },
    },
  });
}

describe("createWorkspaceRuntime frame stamps", () => {
  it("delivers a frame with the connection it was accepted under", () => {
    const host = deferredHostOf();
    let current = connectionOf(HOME_A, 1);
    const runtime = runtimeOf(host, () => current);
    const seen: WorkspaceConnection[] = [];
    const stop = runtime.onFrame((_frame, connection) => {
      seen.push(connection);
    });

    host.accept(frameOf());

    // The child is replaced before the frame is delivered: the connection it was
    // produced on is no longer the live one.
    current = connectionOf(HOME_B, GENERATION);
    host.deliver();

    expect(seen).toEqual([connectionOf(HOME_A, 1)]);

    stop();
    runtime.dispose();
  });

  it("delivers a frame accepted after the switch with the new connection", () => {
    const host = deferredHostOf();
    let current = connectionOf(HOME_A, 1);
    const runtime = runtimeOf(host, () => current);
    const seen: WorkspaceConnection[] = [];
    const stop = runtime.onFrame((_frame, connection) => {
      seen.push(connection);
    });

    current = connectionOf(HOME_B, GENERATION);
    host.accept(frameOf());
    host.deliver();

    expect(seen).toEqual([connectionOf(HOME_B, GENERATION)]);

    stop();
    runtime.dispose();
  });

  it("keeps the delivery-time connection on a host with no stamp seam", () => {
    const host = unstampedHostOf();
    let current = connectionOf(HOME_A, 1);
    const runtime = createWorkspaceRuntime({
      connection: () => current,
      connect: async () => undefined,
      available: () => true,
      core: host.core,
      log: { failure: () => undefined },
    });
    const seen: WorkspaceConnection[] = [];
    const stop = runtime.onFrame((_frame, connection) => {
      seen.push(connection);
    });

    current = connectionOf(HOME_B, GENERATION);
    host.deliver(frameOf());

    expect(seen).toEqual([connectionOf(HOME_B, GENERATION)]);

    stop();
    runtime.dispose();
  });

  it("drops a frame whose stamp is not a connection", () => {
    const host = deferredHostOf({ acceptStamp: () => 42 });
    const runtime = runtimeOf(host, () => connectionOf(HOME_A, 1));
    const seen: WorkspaceConnection[] = [];
    const stop = runtime.onFrame((_frame, connection) => {
      seen.push(connection);
    });

    host.accept(frameOf());
    host.deliver();

    // The host registered the runtime's stamp but answered something else for
    // this frame: handing it the live connection would be a mis-stamp.
    expect(seen).toEqual([]);
    expect(host.logs).toContain("WORKSPACE_FRAME_STAMP_UNREADABLE");

    stop();
    runtime.dispose();
  });

  it("releases its stamp registration when disposed", () => {
    const host = deferredHostOf();
    const runtime = runtimeOf(host, () => connectionOf(HOME_A, 1));

    expect(host.stamped()).toBe(true);

    runtime.dispose();

    expect(host.stamped()).toBe(false);
  });
});
