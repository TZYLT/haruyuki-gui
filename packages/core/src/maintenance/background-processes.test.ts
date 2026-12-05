/**
 * The background-process projection and its two actions.
 *
 * The first half pins the projection: the engine reports four kinds of process in
 * one array, each with different fields, and a row this build cannot read refuses
 * the whole list rather than being dropped or labelled by guesswork. The recorded
 * corpus in `fixtures/` carries only empty arrays, so the non-empty shapes below
 * follow the engine's own protocol declaration rather than a recording; the empty
 * case is the recorded one.
 *
 * The second half pins the wait: a device status is a pushed frame, so the read
 * has to force a replay, ignore frames that belong to no request it made, and
 * report an unanswered replay as unknown instead of as an empty list.
 *
 * The third half pins the stop: only the engine's own echo may be reported as
 * stopped, a refusal this layer produced must never look like a request that may
 * have landed, and the confirmation comes before anything is sent.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "../command/types.js";
import type { RuntimeScope } from "../engine/client/types.js";
import type { MergerChange } from "../merge/types.js";
import {
  BACKGROUND_MAX_ROWS,
  BACKGROUND_SETTLE_MS,
  decodeBackgroundProcesses,
  readBackgroundProcesses,
  stopBackgroundProcess,
  type BackgroundProcessRow,
} from "./background-processes.js";

const SCOPE: RuntimeScope = { agent_id: "agent-ada", conversation_id: "conv-1" };

const OTHER_SCOPE: RuntimeScope = { agent_id: "agent-bob", conversation_id: "conv-2" };

/** The common fields every change carries. */
function base(at: number): Omit<MergerChange, "kind"> {
  return {
    authorAgentId: "agent-ada",
    runtimeAgentId: "agent-ada",
    subagentId: null,
    conversationId: "conv-1",
    at,
  };
}

/** One device status frame for a scope, with the list the caller states. */
function device(
  backgroundProcesses: unknown,
  scope: RuntimeScope = SCOPE,
  at = 1_700_000_000_000,
): MergerChange {
  return {
    ...base(at),
    kind: "state.device",
    value: {
      type: "update_device_status",
      runtime: { agent_id: scope.agent_id, conversation_id: scope.conversation_id },
      device_status: { is_online: true, background_processes: backgroundProcesses },
    },
  } as MergerChange;
}

/** The query every case in this suite makes. */
const QUERY = { scope: SCOPE, generation: 4 } as const;

describe("decodeBackgroundProcesses", () => {
  it("reads the recorded empty list as a reading, not as a failure", () => {
    const reading = decodeBackgroundProcesses(device([]), QUERY);

    expect(reading).toEqual({
      outcome: "authoritative",
      generation: 4,
      eventSeq: null,
      scope: SCOPE,
      rows: [],
    });
  });

  it("projects one row of each kind, keeping the engine's order", () => {
    const reading = decodeBackgroundProcesses(
      device([
        {
          process_id: "bash-1",
          kind: "bash",
          command: "pnpm test",
          started_at_ms: 1_700_000_000_000,
          status: "running",
          exit_code: null,
        },
        {
          process_id: "monitor-1",
          kind: "monitor",
          description: "watch the build",
          source: "command",
          started_at_ms: 1_700_000_000_100,
          status: "running",
          persistent: true,
        },
        {
          process_id: "workflow-1",
          kind: "workflow",
          description: "release audit",
          started_at_ms: 1_700_000_000_200,
          status: "running",
          progress: {
            agents_total: 4,
            agents_done: 1,
            agents_failed: 0,
            agents_running: 3,
            total_tokens: 900,
          },
        },
        {
          process_id: "task-1",
          kind: "agent_task",
          task_type: "explore",
          description: "map the call graph",
          started_at_ms: 1_700_000_000_300,
          status: "running",
          subagent_id: "sub-1",
        },
      ]),
      QUERY,
    );

    expect(reading.outcome).toBe("authoritative");

    if (reading.outcome !== "authoritative") return;

    expect(reading.rows.map((row) => row.processId)).toEqual([
      "bash-1",
      "monitor-1",
      "workflow-1",
      "task-1",
    ]);
    expect(reading.rows[0]?.ending).toEqual({
      kind: "shell-command",
      command: "pnpm test",
      exitCode: null,
    });
    expect(reading.rows[1]?.ending).toEqual({
      kind: "monitor",
      description: "watch the build",
      source: "command",
      persistent: true,
    });
    expect(reading.rows[2]?.ending).toEqual({
      kind: "workflow",
      description: "release audit",
      progress: {
        agentsTotal: 4,
        agentsDone: 1,
        agentsFailed: 0,
        agentsRunning: 3,
        totalTokens: 900,
      },
    });
    expect(reading.rows[3]?.ending).toEqual({
      kind: "agent-task",
      taskType: "explore",
      description: "map the call graph",
      subagentId: "sub-1",
      error: null,
    });
  });

  it("keeps an unreported start time and an unreported progress block apart from zero", () => {
    const reading = decodeBackgroundProcesses(
      device([
        {
          process_id: "bash-1",
          kind: "bash",
          command: "sleep 1",
          started_at_ms: null,
          status: "running",
          exit_code: null,
        },
        {
          process_id: "workflow-1",
          kind: "workflow",
          description: "release audit",
          started_at_ms: 12,
          status: "running",
        },
      ]),
      QUERY,
    );

    expect(reading.outcome).toBe("authoritative");

    if (reading.outcome !== "authoritative") return;

    expect(reading.rows[0]?.startedAtMs).toBeNull();
    expect(reading.rows[1]?.ending).toMatchObject({ kind: "workflow", progress: null });
  });

  it("carries a task's own failure text", () => {
    const reading = decodeBackgroundProcesses(
      device([
        {
          process_id: "task-1",
          kind: "agent_task",
          task_type: "explore",
          description: "map the call graph",
          started_at_ms: 12,
          status: "running",
          subagent_id: null,
          error: "the provider refused the call",
        },
      ]),
      QUERY,
    );

    expect(reading.outcome).toBe("authoritative");

    if (reading.outcome !== "authoritative") return;

    expect(reading.rows[0]?.ending).toMatchObject({ error: "the provider refused the call" });
  });

  it("refuses a frame that names another conversation", () => {
    const reading = decodeBackgroundProcesses(device([], OTHER_SCOPE), QUERY);

    expect(reading).toMatchObject({
      outcome: "rejected",
      problem: "scope-mismatch",
      observedScope: OTHER_SCOPE,
    });
  });

  it("refuses a frame that names no scope rather than using the merger's default", () => {
    const change = {
      ...base(1),
      kind: "state.device",
      value: { device_status: { background_processes: [] } },
    } as MergerChange;

    expect(decodeBackgroundProcesses(change, QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "no-scope",
    });
  });

  it("refuses another change kind", () => {
    const change = { ...base(1), kind: "state.loop", value: {} } as MergerChange;

    expect(decodeBackgroundProcesses(change, QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "not-a-device-change",
    });
  });

  it("refuses an unusable query", () => {
    expect(decodeBackgroundProcesses(device([]), { scope: SCOPE, generation: -1 })).toMatchObject({
      outcome: "rejected",
      problem: "invalid-query",
    });
  });

  it("keeps a missing list apart from an empty one", () => {
    const change = {
      ...base(1),
      kind: "state.device",
      value: {
        runtime: { agent_id: SCOPE.agent_id, conversation_id: SCOPE.conversation_id },
        device_status: {},
      },
    } as MergerChange;

    expect(decodeBackgroundProcesses(change, QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "missing-list",
    });
  });

  it("refuses a list that is not an array", () => {
    expect(decodeBackgroundProcesses(device({}), QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "unreadable-list",
    });
  });

  it("refuses a list longer than one reading may carry instead of cutting it", () => {
    const rows = Array.from({ length: BACKGROUND_MAX_ROWS + 1 }, (_unused, index) => ({
      process_id: `bash-${index}`,
      kind: "bash",
      command: "sleep 1",
      started_at_ms: 1,
      status: "running",
      exit_code: null,
    }));

    expect(decodeBackgroundProcesses(device(rows), QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "oversized-list",
    });
  });

  it("refuses the whole list when one row is a shape this build cannot read", () => {
    const rows = [
      { process_id: "bash-1", kind: "bash", command: "sleep 1", status: "running" },
      { process_id: "future-1", kind: "hologram", status: "running" },
    ];

    expect(decodeBackgroundProcesses(device(rows), QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "unreadable-row",
    });
  });

  it("refuses two rows that name one process", () => {
    const rows = [
      { process_id: "bash-1", kind: "bash", command: "sleep 1", status: "running" },
      { process_id: "bash-1", kind: "bash", command: "sleep 2", status: "running" },
    ];

    expect(decodeBackgroundProcesses(device(rows), QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "duplicate-process",
    });
  });

  it("never throws on a hostile payload", () => {
    const hostile = {
      ...base(1),
      kind: "state.device",
      value: {
        get runtime(): never {
          throw new Error("boom");
        },
      },
    } as MergerChange;

    expect(() => decodeBackgroundProcesses(hostile, QUERY)).not.toThrow();
    expect(decodeBackgroundProcesses(hostile, QUERY)).toMatchObject({
      outcome: "rejected",
      problem: "unreadable",
    });
  });
});

/** A change stream a case pushes frames through. */
function streamOf() {
  const listeners = new Set<(change: MergerChange) => void>();

  return {
    changes: {
      subscribe(callback: (change: MergerChange) => void): () => void {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    push(change: MergerChange): void {
      for (const listener of listeners) listener(change);
    },
    size(): number {
      return listeners.size;
    },
  };
}

/** Timers a case fires by hand. */
function timersOf() {
  const pending = new Map<number, () => void>();
  let next = 1;

  return {
    timers: {
      setTimeout(callback: () => void, _ms: number): unknown {
        const id = next++;

        pending.set(id, callback);

        return id;
      },
      clearTimeout(handle: unknown): void {
        pending.delete(handle as number);
      },
    },
    fire(): void {
      const callbacks = [...pending.values()];

      pending.clear();

      for (const callback of callbacks) callback();
    },
    pending(): number {
      return pending.size;
    },
  };
}

const ANSWERED: CommandReply = { ok: true, completion: "answered", data: undefined };

describe("readBackgroundProcesses", () => {
  it("settles on the replay that matches the scope", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const running = readBackgroundProcesses(
      { changes: stream.changes, send: () => Promise.resolve(ANSWERED), timers: timers.timers },
      QUERY,
    );

    await Promise.resolve();
    stream.push(device([]));

    await expect(running).resolves.toMatchObject({ kind: "read" });
    expect(stream.size()).toBe(0);
    expect(timers.pending()).toBe(0);
  });

  it("accepts a replay that arrives ahead of the sync reply", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const running = readBackgroundProcesses(
      {
        changes: stream.changes,
        send: () => {
          // The engine emits the forced replay before the reply it belongs to.
          stream.push(device([]));

          return Promise.resolve(ANSWERED);
        },
        timers: timers.timers,
      },
      QUERY,
    );

    await expect(running).resolves.toMatchObject({ kind: "read" });
    expect(timers.pending()).toBe(0);
  });

  it("ignores a frame that arrives after the read settled", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const running = readBackgroundProcesses(
      { changes: stream.changes, send: () => Promise.resolve(ANSWERED), timers: timers.timers },
      QUERY,
    );

    await Promise.resolve();
    stream.push(device([]));
    await running;
    expect(() => stream.push(device([]))).not.toThrow();
    expect(stream.size()).toBe(0);
  });

  it("ignores a frame about another conversation", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const running = readBackgroundProcesses(
      { changes: stream.changes, send: () => Promise.resolve(ANSWERED), timers: timers.timers },
      QUERY,
    );

    await Promise.resolve();
    stream.push(device([], OTHER_SCOPE));
    timers.fire();

    await expect(running).resolves.toEqual({ kind: "unknown" });
  });

  it("reports an unanswered replay as unknown, not as an empty list", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const running = readBackgroundProcesses(
      { changes: stream.changes, send: () => Promise.resolve(ANSWERED), timers: timers.timers },
      QUERY,
    );

    await Promise.resolve();
    timers.fire();

    await expect(running).resolves.toEqual({ kind: "unknown" });
  });

  it("reports a frame for this scope that does not decode", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const running = readBackgroundProcesses(
      { changes: stream.changes, send: () => Promise.resolve(ANSWERED), timers: timers.timers },
      QUERY,
    );

    await Promise.resolve();
    stream.push(device({}));

    await expect(running).resolves.toEqual({ kind: "rejected", problem: "unreadable-list" });
  });

  it("reports the request's own refusal without waiting", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const running = readBackgroundProcesses(
      {
        changes: stream.changes,
        send: () =>
          Promise.resolve({
            ok: false,
            code: "COMMAND_CHANNEL_UNAVAILABLE",
            detail: "no channel",
          } as CommandReply),
        timers: timers.timers,
      },
      QUERY,
    );

    await expect(running).resolves.toEqual({
      kind: "refused",
      code: "COMMAND_CHANNEL_UNAVAILABLE",
      detail: "no channel",
      engineText: null,
    });
    expect(stream.size()).toBe(0);
  });

  it("asks nothing when the connection moved first", async () => {
    const stream = streamOf();
    const timers = timersOf();
    const send = vi.fn(() => Promise.resolve(ANSWERED));

    const running = readBackgroundProcesses(
      {
        changes: stream.changes,
        send,
        timers: timers.timers,
        currentGeneration: () => 5,
      },
      QUERY,
    );

    await expect(running).resolves.toEqual({ kind: "stale" });
    expect(send).not.toHaveBeenCalled();
  });

  it("waits one settle window", () => {
    expect(BACKGROUND_SETTLE_MS).toBe(1_000);
  });
});

/** One row a stop case starts from. */
const ROW: BackgroundProcessRow = {
  processId: "monitor-1",
  status: "running",
  startedAtMs: 1,
  ending: {
    kind: "monitor",
    description: "watch the build",
    source: "command",
    persistent: true,
  },
};

describe("stopBackgroundProcess", () => {
  it("asks the host before it sends anything", async () => {
    const invoke = vi.fn(() => Promise.resolve(ANSWERED));
    const confirm = vi.fn(() => Promise.resolve(false));

    const outcome = await stopBackgroundProcess(
      { invoke, confirm },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({ kind: "unconfirmed" });
    expect(invoke).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledWith({
      agentId: "agent-ada",
      conversationId: "conv-1",
      processId: "monitor-1",
      ending: ROW.ending,
    });
  });

  it("sends the process id under the scope and reports only the engine's echo as stopped", async () => {
    const invoke = vi.fn(() =>
      Promise.resolve({
        ok: true,
        completion: "answered",
        data: { process_id: "monitor-1", stopped: true, runtime: SCOPE },
      } as CommandReply),
    );

    const outcome = await stopBackgroundProcess(
      { invoke, confirm: () => Promise.resolve(true) },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({ kind: "stopped", processId: "monitor-1" });
    expect(invoke).toHaveBeenCalledWith({
      capability: "queue.stopMonitor",
      body: { process_id: "monitor-1" },
      runtime: SCOPE,
    });
  });

  it("keeps the engine's own words when it says the process was not stopped", async () => {
    const outcome = await stopBackgroundProcess(
      {
        invoke: () =>
          Promise.resolve({
            ok: true,
            completion: "answered",
            data: { process_id: "monitor-1", stopped: false },
          } as CommandReply),
        confirm: () => Promise.resolve(true),
      },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({
      kind: "not-stopped",
      processId: "monitor-1",
      engineText: null,
      sent: true,
    });
  });

  it("carries the engine's refusal text untouched", async () => {
    const outcome = await stopBackgroundProcess(
      {
        invoke: () =>
          Promise.resolve({
            ok: false,
            code: "REJECTED",
            detail: "the engine refused request r-1: Monitor does not belong to this conversation",
            engineText: "Monitor does not belong to this conversation",
          } as CommandReply),
        confirm: () => Promise.resolve(true),
      },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({
      kind: "refused",
      code: "REJECTED",
      detail: "the engine refused request r-1: Monitor does not belong to this conversation",
      engineText: "Monitor does not belong to this conversation",
      sent: true,
    });
  });

  it("reports a refusal this layer produced as unsent", async () => {
    const outcome = await stopBackgroundProcess(
      {
        invoke: () =>
          Promise.resolve({
            ok: false,
            code: "COMMAND_SCOPE_REQUIRED",
            detail: "the capability needs a runtime scope",
          } as CommandReply),
        confirm: () => Promise.resolve(true),
      },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toMatchObject({ kind: "refused", sent: false });
  });

  it("reports a lost answer as unknown because the stop may have landed", async () => {
    const outcome = await stopBackgroundProcess(
      {
        invoke: () =>
          Promise.resolve({ ok: false, code: "TIMEOUT", detail: "no answer" } as CommandReply),
        confirm: () => Promise.resolve(true),
      },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({ kind: "unknown", processId: "monitor-1", sent: true });
  });

  it("never reports an accepted-only receipt as stopped", async () => {
    const outcome = await stopBackgroundProcess(
      {
        invoke: () => Promise.resolve({ ok: true, completion: "accepted" } as CommandReply),
        confirm: () => Promise.resolve(true),
      },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({ kind: "unknown", processId: "monitor-1", sent: true });
  });

  it("reports an unreadable answer as unknown", async () => {
    const outcome = await stopBackgroundProcess(
      {
        invoke: () =>
          Promise.resolve({
            ok: true,
            completion: "answered",
            data: { process_id: "monitor-1" },
          } as CommandReply),
        confirm: () => Promise.resolve(true),
      },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({ kind: "unknown", processId: "monitor-1", sent: true });
  });

  it("does not treat another process's echo as this stop's receipt", async () => {
    const outcome = await stopBackgroundProcess(
      {
        invoke: () =>
          Promise.resolve({
            ok: true,
            completion: "answered",
            data: { process_id: "monitor-2", stopped: true },
          } as CommandReply),
        confirm: () => Promise.resolve(true),
      },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({ kind: "unknown", processId: "monitor-1", sent: true });
  });

  it("asks nothing when the connection moved first", async () => {
    const confirm = vi.fn(() => Promise.resolve(true));
    const invoke = vi.fn(() => Promise.resolve(ANSWERED));

    const outcome = await stopBackgroundProcess(
      { invoke, confirm, currentGeneration: () => 5 },
      { scope: SCOPE, generation: 4, row: ROW },
    );

    expect(outcome).toEqual({ kind: "stale" });
    expect(confirm).not.toHaveBeenCalled();
  });
});
