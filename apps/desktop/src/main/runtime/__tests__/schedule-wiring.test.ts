/**
 * The desktop's composition of the shared scheduled-task action.
 *
 * The route test drives a fake action; this file pins the seam the action does
 * not own: which capability each operation becomes, that the agent reaches the
 * body rather than a runtime scope, that a command-layer failure keeps its
 * classification, and that the one command with no shared action (`deleteAll`)
 * is sent under the verified agent and decoded. The command invoker is a fake,
 * so no Electron process, no engine and no real dispatcher is involved.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  SCHEDULE_RUN_IPC_CHANNEL,
  type ScheduleClaimRegistry,
  type ScheduleIpcMain,
  type ScheduleIpcReply,
  type ScheduleSenderLedger,
} from "../schedule-ipc.js";
import { registerScheduleWiring } from "../schedule-wiring.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** One claim a pane presents. */
const CLAIM = {
  token: "claim-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
} as const;

/** The event a renderer's invoke delivers; only its sender is read. */
const EVENT = { sender: { id: 7 } };

/** One task record as the wire answers it, complete enough for the decoder. */
const WIRE_TASK = {
  id: "task-1",
  agent_id: PANE.agentId,
  conversation_id: PANE.conversationId,
  name: "morning check",
  description: "",
  cron: "0 9 * * *",
  timezone: "UTC",
  recurring: true,
  prompt: "check",
  status: "active",
  created_at: "2026-01-01T00:00:00.000Z",
  expires_at: null,
  last_fired_at: null,
  fire_count: 0,
  cancel_reason: null,
  jitter_offset_ms: 0,
  last_run_at: null,
  last_run_outcome: null,
  last_run_reason: null,
  last_run_error: null,
  last_missed_at: null,
  missed_count: 0,
  failed_count: 0,
  scheduled_for: null,
  fired_at: null,
  missed_at: null,
  next_run_at: null,
};

/** One run-log page as the wire answers it. */
const WIRE_RUN_PAGE = {
  entries: [],
  total: 0,
  offset: 0,
  limit: 20,
  hasMore: false,
  nextOffset: null,
};

/** A fake `ipcMain` recording the handlers it was given. */
function ipcOf(): {
  ipc: ScheduleIpcMain;
  handlers: Map<string, (event: unknown, raw?: unknown) => unknown>;
} {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => unknown>();

  return {
    handlers,
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
  };
}

/** One command reply carrying data. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/**
 * Build the wiring over a fake command invoker.
 *
 * @param reply what the invoker resolves, or the error it throws
 * @returns the handlers, the recorded calls, the disposer and a sender
 */
function harnessOf(reply: CommandReply | Error = answered({ tasks: [] })) {
  const { ipc, handlers } = ipcOf();
  const calls: CommandCall[] = [];
  const invoke = vi.fn(async (call: CommandCall) => {
    calls.push(call);

    if (reply instanceof Error) throw reply;

    return reply;
  });
  const bindings: ScheduleClaimRegistry = { resolve: () => PANE };
  const ledger: ScheduleSenderLedger = { keyOf: () => "sender-1", generationOf: () => 1 };
  const dispose = registerScheduleWiring(ipc, { invoke }, bindings, ledger);

  return {
    handlers,
    calls,
    dispose,
    async send(payload: unknown): Promise<ScheduleIpcReply> {
      const handler = handlers.get(SCHEDULE_RUN_IPC_CHANNEL);

      if (handler === undefined) throw new Error("the schedule channel was not registered");

      return (await handler(EVENT, payload)) as ScheduleIpcReply;
    },
  };
}

describe("registerScheduleWiring", () => {
  it("registers the route on the shared channel and removes it on dispose", () => {
    const harness = harnessOf();

    expect(harness.handlers.has(SCHEDULE_RUN_IPC_CHANNEL)).toBe(true);

    harness.dispose();
    harness.dispose();

    expect(harness.handlers.has(SCHEDULE_RUN_IPC_CHANNEL)).toBe(false);
  });

  it("sends a listing as the schedule.list capability with the verified agent in the body", async () => {
    const harness = harnessOf(answered({ tasks: [] }));

    const reply = await harness.send({ operation: "list", claim: CLAIM });

    expect(reply).toEqual({ ok: true, operation: "list", reading: { tasks: [] } });
    expect(harness.calls).toEqual([
      { capability: "schedule.list", body: { agent_id: PANE.agentId } },
    ]);
  });

  it("reads a run history as schedule.runs after the ownership read", async () => {
    const { ipc, handlers } = ipcOf();
    const calls: CommandCall[] = [];
    const invoke = vi.fn(async (call: CommandCall) => {
      calls.push(call);

      return call.capability === "schedule.get"
        ? answered({ found: true, task: WIRE_TASK })
        : answered({ success: true, page: WIRE_RUN_PAGE });
    });

    registerScheduleWiring(
      ipc,
      { invoke },
      { resolve: () => PANE },
      { keyOf: () => "sender-1", generationOf: () => 1 },
    );

    const handler = handlers.get(SCHEDULE_RUN_IPC_CHANNEL);

    if (handler === undefined) throw new Error("the schedule channel was not registered");

    const reply = (await handler(EVENT, {
      operation: "runs",
      claim: CLAIM,
      taskId: "task-1",
      limit: 20,
      offset: 0,
    })) as ScheduleIpcReply;

    expect(reply).toEqual({ ok: true, operation: "runs", reading: WIRE_RUN_PAGE });
    expect(calls).toEqual([
      { capability: "schedule.get", body: { task_id: "task-1" } },
      { capability: "schedule.runs", body: { task_id: "task-1", limit: 20, offset: 0 } },
    ]);
  });

  it("sends a clear as the schedule.deleteAll capability and decodes its receipt", async () => {
    const harness = harnessOf(answered({ agent_id: PANE.agentId, deleted: 3 }));

    const reply = await harness.send({ operation: "deleteAll", claim: CLAIM });

    expect(reply).toEqual({
      ok: true,
      operation: "deleteAll",
      reading: { agentId: PANE.agentId, deleted: 3 },
    });
    expect(harness.calls).toEqual([
      { capability: "schedule.deleteAll", body: { agent_id: PANE.agentId } },
    ]);
  });

  it("keeps a command-layer timeout a timeout, not a refusal", async () => {
    const harness = harnessOf({ ok: false, code: "TIMEOUT", detail: "no answer" });

    await expect(harness.send({ operation: "list", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "timeout",
    });
  });

  it("keeps a missing link a disconnected failure", async () => {
    const harness = harnessOf({ ok: false, code: "NOT_CONNECTED", detail: "no link" });

    await expect(harness.send({ operation: "list", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "disconnected",
    });
  });

  it("turns an accepted completion for a request-response command into unreadable-answer", async () => {
    const harness = harnessOf({ ok: true, completion: "accepted" });

    await expect(harness.send({ operation: "list", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "unreadable-answer",
    });
  });

  it("contains an invoker that throws as a disconnected failure", async () => {
    const harness = harnessOf(new Error("the dispatcher broke"));

    await expect(harness.send({ operation: "list", claim: CLAIM })).resolves.toMatchObject({
      ok: false,
      code: "disconnected",
    });
  });
});
