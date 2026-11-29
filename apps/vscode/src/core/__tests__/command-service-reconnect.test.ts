import { createEventMerger } from "@haruyuki/core";
import type {
  Channel,
  ChannelPool,
  Endpoint,
  EngineEventFrame,
  EventMerger,
  MergerChange,
} from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import { createCommandService } from "../command-service.js";

const ENDPOINT: Endpoint = { url: "ws://127.0.0.1:45234", token: "token-reconnect" };
const AGENT = "agent-a";
const OTHER = "agent-b";
const CONVERSATION = "local-conv-1";

/**
 * One engine frame in the shape the channel hands the service.
 *
 * The envelope is the part that matters: a real stream carries `event_seq`, and
 * a reconnect starts the numbering over. `idempotency_key` is distinct on every
 * frame, so a dropped frame can only be blamed on the sequence gate.
 */
function frameOf(
  agentId: string,
  seq: number,
  type: string,
  raw: Record<string, unknown>,
): EngineEventFrame {
  const runtime = { agent_id: agentId, conversation_id: CONVERSATION };
  const idempotencyKey = `key-${agentId}-${String(seq)}`;

  return {
    type,
    raw: { type, runtime, event_seq: seq, idempotency_key: idempotencyKey, ...raw },
    at: seq,
    envelope: { runtime, event_seq: seq, idempotency_key: idempotencyKey },
  };
}

/** A device advertisement, the frame a reconnect re-sends first. */
function deviceFrame(agentId: string, seq: number): EngineEventFrame {
  return frameOf(agentId, seq, "update_device_status", {
    device_status: { supported_commands: ["reload", "clear", "compact"] },
  });
}

/** A lifecycle frame, so the replay is the mix a real stream carries. */
function loopFrame(agentId: string, seq: number): EngineEventFrame {
  return frameOf(agentId, seq, "update_loop_status", { status: "idle" });
}

/** A queue frame. */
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

/** The replay on every connection: device, loop, queue and worker frames. */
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

/** The frames a live connection delivered before it dropped: numbering from one. */
const BEFORE_DROP = Array.from({ length: 19 }, (_unused, index) => index + 1);

/** The numbers a reconnected connection starts over from. */
const AFTER_RECONNECT = Array.from({ length: 16 }, (_unused, index) => index + 1);

/** A channel that records sends, can push one event, and knows when it closed. */
type TestChannel = Channel & {
  emit(frame: EngineEventFrame): void;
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

/** A pool that replaces a closed channel the way the real one does. */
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

interface Rig {
  readonly pool: ReturnType<typeof createPoolRig>;
  readonly changes: MergerChange[];
  readonly service: ReturnType<typeof createCommandService>;
  sync(agentId: string): Promise<unknown>;
  mergerOf(agentId: string): EventMerger;
}

function build(): Rig {
  const pool = createPoolRig();
  const changes: MergerChange[] = [];
  const mergers = new Map<string, EventMerger>();

  const service = createCommandService({
    engine: {
      get endpoint() {
        return ENDPOINT;
      },
    },
    // An injected pool: the real one would dial a socket this test has no server
    // for, and the reconnect being constructed here is the one under test.
    channelPool: pool.pool,
    createMerger: (options) => {
      // The real merger: the defect lives in what it does with a second
      // connection's numbering, so a stand-in would prove nothing.
      const merger = createEventMerger(options);
      mergers.set(options.agentId, merger);

      return merger;
    },
    onMergerChange: (change) => {
      changes.push(change);
    },
    log: () => undefined,
  });

  service.attach();

  return {
    pool,
    changes,
    service,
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

describe("a reconnected agent's stream", () => {
  it("delivers the replayed frames a new connection numbers from one", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const first = rig.pool.channelFor(AGENT);

    for (const seq of BEFORE_DROP) first.emit(replayFrame(AGENT, seq));

    expect(rig.changes).toHaveLength(BEFORE_DROP.length);
    expect(rig.mergerOf(AGENT).watermark()).toBe(19);

    rig.pool.close(AGENT);

    await rig.sync(AGENT);
    const second = rig.pool.channelFor(AGENT);

    expect(second).not.toBe(first);

    const before = rig.changes.length;
    for (const seq of AFTER_RECONNECT) second.emit(replayFrame(AGENT, seq));

    const replayed = rig.changes.slice(before);

    // The engine re-sent a device advertisement on the new connection; without
    // it reaching the session the sidebar keeps a withdrawn answer forever.
    expect(replayed.some((change) => change.kind === "state.device")).toBe(true);
    expect(replayed).toHaveLength(AFTER_RECONNECT.length);
    expect(rig.mergerOf(AGENT).stats().duplicates).toBe(0);
    expect(rig.mergerOf(AGENT).stats().resetReason).toBe("reconnect-reset");
  });

  it("holds nothing back when the same channel instance is used again", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const only = rig.pool.channelFor(AGENT);

    only.emit(deviceFrame(AGENT, 1));

    expect(rig.changes).toHaveLength(1);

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

    for (const seq of Array.from({ length: 25 }, (_unused, index) => index + 1)) {
      rig.pool.channelFor(OTHER).emit(deviceFrame(OTHER, seq));
    }

    expect(rig.mergerOf(OTHER).watermark()).toBe(25);

    rig.pool.close(AGENT);
    await rig.sync(AGENT);

    expect(rig.mergerOf(OTHER).stats().resetReason).toBeNull();
    expect(rig.mergerOf(OTHER).watermark()).toBe(25);

    rig.pool.channelFor(OTHER).emit(deviceFrame(OTHER, 26));

    expect(rig.mergerOf(OTHER).watermark()).toBe(26);
    expect(rig.mergerOf(OTHER).stats().duplicates).toBe(0);
  });

  it("produces no change from a frame the ended connection still sends", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const first = rig.pool.channelFor(AGENT);

    first.emit(deviceFrame(AGENT, 1));

    rig.pool.close(AGENT);
    await rig.sync(AGENT);

    const before = rig.changes.length;

    // The socket is gone, but a queued callback could still fire: it may neither
    // revive the withdrawn answer nor count a second time.
    first.emit(deviceFrame(AGENT, 1));

    expect(rig.changes).toHaveLength(before);
    expect(first.subscriberCount()).toBe(0);
  });

  it("does not restart the numbering for a channel the pool never stored", async () => {
    const rig = build();

    await rig.sync(AGENT);
    const first = rig.pool.channelFor(AGENT);

    first.emit(deviceFrame(AGENT, 1));

    expect(rig.mergerOf(AGENT).watermark()).toBe(1);

    rig.pool.refuseEndpoints(true);

    await rig.sync(AGENT);

    expect(rig.mergerOf(AGENT).stats().resetReason).toBeNull();
    expect(rig.mergerOf(AGENT).watermark()).toBe(1);

    rig.pool.refuseEndpoints(false);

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

    // The half-written message keeps growing instead of disappearing and
    // starting over, so no `message.reset` may appear for it.
    expect(arrived.some((change) => change.kind === "message.reset")).toBe(false);

    const text = arrived
      .filter((change) => change.kind === "message.delta")
      .map((change) => (change.kind === "message.delta" ? change.text : ""))
      .join("");

    expect(text).toBe("second");
  });
});
