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
