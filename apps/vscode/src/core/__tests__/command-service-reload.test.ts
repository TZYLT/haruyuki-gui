/**
 * The child's reload gate, and the channel a subscription opens for its agent.
 *
 * Why these two cases live together
 *   They are the same promise from two ends: a page that subscribes to the reload
 *   advertisement is telling the child which runtime it shows, and the child may
 *   only run that runtime's reload while the advertisement says supported. A page
 *   whose subscription never opened the channel would never be told anything, and
 *   a gate that trusted the page instead of the advertisement would run a command
 *   the connection never promised.
 *
 * The gate is read at execution time, so every case here asserts on the channel
 * as much as on the reply: a refused reload must not reach `send` at all.
 */

import type {
  Channel,
  ChannelPool,
  CommandCall,
  CommandRequest,
  CommandResult,
  Endpoint,
  EngineEventFrame,
} from "@haruyuki/core";
import { createReloadCommand } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import { createCommandService, type CommandServiceEngine } from "../command-service.js";

const ENDPOINT: Endpoint = { url: "ws://127.0.0.1:45231", token: "token-1" };

/** One reload call, scoped to a binding. */
function reloadFor(agentId: string, conversationId: string): CommandCall {
  return createReloadCommand({ agent_id: agentId, conversation_id: conversationId });
}

/** A channel that records the requests it was asked to send. */
type FakeChannel = Channel & { readonly sent: CommandRequest[] };

/**
 * Build an idle channel for one agent.
 *
 * @param agentId the agent the channel belongs to
 * @returns the channel, with what it was asked to send
 */
function createFakeChannel(agentId: string): FakeChannel {
  const sent: CommandRequest[] = [];

  return {
    agentId,
    sent,
    async send(request: CommandRequest): Promise<CommandResult> {
      sent.push(request);

      return { ok: true, data: null, raw: null };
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
      // The gate tests never close a channel; detach closes through the pool.
    },
  };
}

/** A pool whose channels are made on demand, so the test can inspect them. */
type PoolRig = {
  readonly pool: ChannelPool;
  readonly channels: Map<string, FakeChannel>;
  /** Every agent the service asked a channel for, in order. */
  readonly requested: string[];
};

/** @returns the pool rig */
function createPoolRig(): PoolRig {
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

/** What one service-under-test owns. */
type Setup = {
  readonly service: ReturnType<typeof createCommandService>;
  readonly pool: PoolRig;
};

/**
 * Build a service over an injected pool and one advertisement answer.
 *
 * @param availability what the agent's runtime advertises
 * @param owner the agent the session files the conversation under, if any
 * @returns the service and its pool
 */
function setup(
  availability: "unknown" | "supported" | "unsupported" = "supported",
  owner: string | null = null,
): Setup {
  const pool = createPoolRig();

  const service = createCommandService({
    engine: { endpoint: ENDPOINT } as CommandServiceEngine,
    channelPool: pool.pool,
    reloadAvailabilityOf: () => availability,
    conversationAgentOf: () => owner,
  });

  service.attach();

  return { service, pool };
}

describe("the child's reload gate", () => {
  it("refuses a reload the runtime has not advertised yet", async () => {
    const { service, pool } = setup("unknown");

    const reply = await service.invoke(reloadFor("a1", "c1"));

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    // Nothing was sent: the gate answers before the command layer is asked.
    expect(pool.channels.get("a1")?.sent ?? []).toEqual([]);
  });

  it("refuses a reload the runtime says it does not offer", async () => {
    const { service } = setup("unsupported");

    const reply = await service.invoke(reloadFor("a1", "c1"));

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
  });

  it("runs a reload the current advertisement supports", async () => {
    const { service, pool } = setup("supported");

    const reply = await service.invoke(reloadFor("a1", "c1"));

    expect(reply).toMatchObject({ ok: true });
    expect(pool.channels.get("a1")?.sent).toHaveLength(1);
  });

  it("refuses a reload whose conversation the session files under another agent", async () => {
    const { service, pool } = setup("supported", "a2");

    const reply = await service.invoke(reloadFor("a1", "c1"));

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(pool.channels.get("a1")?.sent ?? []).toEqual([]);
  });

  it("does not gate the other commands that share the capability", async () => {
    const { service, pool } = setup("unsupported");

    // The gate is a rule about the reload action, not about the slash family: a
    // page must still be able to run every other command the layer accepts.
    const reply = await service.invoke({
      ...createReloadCommand({ agent_id: "a1", conversation_id: "c1" }),
      body: { command_id: "clear" },
    });

    expect(reply).toMatchObject({ ok: true });
    expect(pool.channels.get("a1")?.sent).toHaveLength(1);
  });
});

describe("the channel a subscription opens", () => {
  it("remembers an agent asked about before attach, then opens it", () => {
    const pool = createPoolRig();
    const service = createCommandService({
      engine: { endpoint: ENDPOINT } as CommandServiceEngine,
      channelPool: pool.pool,
      reloadAvailabilityOf: () => "unknown",
    });

    service.ensureAgent("a1");

    // No pool yet: the interest is remembered rather than lost, which is the
    // case a panel asking during startup hits.
    expect(pool.requested).toEqual([]);

    service.attach();

    expect(pool.requested).toContain("a1");
  });

  it("opens the agent again after a detach, because the page still shows it", async () => {
    const { service, pool } = setup("unknown");

    service.ensureAgent("a1");
    await service.detach();

    const before = pool.requested.filter((agentId) => agentId === "a1").length;

    service.attach();

    const after = pool.requested.filter((agentId) => agentId === "a1").length;

    expect(after).toBeGreaterThan(before);
  });

  it("routes a reload to the channel of the agent it names", async () => {
    const { service, pool } = setup("supported");

    await service.invoke(reloadFor("a1", "c1"));

    // The control channel carries the scope-less commands; the scoped call opens
    // the agent's own channel, which is where the advertisement comes from.
    expect(pool.requested).toContain("a1");
    expect(pool.channels.get("a1")?.sent[0]?.runtime).toEqual({
      agent_id: "a1",
      conversation_id: "c1",
    });
  });
});
