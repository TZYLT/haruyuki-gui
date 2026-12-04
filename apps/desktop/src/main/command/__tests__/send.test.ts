import { createStats } from "@haruyuki/core";
import type {
  Channel,
  ChannelPool,
  CommandRequest,
  CommandResult,
  Endpoint,
  Engine,
  EngineEventFrame,
  EngineState,
  EventMerger,
  EventMergerOptions,
  MergerChange,
} from "@haruyuki/core";
import type { Frame } from "@haruyuki/protocol";
import { describe, expect, it, vi } from "vitest";

import type { IpcMain } from "electron";

import { createCommandLifecycle, COMMAND_SEND_UNAVAILABLE } from "../lifecycle.js";
import { createCommandService, type CommandServiceEngine } from "../service.js";
import type { EngineHost } from "../../supervision/engine-host.js";

const ENDPOINT: Endpoint = { url: "ws://127.0.0.1:45231", token: "token-1" };

const REQUEST: CommandRequest = {
  capability: "slash.exec",
  body: { command: "deploy", args: "staging" },
  requestId: "req-7",
  runtime: { agent_id: "agent-a", conversation_id: "conv-a" },
};

/** A controllable engine facade, as the service reads it. */
function createEngineRig(initial: Endpoint | null = ENDPOINT): {
  engine: CommandServiceEngine;
  setEndpoint(next: Endpoint | null): void;
  emit(state: EngineState): void;
} {
  const listeners = new Set<(state: EngineState) => void>();
  let endpoint: Endpoint | null = initial;

  return {
    engine: {
      get endpoint() {
        return endpoint;
      },
      onState(callback) {
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
    },
    setEndpoint(next) {
      endpoint = next;
    },
    emit(state) {
      for (const listener of [...listeners]) listener(state);
    },
  };
}

/** One channel that records requests and answers from a scripted function. */
type FakeChannel = Channel & {
  readonly sent: CommandRequest[];
  answer(result: CommandResult | (() => Promise<CommandResult>)): void;
};

function createFakeChannel(agentId: string): FakeChannel {
  let next: CommandResult | (() => Promise<CommandResult>) = {
    ok: true,
    data: { output: "deployed" },
    raw: { request_id: "req-7", success: true, output: "deployed" },
  };
  const sent: CommandRequest[] = [];

  return {
    agentId,
    sent,
    answer(result) {
      next = result;
    },
    async send(request) {
      sent.push(request);
      return typeof next === "function" ? next() : next;
    },
    onEvent() {
      return () => undefined;
    },
    onDiagnostic() {
      return () => undefined;
    },
    capabilities() {
      return { state: "unknown" };
    },
    close() {
      // nothing to release
    },
  };
}

/** One promise a test can settle by hand. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, resolve: (value) => settle(value) };
}

/** A pool that builds one fake channel per agent, and can be replaced. */
function createPool(): {
  readonly pool: ChannelPool;
  readonly channels: Map<string, FakeChannel>;
  readonly requested: string[];
} {
  const channels = new Map<string, FakeChannel>();
  const requested: string[] = [];

  return {
    channels,
    requested,
    pool: {
      getChannel(agentId) {
        requested.push(agentId);

        let channel = channels.get(agentId);

        if (channel === undefined) {
          channel = createFakeChannel(agentId);
          channels.set(agentId, channel);
        }

        return channel;
      },
      channels() {
        return [...channels.values()];
      },
      closeChannel(agentId) {
        channels.delete(agentId);
      },
      closeAll() {
        channels.clear();
      },
    },
  };
}

/** A merger factory that never produces a change; these tests are the send path. */
function quietMerger(): { factory: (options: EventMergerOptions) => EventMerger } {
  const stats = createStats();

  return {
    factory: () =>
      ({
        ingest: (): readonly MergerChange[] => [],
        subscribe: () => () => undefined,
        stats: () => stats.snapshot(),
        reset: () => undefined,
        watermark: () => null,
      }) satisfies EventMerger,
  };
}

/** Build a ready service over a fresh pool, recording the sinks. */
function setup(): {
  readonly service: ReturnType<typeof createCommandService>;
  readonly engineRig: ReturnType<typeof createEngineRig>;
  readonly pools: ReturnType<typeof createPool>[];
  readonly frames: Frame[];
  readonly logs: string[];
} {
  const engineRig = createEngineRig();
  const pools: ReturnType<typeof createPool>[] = [];
  const frames: Frame[] = [];
  const logs: string[] = [];
  const merger = quietMerger();

  const service = createCommandService({
    engine: engineRig.engine,
    send: (frame) => {
      frames.push(frame);
    },
    log: (code) => {
      logs.push(code);
    },
    createPool: () => {
      const rig = createPool();
      pools.push(rig);
      return rig.pool;
    },
    createMerger: merger.factory,
  });

  return { service, engineRig, pools, frames, logs };
}

/** @param rig a service setup @returns the channel currently serving one agent */
function channelOf(rig: ReturnType<typeof setup>, agentId: string): FakeChannel {
  const pool = rig.pools[rig.pools.length - 1];
  const channel = pool?.channels.get(agentId);

  if (channel === undefined) throw new Error(`no channel for ${agentId}`);

  return channel;
}

describe("CommandService.send", () => {
  it("writes the caller's exact request on the agent channel and returns its result", async () => {
    const rig = setup();
    const result = await rig.service.send(REQUEST);

    expect(result).toMatchObject({ ok: true });
    expect(channelOf(rig, "agent-a").sent).toEqual([REQUEST]);
    // The control connection is opened eagerly at attach, but this request is not
    // written there: a mod command is only addressable on the agent's link.
    expect(rig.pools[0]?.channels.get("__control__")?.sent).toEqual([]);
  });

  it("keeps the caller's request id, body and scope byte for byte", async () => {
    const rig = setup();
    const request: CommandRequest = {
      ...REQUEST,
      requestId: "caller-chosen-1",
      timeoutMs: 3_000,
    };

    await rig.service.send(request);

    const sent = channelOf(rig, "agent-a").sent[0];

    expect(sent).toBe(request);
    expect(sent?.requestId).toBe("caller-chosen-1");
  });

  it("refuses a request with no agent scope, before any channel is opened", async () => {
    const rig = setup();
    const { runtime: _runtime, ...withoutRuntime } = REQUEST;
    const result = await rig.service.send(withoutRuntime);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_CONNECTED" } });
    expect(rig.pools[0]?.requested).toEqual(["__control__"]);
  });

  it("refuses a request with no request id instead of accepting an unattributable answer", async () => {
    const rig = setup();
    const channel = rig.pools[0]?.pool.getChannel("agent-a") as FakeChannel;
    const { requestId: _requestId, ...withoutRequestId } = REQUEST;

    const result = await rig.service.send(withoutRequestId);

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_CONNECTED" } });
    expect(channel.sent).toEqual([]);
  });

  it("refuses while no pool exists", async () => {
    const engineRig = createEngineRig(null);
    const merger = quietMerger();
    const service = createCommandService({
      engine: engineRig.engine,
      send: () => undefined,
      createPool: () => {
        throw new Error("must not build a pool before ready");
      },
      createMerger: merger.factory,
    });

    await expect(service.send(REQUEST)).resolves.toMatchObject({
      ok: false,
      error: { code: "NOT_CONNECTED" },
    });
  });

  it("refuses an answer whose connection was replaced while the request was out", async () => {
    const rig = setup();
    const channel = rig.pools[0]?.pool.getChannel("agent-a") as FakeChannel;
    const reply = deferred<CommandResult>();

    channel.answer(() => reply.promise);

    const pending = rig.service.send(REQUEST);

    // The engine goes away and a new host takes over: the answer now pending
    // belongs to a link this service no longer owns.
    rig.engineRig.emit("closed");
    rig.engineRig.emit("ready");

    reply.resolve({
      ok: true,
      data: { output: "late" },
      raw: { request_id: "req-7", success: true },
    });

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: "NOT_CONNECTED" },
    });
    expect(rig.logs).toContain("COMMAND_SEND_CONNECTION_MOVED");
  });

  it("classifies a throwing channel as SEND_FAILED and never as a refusal", async () => {
    const rig = setup();
    const channel = rig.pools[0]?.pool.getChannel("agent-a") as FakeChannel;

    channel.answer(() => Promise.reject(new Error("socket gone")));

    const result = await rig.service.send(REQUEST);

    expect(result).toMatchObject({ ok: false, error: { code: "SEND_FAILED" } });
  });

  it("refuses after dispose", async () => {
    const rig = setup();

    rig.service.dispose();

    await expect(rig.service.send(REQUEST)).resolves.toMatchObject({
      ok: false,
      error: { code: "NOT_CONNECTED" },
    });
  });
});

/** One host whose engine facts the lifecycle reads. */
function fakeHost(state: EngineState, appServerInfo: unknown): EngineHost {
  return {
    engine: {
      state,
      appServerInfo,
      endpoint: state === "ready" ? ENDPOINT : null,
      onState: () => () => undefined,
    } as unknown as Engine,
  } as unknown as EngineHost;
}

/** A registration-only IPC fake; no test here reaches an IPC call. */
function fakeIpc(): IpcMain {
  return {
    handle: vi.fn(),
    removeHandler: vi.fn(),
  } as unknown as IpcMain;
}

describe("CommandLifecycle mod surface", () => {
  it("answers a send before a host with one classified refusal", async () => {
    const lifecycle = createCommandLifecycle({ ipc: fakeIpc(), send: () => undefined });

    await expect(lifecycle.send(REQUEST)).resolves.toBe(COMMAND_SEND_UNAVAILABLE);

    lifecycle.dispose();
  });

  it("reads the engine facts of the host that is live now", () => {
    const lifecycle = createCommandLifecycle({ ipc: fakeIpc(), send: () => undefined });
    const first = { engineVersion: "1.0.0" };
    const second = { engineVersion: "2.0.0" };

    expect(lifecycle.engineFacts.ready()).toBe(false);
    expect(lifecycle.engineFacts.appServerInfo()).toBeNull();

    lifecycle.onHost(fakeHost("ready", first));

    expect(lifecycle.engineFacts.ready()).toBe(true);
    expect(lifecycle.engineFacts.appServerInfo()).toBe(first);

    lifecycle.onHost(fakeHost("failed", second));

    expect(lifecycle.engineFacts.ready()).toBe(false);
    expect(lifecycle.engineFacts.appServerInfo()).toBe(second);

    lifecycle.dispose();

    expect(lifecycle.engineFacts.ready()).toBe(false);
    expect(lifecycle.engineFacts.appServerInfo()).toBeNull();
  });

  it("forwards a send to the current service and refuses without a pool", async () => {
    const lifecycle = createCommandLifecycle({ ipc: fakeIpc(), send: () => undefined });

    // A host that is not ready keeps the service's pool unbuilt, so the send is
    // the service's own NOT_CONNECTED rather than the pre-host constant.
    lifecycle.onHost(fakeHost("spawning", null));

    await expect(lifecycle.send(REQUEST)).resolves.toMatchObject({
      ok: false,
      error: { code: "NOT_CONNECTED" },
    });

    lifecycle.dispose();
  });
});
