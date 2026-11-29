import { createEventMerger } from "@haruyuki/core";
import type {
  Channel,
  ChannelPool,
  Endpoint,
  EngineEventFrame,
  EngineState,
  EventMerger,
  MergerChange,
} from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import { createCommandService, type CommandServiceEngine } from "../service.js";

const ENDPOINT: Endpoint = { url: "ws://127.0.0.1:45233", token: "token-reconnect" };
const AGENT = "agent-a";
const OTHER = "agent-b";
const CONVERSATION = "local-conv-1";

/**
 * One engine frame in the shape the channel hands the service.
 *
 * The envelope is the part that matters here: a real stream carries
 * `event_seq`, and a reconnect starts the numbering over. `idempotency_key` is
 * distinct on every frame, so a dropped frame can only be blamed on the
 * sequence gate rather than on the key table.
 */
function frameOf(
  agentId: string,
  seq: number,
  type: string,
  raw: Record<string, unknown>,
): EngineEventFrame {
  const runtime = { agent_id: agentId, conversation_id: CONVERSATION };

  return {
    type,
    raw: {
      type,
      runtime,
      event_seq: seq,
      idempotency_key: `key-${agentId}-${String(seq)}`,
      ...raw,
    },
    at: seq,
    envelope: { runtime, event_seq: seq, idempotency_key: `key-${agentId}-${String(seq)}` },
  };
}

/** A device advertisement, the frame a reconnect re-sends first. */
function deviceFrame(agentId: string, seq: number): EngineEventFrame {
  return frameOf(agentId, seq, "update_device_status", {
    device_status: { supported_commands: ["reload", "clear", "compact"] },
  });
}

/** A lifecycle frame, so the replayed run is the mix a real stream carries. */
function loopFrame(agentId: string, seq: number): EngineEventFrame {
  return frameOf(agentId, seq, "update_loop_status", { status: "idle" });
}

/** A worker state frame. */
function queueFrame(agentId: string, seq: number): EngineEventFrame {
  return frameOf(agentId, seq, "update_queue", { items: [] });
}

/** A subagent state frame. */
function subagentFrame(agentId: string, seq: number): EngineEventFrame {
  return frameOf(agentId, seq, "update_subagent_state", { state: "idle" });
}

/** One assistant text piece, the frame a live turn streams. */
function deltaFrame(
  agentId: string,
  seq: number,
  id: string,
  piece: number,
  text: string,
): EngineEventFrame {
  return frameOf(agentId, seq, "stream_delta", {
    delta: {
      message_type: "assistant_message",
      id,
      run_id: "run-1",
      seq_id: piece,
      content: [{ type: "text", text }],
    },
  });
}

/** A channel that records sends, can push one event, and knows when it closed. */
type TestChannel = Channel & {
  emit(frame: EngineEventFrame): void;
  /** The pool's own closed test: a duck-typed `isClosed`, as the real kernel has. */
  isClosed(): boolean;
  closedNow(): boolean;
  subscriberCount(): number;
};

function createTestChannel(agentId: string): TestChannel {
  const listeners = new Set<(frame: EngineEventFrame) => void>();
  let closed = false;

  return {
    agentId,
    async send() {
      return { ok: true, data: null, raw: null };
    },
    onEvent(subscriber) {
      listeners.add(subscriber);

      return () => {
        listeners.delete(subscriber);
      };
    },
    onDiagnostic() {
      return () => undefined;
    },
    capabilities() {
      return { state: "unknown" };
    },
    close() {
      closed = true;
      listeners.clear();
    },
    isClosed() {
      return closed;
    },
    emit(frame) {
      for (const listener of [...listeners]) listener(frame);
    },
    closedNow() {
      return closed;
    },
    subscriberCount() {
      return listeners.size;
    },
  };
}

/**
 * A pool that behaves like the real one where it matters: a channel that closed
 * is dropped and the next request builds a new instance for that agent.
 */
function createPoolRig(): {
  pool: ChannelPool;
  channelFor(agentId: string): TestChannel;
  close(agentId: string): void;
  /** Answer like a pool with no reachable endpoint: a fresh channel, never stored. */
  refuseEndpoints(refuse: boolean): void;
} {
  const channels = new Map<string, TestChannel>();
  let refusing = false;

  const channelFor = (agentId: string): TestChannel => {
    if (refusing) {
      // The real pool builds a stand-in, hands it out and stores nothing, so a
      // later request is free to build a real channel instead.
      return createTestChannel(agentId);
    }

    let channel = channels.get(agentId);

    if (channel === undefined || channel.closedNow()) {
      channel = createTestChannel(agentId);
      channels.set(agentId, channel);
    }

    return channel;
  };

  return {
    channelFor,
    refuseEndpoints(refuse) {
      refusing = refuse;
    },
    close(agentId) {
      channels.get(agentId)?.close();
    },
    pool: {
      getChannel(agentId) {
        return channelFor(agentId);
      },
      channels() {
        return [...channels.values()].filter((channel) => !channel.closedNow());
      },
      closeChannel(agentId) {
        channels.get(agentId)?.close();
        channels.delete(agentId);
      },
      closeAll() {
        for (const channel of channels.values()) channel.close();
        channels.clear();
      },
    },
  };
}

/** An engine facade that can be told it is ready once. */
function createEngineRig(): { engine: CommandServiceEngine; ready(): void } {
  const listeners = new Set<(state: EngineState) => void>();

  return {
    engine: {
      get endpoint() {
        return ENDPOINT;
      },
      onState(callback) {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    ready() {
      for (const listener of [...listeners]) listener("ready");
    },
  };
}

interface Rig {
  readonly pool: ReturnType<typeof createPoolRig>;
  readonly changes: MergerChange[];
  readonly mergers: Map<string, EventMerger>;
  sync(agentId: string): Promise<unknown>;
  /** The merger the service built for one agent. */
  mergerOf(agentId: string): EventMerger;
}

function build(): Rig {
  const engineRig = createEngineRig();
  const pool = createPoolRig();
  const changes: MergerChange[] = [];
  const mergers = new Map<string, EventMerger>();

  const service = createCommandService({
    engine: engineRig.engine,
    send: () => undefined,
    log: () => undefined,
    // An injected pool, because what this file covers is the per-agent
    // subscription's reaction to a replaced channel: the real pool would dial a
    // socket this test has no server for, and the reconnect it produces would be
    // indistinguishable from the one being constructed here.
    createPool: () => pool.pool,
    onMergerChange: (change) => {
      changes.push(change);
    },
    // The real merger: the defect being covered lives in what it does with a
    // second connection's numbering, so a stand-in would prove nothing.
    createMerger: (options) => {
      const merger = createEventMerger(options);
      mergers.set(options.agentId, merger);

      return merger;
    },
  });

  engineRig.ready();

  return {
    pool,
    changes,
    mergers,
    async sync(agentId) {
      return service.invoke({
        capability: "conversation.sync",
        body: {},
        runtime: { agent_id: agentId, conversation_id: CONVERSATION },
      });
    },
    mergerOf(agentId) {
      const merger = mergers.get(agentId);

      if (merger === undefined) throw new Error(`no merger for ${agentId}`);

      return merger;
    },
  };
}

/** The frames a live connection delivered before it dropped: numbering from one. */
const BEFORE_DROP = Array.from({ length: 19 }, (_unused, index) => index + 1);

/** The numbers a reconnected connection starts over from. */
const AFTER_RECONNECT = Array.from({ length: 16 }, (_unused, index) => index + 1);

/** The same replay on every connection: device, loop, queue and worker frames. */
function replayFrame(agentId: string, seq: number): EngineEventFrame {
  switch (seq % 4) {
    case 1:
      return deviceFrame(agentId, seq);
    case 2:
      return loopFrame(agentId, seq);
    case 3:
      return queueFrame(agentId, seq);
    default:
      return subagentFrame(agentId, seq);
  }
}

describe("a reconnected agent's stream", () => {
  it("delivers the replayed frames a new connection numbers from one", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const first = rig.pool.channelFor(AGENT);

    // One connection, numbering from one, up to the point it dropped.
    for (const seq of BEFORE_DROP) first.emit(replayFrame(AGENT, seq));

    expect(rig.changes).toHaveLength(BEFORE_DROP.length);
    expect(rig.mergerOf(AGENT).watermark()).toBe(19);
    // The connection was healthy: nothing was held back as stale.
    expect(rig.mergerOf(AGENT).stats().late).toBe(0);

    // The connection drops, so the pool hands the next request a new instance.
    rig.pool.close(AGENT);

    await rig.sync(AGENT);
    const second = rig.pool.channelFor(AGENT);

    expect(second).not.toBe(first);

    const before = rig.changes.length;
    for (const seq of AFTER_RECONNECT) second.emit(replayFrame(AGENT, seq));

    const replayed = rig.changes.slice(before);

    // The engine re-sent a device advertisement on the new connection; it has to
    // reach the session, or the shell keeps a withdrawn answer forever.
    expect(replayed.some((change) => change.kind === "state.device")).toBe(true);
    expect(replayed).toHaveLength(AFTER_RECONNECT.length);
    // The numbers the replayed frames carry are the ones the ended connection
    // had already delivered, so the gate's own count names them as repeats of a
    // stream that never restarted. A boundary that is not announced is exactly
    // this: the gate has no way to tell "the same frame twice" from "the new
    // connection's first frame".
    expect(rig.mergerOf(AGENT).stats().duplicates).toBe(0);
    expect(rig.mergerOf(AGENT).stats().resetReason).toBe("reconnect-reset");
  });

  it("holds nothing back when the same channel instance is used again", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const only = rig.pool.channelFor(AGENT);

    only.emit(deviceFrame(AGENT, 1));

    expect(rig.changes).toHaveLength(1);

    // A second request for the same instance is not a connection boundary: the
    // numbering continues, and nothing may be withdrawn.
    await rig.sync(AGENT);

    expect(rig.pool.channelFor(AGENT)).toBe(only);
    expect(rig.mergerOf(AGENT).stats().resetReason).toBeNull();
    expect(rig.mergerOf(AGENT).watermark()).toBe(1);

    only.emit(deviceFrame(AGENT, 2));

    expect(rig.changes).toHaveLength(2);
  });

  it("leaves a neighbour agent's stream untouched while another reconnects", async () => {
    const rig = build();

    await rig.sync(AGENT);
    await rig.sync(OTHER);

    // The neighbour streams on its own numbering, also from one.
    for (const seq of Array.from({ length: 25 }, (_unused, index) => index + 1)) {
      rig.pool.channelFor(OTHER).emit(deviceFrame(OTHER, seq));
    }

    expect(rig.mergerOf(OTHER).watermark()).toBe(25);

    rig.pool.close(AGENT);
    await rig.sync(AGENT);

    // One agent's reconnect says nothing about the other's numbering: no reset,
    // no withdrawal, and the next frame still lands.
    expect(rig.mergerOf(OTHER).stats().resetReason).toBeNull();
    expect(rig.mergerOf(OTHER).watermark()).toBe(25);

    rig.pool.channelFor(OTHER).emit(deviceFrame(OTHER, 26));

    expect(rig.mergerOf(OTHER).watermark()).toBe(26);
    expect(rig.mergerOf(OTHER).stats().late).toBe(0);
    expect(rig.mergerOf(OTHER).stats().duplicates).toBe(0);
  });

  it("produces no change from a frame the ended connection still sends", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const first = rig.pool.channelFor(AGENT);

    first.emit(deviceFrame(AGENT, 18));

    rig.pool.close(AGENT);
    await rig.sync(AGENT);

    const before = rig.changes.length;

    // The socket is gone, but a queued callback could still fire: it may neither
    // revive the withdrawn answer nor count a second time.
    first.emit(deviceFrame(AGENT, 18));

    expect(rig.changes).toHaveLength(before);
    expect(first.subscriberCount()).toBe(0);
  });

  it("does not restart the numbering for a channel the pool never stored", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const first = rig.pool.channelFor(AGENT);

    first.emit(deviceFrame(AGENT, 1));

    expect(rig.mergerOf(AGENT).watermark()).toBe(1);

    // No reachable endpoint: the pool answers with a stand-in it does not store,
    // which is a moment rather than a new connection. Its numbering is the same
    // stream, so the gate must keep what it has.
    rig.pool.refuseEndpoints(true);

    await rig.sync(AGENT);

    expect(rig.mergerOf(AGENT).stats().resetReason).toBeNull();
    expect(rig.mergerOf(AGENT).watermark()).toBe(1);

    rig.pool.refuseEndpoints(false);

    // The real channel that follows continues the same numbering.
    rig.pool.channelFor(AGENT).emit(deviceFrame(AGENT, 2));

    expect(rig.mergerOf(AGENT).watermark()).toBe(1);
    expect(rig.changes).toHaveLength(1);
  });

  it("keeps a message that was still streaming when the connection dropped", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const first = rig.pool.channelFor(AGENT);

    first.emit(deltaFrame(AGENT, 1, "m-half", 1, "first "));

    rig.pool.close(AGENT);
    await rig.sync(AGENT);

    const second = rig.pool.channelFor(AGENT);
    const before = rig.changes.length;

    second.emit(deltaFrame(AGENT, 1, "m-half", 2, "second"));

    const arrived = rig.changes.slice(before);

    // The half-written message has to keep growing instead of disappearing and
    // starting over, so no `message.reset` may appear for it.
    expect(arrived.some((change) => change.kind === "message.reset")).toBe(false);

    const text = arrived
      .filter((change) => change.kind === "message.delta")
      .map((change) => (change.kind === "message.delta" ? change.text : ""))
      .join("");

    expect(text).toBe("second");
  });
});
