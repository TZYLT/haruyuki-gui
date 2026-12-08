import { describe, expect, it } from "vitest";

import { replyWireOf } from "./capability-names";
import { createChannel } from "./channel";
import { createFrameReader } from "./frame-reader";
import type { EngineEventFrame } from "./types";

function makeEntry(relativePath: string, size = 100) {
  return {
    relative_path: relativePath,
    is_system: relativePath.startsWith("system/"),
    description: null,
    content: "x".repeat(size),
    size,
    references: [],
    kind: "markdown",
    mime_type: "text/markdown",
  };
}

function makeFakeClock(initialMs = 1_000) {
  let now = initialMs;
  let nextTimerId = 1;
  const timers = new Map<number, { fireAt: number; cb: () => void }>();

  return {
    clock: {
      now: () => now,
      startTimer: (cb: () => void, delayMs: number) => {
        const id = nextTimerId++;
        timers.set(id, { fireAt: now + delayMs, cb });
        return id;
      },
      stopTimer: (timer: unknown) => {
        if (typeof timer === "number") {
          timers.delete(timer);
        }
      },
    },
    advanceBy(ms: number) {
      now += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.fireAt <= now) {
          timers.delete(id);
          entry.cb();
        }
      }
    },
  };
}

describe("chunked memory.list responses on EngineChannel", () => {
  const replyType = replyWireOf("memory.list") ?? "reply";

  it("accumulates intermediate done:false frames and resolves on done:true", async () => {
    const events: EngineEventFrame[] = [];
    const sentIds: string[] = [];
    const channel = createChannel({
      agentId: "agent-a",
      reader: createFrameReader(),
      knownEventTypes: new Set<string>(),
      write: (_request, requestId) => {
        if (requestId !== undefined) sentIds.push(requestId);
      },
    });
    channel.onEvent((frame) => events.push(frame));

    const promise = channel.send({
      capability: "memory.list",
      body: { agent_id: "agent-a", include_references: true },
    });
    const requestId = sentIds[0];
    expect(requestId).toBeDefined();

    const chunk1 = [
      makeEntry("system/a.md"),
      makeEntry("system/b.md"),
      makeEntry("system/c.md"),
      makeEntry("system/d.md"),
      makeEntry("system/e.md"),
    ];
    const chunk2 = [
      makeEntry("reference/r1.md"),
      makeEntry("reference/r2.md"),
      makeEntry("reference/r3.md"),
      makeEntry("reference/r4.md"),
      makeEntry("reference/r5.md"),
    ];
    const chunk3 = [makeEntry("reference/r6.md"), makeEntry("reference/r7.md")];

    channel.ingest(
      JSON.stringify({
        type: replyType,
        request_id: requestId,
        entries: chunk1,
        done: false,
        total: 12,
        success: true,
        memfs_enabled: true,
        memfs_initialized: true,
      }),
    );
    expect(channel.inFlightCount()).toBe(1);

    channel.ingest(
      JSON.stringify({
        type: replyType,
        request_id: requestId,
        entries: chunk2,
        done: false,
        total: 12,
        success: true,
        memfs_enabled: true,
        memfs_initialized: true,
      }),
    );
    expect(channel.inFlightCount()).toBe(1);

    channel.ingest(
      JSON.stringify({
        type: replyType,
        request_id: requestId,
        entries: chunk3,
        done: true,
        total: 12,
        success: true,
        memfs_enabled: true,
        memfs_initialized: true,
      }),
    );

    const result = await promise;
    expect(result.ok).toBe(true);
    if (result.ok) {
      const data = result.data as {
        entries: unknown[];
        total: number;
        done: boolean;
        memfs_enabled: boolean;
        memfs_initialized: boolean;
      };
      expect(data.done).toBe(true);
      expect(data.total).toBe(12);
      expect(data.entries).toHaveLength(12);
      expect(data.memfs_enabled).toBe(true);
      expect(data.memfs_initialized).toBe(true);
    }
    expect(channel.inFlightCount()).toBe(0);
    expect(events).toHaveLength(0);
    expect(channel.unknownEventCounts().size).toBe(0);
  });

  it("resolves immediately when the first frame already carries done:true", async () => {
    const sentIds: string[] = [];
    const channel = createChannel({
      agentId: "agent-a",
      reader: createFrameReader(),
      write: (_request, requestId) => {
        if (requestId !== undefined) sentIds.push(requestId);
      },
    });

    const promise = channel.send({
      capability: "memory.list",
      body: { agent_id: "agent-a" },
    });
    const requestId = sentIds[0];

    channel.ingest(
      JSON.stringify({
        type: replyType,
        request_id: requestId,
        entries: [makeEntry("system/only.md")],
        done: true,
        total: 1,
        success: true,
        memfs_enabled: true,
        memfs_initialized: true,
      }),
    );

    const result = await promise;
    expect(result.ok).toBe(true);
    if (result.ok) {
      const data = result.data as { entries: unknown[]; done: boolean; total: number };
      expect(data.done).toBe(true);
      expect(data.total).toBe(1);
      expect(data.entries).toHaveLength(1);
    }
    expect(channel.inFlightCount()).toBe(0);
  });

  it("rejects immediately when a chunk refuses after intermediate chunks", async () => {
    const sentIds: string[] = [];
    const channel = createChannel({
      agentId: "agent-a",
      reader: createFrameReader(),
      write: (_request, requestId) => {
        if (requestId !== undefined) sentIds.push(requestId);
      },
    });

    const promise = channel.send({
      capability: "memory.list",
      body: { agent_id: "agent-a" },
    });
    const requestId = sentIds[0];

    channel.ingest(
      JSON.stringify({
        type: replyType,
        request_id: requestId,
        entries: [makeEntry("system/a.md")],
        done: false,
        total: 2,
        success: true,
      }),
    );
    expect(channel.inFlightCount()).toBe(1);

    channel.ingest(
      JSON.stringify({
        type: replyType,
        request_id: requestId,
        success: false,
        error: "EACCES",
      }),
    );

    const result = await promise;
    expect(result).toMatchObject({ ok: false, error: { code: "REJECTED" } });
    expect(channel.inFlightCount()).toBe(0);
  });

  it("times out if done:true never arrives after an intermediate chunk", async () => {
    const fakeClock = makeFakeClock();
    const sentIds: string[] = [];
    const channel = createChannel({
      agentId: "agent-a",
      reader: createFrameReader(),
      clock: fakeClock.clock,
      write: (_request, requestId) => {
        if (requestId !== undefined) sentIds.push(requestId);
      },
    });

    const promise = channel.send({
      capability: "memory.list",
      body: { agent_id: "agent-a" },
      timeoutMs: 1_000,
    });
    const requestId = sentIds[0];

    channel.ingest(
      JSON.stringify({
        type: replyType,
        request_id: requestId,
        entries: [makeEntry("system/a.md")],
        done: false,
        total: 6,
        success: true,
      }),
    );
    expect(channel.inFlightCount()).toBe(1);

    fakeClock.advanceBy(1_000);
    const result = await promise;
    expect(result).toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
    expect(channel.inFlightCount()).toBe(0);
  });
});
