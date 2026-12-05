/**
 * The native confirmation a background stop asks for.
 *
 * The route's own cases cover what it does with the answer; this one covers the
 * question. A stop is destructive and irreversible for the process it ends, so
 * what a person is asked has to name the process, the conversation it belongs to
 * and what it is - and a build that cannot show the question must send nothing
 * rather than assume an answer.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { MergerChange } from "@haruyuki/core";

import type { PaneBinding } from "../conversation.js";
import {
  registerMaintenanceRecordsWiring,
  type MaintenanceRecordsDialog,
} from "../maintenance-records-wiring.js";
import { MAINTENANCE_RECORDS_CHANNEL } from "../../../shared/channels/maintenance-records.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;
const SENDER = { id: 7 };

const PANE: PaneBinding = {
  token: "claim-1",
  agentId: "agent-ada",
  conversationId: "conv-1",
  generation: 1,
  tabId: "tab-1",
};

const TARGET = {
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
  scope: { home: HOME, generation: GENERATION },
} as const;

const MONITOR_ROW = {
  process_id: "monitor-1",
  kind: "monitor",
  description: "watch the build",
  source: "command",
  started_at_ms: 1,
  status: "running",
  persistent: true,
};

/** The device frame a forced replay answers with. */
function replay(): MergerChange {
  return {
    authorAgentId: PANE.agentId,
    runtimeAgentId: PANE.agentId,
    subagentId: null,
    conversationId: PANE.conversationId,
    at: 1,
    kind: "state.device",
    value: {
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
      device_status: { background_processes: [MONITOR_ROW] },
    },
  } as MergerChange;
}

/** The fake process one wiring case runs over, with the dialog's answer. */
function harnessOf(response: number) {
  const channels = new Map<string, (event: unknown, request?: unknown) => unknown>();
  const listeners = new Set<(change: MergerChange) => void>();
  const asked: Parameters<MaintenanceRecordsDialog["showMessageBox"]>[0][] = [];
  const sent: CommandCall[] = [];

  const dialog: MaintenanceRecordsDialog = {
    showMessageBox: (options) => {
      asked.push(options);

      return Promise.resolve({ response });
    },
  };

  const dispose = registerMaintenanceRecordsWiring({
    ipc: {
      handle(channel, listener) {
        channels.set(channel, listener);
      },
      removeHandler(channel) {
        channels.delete(channel);
      },
    },
    bindings: { resolve: () => PANE },
    ledger: {
      keyOf: (sender: unknown) => (sender === SENDER ? "sender-1" : null),
      generationOf: () => 1,
    },
    invoke: async (call): Promise<CommandReply> => {
      const request = call as CommandCall;

      sent.push(request);

      if (request.capability === "conversation.sync") {
        for (const listener of listeners) listener(replay());

        return { ok: true, completion: "accepted" };
      }

      return {
        ok: true,
        completion: "answered",
        data: { process_id: "monitor-1", stopped: true },
      };
    },
    changes: {
      subscribe(callback) {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    live: () => ({ home: HOME, generation: GENERATION }),
    dialog,
  });

  return {
    asked,
    sent,
    dispose,
    async deliver(request: unknown): Promise<unknown> {
      const listener = channels.get(MAINTENANCE_RECORDS_CHANNEL);

      if (listener === undefined) throw new Error("the route is not registered");

      return listener({ sender: SENDER }, request);
    },
  };
}

/** One stop request in the route's wire shape. */
const STOP_REQUEST = {
  verb: "bgStop",
  claim: "claim-1",
  target: TARGET,
  processId: "monitor-1",
} as const;

describe("registerMaintenanceRecordsWiring", () => {
  it("asks a question that names the process, its scope and what it is", async () => {
    const harness = harnessOf(1);

    const reply = await harness.deliver(STOP_REQUEST);

    expect(reply).toMatchObject({ ok: true, stop: { state: "stopped" } });
    expect(harness.asked).toHaveLength(1);
    expect(harness.asked[0]).toMatchObject({
      type: "warning",
      buttons: ["Cancel", "Stop"],
      defaultId: 0,
      cancelId: 0,
      message: "Stop background process monitor-1?",
    });
    expect(harness.asked[0]?.detail).toBe(
      "Agent agent-ada, conversation conv-1. The process is a background monitor (watch the build). Stopping it ends that process.",
    );

    harness.dispose();
  });

  it("sends nothing when the reader cancels", async () => {
    const harness = harnessOf(0);

    expect(await harness.deliver(STOP_REQUEST)).toMatchObject({
      ok: false,
      code: "unconfirmed",
      sent: false,
    });
    expect(harness.sent.map((call) => call.capability)).toEqual(["conversation.sync"]);

    harness.dispose();
  });
});
