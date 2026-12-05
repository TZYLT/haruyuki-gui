/**
 * The host's device-process stream: one child control frame in, the change the
 * maintenance projection reads out.
 *
 * These cases pin the four decisions the adapter makes, each of which decides
 * whether a receipt can be trusted:
 *
 * - the frame it accepts: only the child's process-view type, only on the
 *   control channel, and only with a pair the change can be filed under;
 * - the connection it trusts: a frame from a replaced child is dropped, because
 *   it belongs to a connection the read is not fenced against;
 * - the change it publishes: the kind and value the shared projection reads,
 *   with the rows untouched;
 * - the silence it keeps: a frame nobody sent is a deadline, never an empty
 *   list, and a disposed stream emits nothing.
 */

import { describe, expect, it } from "vitest";

import type { CommandReply } from "@haruyuki/core";

import type { CoreFrame } from "../../core/ipc.js";
import type { AgentCommandConnection, AgentCommandFrame } from "../agent-command-wire.js";
import type { WorkspaceConnection } from "../controller-contract.js";
import type { FrameListener } from "../core-host.js";
import { createDeviceProcessesStream } from "../maintenance-device-stream.js";
import { runMaintenanceRecordsCommand } from "../maintenance-records-command.js";
import { createWorkspaceRuntime } from "../workspace-runtime.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE_LABEL = `${AGENT}/${CONVERSATION}`;

/** One monitor row, as the engine reports it. */
const MONITOR_ROW = {
  process_id: "monitor-1",
  kind: "monitor",
  description: "watch the build",
  source: "command",
  started_at_ms: 1_700_000_000_000,
  status: "running",
  persistent: true,
};

/** A frame pipe a case drives by hand. */
function pipeOf() {
  const listeners = new Set<
    (frame: AgentCommandFrame, connection: AgentCommandConnection) => void
  >();

  return {
    onFrame(listener: (frame: AgentCommandFrame, connection: AgentCommandConnection) => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    emit(frame: unknown, connection: AgentCommandConnection): void {
      const payload = typeof frame === "string" ? frame : JSON.stringify(frame);

      for (const listener of [...listeners]) listener({ channel: "control", payload }, connection);
    },
    count(): number {
      return listeners.size;
    },
  };
}

/** The live connection the adapter fences frames against. */
const LIVE = { home: HOME, generation: GENERATION };

/** One process-view control frame for this pair. */
function frameOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    ch: "control",
    seq: 0,
    t: "device.processes",
    body: {
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      event_seq: 9,
      device_status: { background_processes: [MONITOR_ROW] },
      ...overrides,
    },
  };
}

/** @param changes a stream @returns the changes it published, in order */
function collect(changes: { subscribe(cb: (change: unknown) => void): () => void }): unknown[] {
  const seen: unknown[] = [];

  changes.subscribe((change) => {
    seen.push(change);
  });

  return seen;
}

describe("createDeviceProcessesStream", () => {
  it("restores the state.device change the projection reads", () => {
    const pipe = pipeOf();
    const stream = createDeviceProcessesStream({ onFrame: pipe.onFrame, current: () => LIVE });
    const seen = collect(stream.changes);

    pipe.emit(frameOf(), LIVE);

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      kind: "state.device",
      value: {
        runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
        event_seq: 9,
        device_status: { background_processes: [MONITOR_ROW] },
      },
    });

    stream.dispose();
  });

  it("ignores a type, a channel or a body that is not this view", () => {
    const pipe = pipeOf();
    const stream = createDeviceProcessesStream({ onFrame: pipe.onFrame, current: () => LIVE });
    const seen = collect(stream.changes);

    // Another control frame type.
    pipe.emit({ v: 1, ch: "control", seq: 0, t: "session.result", body: {} }, LIVE);
    // The same type on another channel never reaches the message reader.
    pipe.emit({ v: 1, ch: "stream", seq: 0, t: "device.processes", body: {} }, { ...LIVE });
    // This type with a body that carries no process list.
    pipe.emit(frameOf({ device_status: {} }), LIVE);
    // Not JSON at all.
    pipe.emit("not json", LIVE);

    expect(seen).toHaveLength(0);

    stream.dispose();
  });

  it("drops a frame that arrived on another connection", () => {
    const pipe = pipeOf();
    const stream = createDeviceProcessesStream({ onFrame: pipe.onFrame, current: () => LIVE });
    const seen = collect(stream.changes);

    pipe.emit(frameOf(), { home: HOME, generation: GENERATION + 1 });
    pipe.emit(frameOf(), { home: "dh-fedcba9876543210", generation: GENERATION });

    expect(seen).toHaveLength(0);

    stream.dispose();
  });

  it("emits nothing once disposed", () => {
    const pipe = pipeOf();
    const stream = createDeviceProcessesStream({ onFrame: pipe.onFrame, current: () => LIVE });
    const seen = collect(stream.changes);

    stream.dispose();
    stream.dispose();

    pipe.emit(frameOf(), LIVE);

    expect(seen).toHaveLength(0);
    // The pipe subscription is gone, so no frame is decoded for a closed stream.
    expect(pipe.count()).toBe(0);
  });
});

describe("the projection over the child's frame", () => {
  /** A records harness whose forced replay emits one frame on the pipe. */
  function harnessOf(options: {
    readonly frame?: unknown;
    readonly skipFrame?: boolean;
    readonly connection?: AgentCommandConnection;
    readonly timers?: {
      setTimeout(cb: () => void, ms: number): unknown;
      clearTimeout(h: unknown): void;
    };
  }) {
    const pipe = pipeOf();
    const stream = createDeviceProcessesStream({ onFrame: pipe.onFrame, current: () => LIVE });
    const connection = options.connection ?? LIVE;

    const ports = {
      agentId: AGENT,
      conversationId: CONVERSATION,
      generation: GENERATION,
      changes: stream.changes,
      send: async (): Promise<CommandReply> => {
        if (options.skipFrame !== true) {
          pipe.emit(options.frame ?? frameOf(), connection);
        }

        return { ok: true, completion: "accepted" };
      },
      ...(options.timers === undefined ? {} : { timers: options.timers }),
      currentGeneration: () => GENERATION,
    };

    return { stream, ports };
  }

  it("reads a running process from the child's frame", async () => {
    const harness = harnessOf({});

    const reply = await runMaintenanceRecordsCommand("bg", harness.ports, "");

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    if (reply.ok) {
      const data = (reply as { readonly data?: { readonly output?: unknown } }).data;

      expect(data?.output).toContain(`maintenance bg: 1 background process for ${SCOPE_LABEL}`);
      expect(data?.output).toContain("- monitor-1 [monitor] running");
    }

    harness.stream.dispose();
  });

  it("answers unknown, never empty, when the child sends no frame", async () => {
    const pending = new Map<number, () => void>();
    let next = 1;
    const timers = {
      setTimeout(callback: () => void): unknown {
        const id = next++;

        pending.set(id, callback);

        return id;
      },
      clearTimeout(handle: unknown): void {
        pending.delete(handle as number);
      },
    };
    const harness = harnessOf({ skipFrame: true, timers });
    const run = runMaintenanceRecordsCommand("bg", harness.ports, "");

    await new Promise((resolve) => setTimeout(resolve, 0));

    for (const callback of [...pending.values()]) callback();

    const reply = await run;

    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
    if (!reply.ok) expect(reply.detail).toContain("did not replay a status");

    harness.stream.dispose();
  });

  it("drops a stale frame so the read reports unknown instead of rows", async () => {
    const harness = harnessOf({
      connection: { home: HOME, generation: GENERATION + 1 },
      timers: {
        setTimeout(callback: () => void): unknown {
          queueMicrotask(callback);

          return 1;
        },
        clearTimeout(): void {
          // Nothing to clear: the deadline fires on the next microtask.
        },
      },
    });

    const reply = await runMaintenanceRecordsCommand("bg", harness.ports, "");

    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });

    harness.stream.dispose();
  });
});

describe("a frame delivered after the connection moved", () => {
  /** A host whose pipe accepts a frame now and hands it to the listener later. */
  function deferredHostOf() {
    const listeners = new Set<FrameListener>();
    const accepted: { readonly frame: CoreFrame; readonly stamp: unknown }[] = [];
    let stamp: (() => unknown) | null = null;

    return {
      core: {
        invoke: async (): Promise<CommandReply> => ({ ok: true, completion: "accepted" }),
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
      /** Take one frame off the pipe, under the connection live right now. */
      accept(frame: CoreFrame): void {
        accepted.push({ frame, stamp: stamp?.() });
      },
      /** Hand every accepted frame over, whenever the case says so. */
      deliver(): void {
        for (const entry of accepted.splice(0)) {
          for (const listener of [...listeners]) listener(entry.frame, entry.stamp);
        }
      },
    };
  }

  /** A deadline that fires on the next microtask, never the wall clock. */
  const nextTickTimers = {
    setTimeout(callback: () => void): unknown {
      queueMicrotask(callback);

      return 1;
    },
    clearTimeout(): void {
      // Already queued; the read has its answer.
    },
  };

  /** One process-view control frame, as the child sends it. */
  function acceptedFrame(): CoreFrame {
    return { kind: "frame", channel: "control", payload: JSON.stringify(frameOf()) };
  }

  /** The real runtime and stream over the deferred pipe. */
  function harnessOf() {
    const host = deferredHostOf();
    const logs: string[] = [];
    let current: WorkspaceConnection = { home: HOME, generation: GENERATION, phase: "connected" };
    const runtime = createWorkspaceRuntime({
      connection: () => current,
      connect: async () => undefined,
      available: () => true,
      core: host.core,
      log: { failure: () => undefined },
    });
    const stream = createDeviceProcessesStream({
      // The adapter the extension host supplies: the runtime's frame, with the
      // connection the runtime says it arrived under.
      onFrame: (listener) => runtime.onFrame((frame, connection) => listener(frame, connection)),
      current: () => runtime.connection(),
      log: (code) => logs.push(code),
    });
    const ports = {
      agentId: AGENT,
      conversationId: CONVERSATION,
      generation: GENERATION + 1,
      changes: stream.changes,
      send: async (): Promise<CommandReply> => {
        // The forced replay's answer reaches the reader during its own read.
        host.deliver();

        return { ok: true, completion: "accepted" };
      },
      timers: nextTickTimers,
      currentGeneration: () => GENERATION + 1,
    };

    return {
      host,
      ports,
      logs,
      /** Publish the next connection generation to the runtime. */
      switchTo(generation: number): void {
        current = { home: HOME, generation, phase: "connected" };
      },
      dispose(): void {
        stream.dispose();
        runtime.dispose();
      },
    };
  }

  it("treats the old connection's frame as stale, never as the new one's rows", async () => {
    const harness = harnessOf();

    // The old child's answer was taken off the pipe while that child was still
    // the live one; the connection moved before the listener ran.
    harness.host.accept(acceptedFrame());
    harness.switchTo(GENERATION + 1);

    const reply = await runMaintenanceRecordsCommand("bg", harness.ports, "");

    // A frame stamped with the new connection would be folded into the read and
    // report the old child's rows; the arrival stamp keeps it out, and the
    // stream's own fence is the layer that names it stale.
    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(harness.logs).toContain("MAINTENANCE_DEVICE_FRAME_STALE");

    harness.dispose();
  });

  it("accepts a frame the new connection produced", async () => {
    const harness = harnessOf();

    harness.switchTo(GENERATION + 1);
    harness.host.accept(acceptedFrame());

    const reply = await runMaintenanceRecordsCommand("bg", harness.ports, "");

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    if (reply.ok) {
      const data = (reply as { readonly data?: { readonly output?: unknown } }).data;

      expect(data?.output).toContain("- monitor-1 [monitor] running");
    }

    harness.dispose();
  });
});
