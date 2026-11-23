/**
 * The store is fed by the merger, through the one arrival the command service
 * already has.
 *
 * Why this is the case that matters
 *   The session wiring and the store both existed and were both tested, and no
 *   shipped caller fed either one: a panel could ask for a selector and the store
 *   would answer for an engine state nobody had ever ingested. That failure is
 *   invisible from either side alone -- the wiring has no idea who calls
 *   `onMergerChange`, and the command service has no idea anybody wanted it -- so
 *   the assertion here spans the two.
 *
 * Why the change is offered rather than subscribed
 *   One engine event is one change. A second subscription to the channel would
 *   apply every change twice, which is the failure this seam is shaped to avoid;
 *   the double below therefore records how many times the consumer was called for
 *   one event.
 */

import { createStats } from "@haruyuki/core";
import type {
  Channel,
  ChannelPool,
  EngineEventFrame,
  Endpoint,
  EventMerger,
  MergerChange,
} from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import { createCommandService, type CommandServiceEngine } from "../command-service.js";

const ENDPOINT: Endpoint = { url: "ws://127.0.0.1:45232", token: "token-1" };

/** One merged change, in the shape the event merger hands the command layer. */
function change(overrides: Partial<MergerChange> = {}): MergerChange {
  return {
    authorAgentId: "a1",
    runtimeAgentId: "a1",
    subagentId: null,
    conversationId: "c1",
    at: 1_700_000_000_000,
    kind: "message.complete",
    messageId: "m1",
    runId: null,
    textLength: 2,
    incomplete: false,
    ...overrides,
  } as MergerChange;
}

/** A channel that can push one engine event to its subscribers. */
function createChannel(): Channel & { emit(frame: EngineEventFrame): void } {
  const listeners = new Set<(frame: EngineEventFrame) => void>();

  return {
    agentId: "a1",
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
      listeners.clear();
    },
    emit(frame) {
      for (const listener of [...listeners]) listener(frame);
    },
  };
}

describe("the command service's merged-change seam", () => {
  it("offers every merged change to the store feed, once per event", async () => {
    const channel = createChannel();

    const pool: ChannelPool = {
      getChannel: () => channel,
      channels: () => [channel],
      closeChannel: () => channel.close(),
      closeAll: () => channel.close(),
    };

    const changes = [change(), change({ messageId: "m2", at: 1_700_000_000_001 })];
    const stats = createStats();

    const engine: CommandServiceEngine = {
      get endpoint() {
        return ENDPOINT;
      },
    };

    const ingested: MergerChange[] = [];

    const service = createCommandService({
      engine,
      channelPool: pool,
      onMergerChange: (merged) => {
        ingested.push(merged);
      },
      createMerger: () =>
        ({
          ingest: () => changes,
          subscribe: () => () => undefined,
          stats: () => stats.snapshot(),
          reset: () => undefined,
          watermark: () => null,
        }) satisfies EventMerger,
    });

    service.attach();

    channel.emit({ type: "message.complete", raw: {}, at: 1_700_000_000_000 } as EngineEventFrame);

    // Both changes of one event, in arrival order, and the event itself only
    // once: a consumer that received the batch twice would fold every change
    // twice, and a store that skipped one would describe an engine that never
    // existed.
    expect(ingested).toEqual(changes);

    await service.detach();
  });

  it("runs without the feed when this build has no store", async () => {
    const channel = createChannel();

    const pool: ChannelPool = {
      getChannel: () => channel,
      channels: () => [channel],
      closeChannel: () => channel.close(),
      closeAll: () => channel.close(),
    };

    const stats = createStats();
    const frames: string[] = [];

    const engine: CommandServiceEngine = {
      get endpoint() {
        return ENDPOINT;
      },
    };

    const service = createCommandService({
      engine,
      channelPool: pool,
      onContentChange: () => {
        frames.push("content");
      },
      createMerger: () =>
        ({
          ingest: () => [change()],
          subscribe: () => () => undefined,
          stats: () => stats.snapshot(),
          reset: () => undefined,
          watermark: () => null,
        }) satisfies EventMerger,
    });

    service.attach();

    // Absence is legal: a shell with no session store still assembles content.
    // A throw here would take the channel down for a consumer nobody installed.
    expect(() => {
      channel.emit({
        type: "message.complete",
        raw: {},
        at: 1_700_000_000_000,
      } as EngineEventFrame);
    }).not.toThrow();

    expect(frames).toEqual(["content"]);

    await service.detach();
  });
});
