/**
 * The panel's record paths over a fake device stream and a fake engine.
 *
 * These cases pin the five things a receipt can get wrong, each of which no
 * later read can repair:
 *
 * - the list it reports: an empty reading is stated as empty, a running and a
 *   finished process both appear with the engine's own facts, and a reading that
 *   never arrived is unknown rather than empty;
 * - the consent it obtains: a stop names the row the engine reported and sends
 *   nothing when the reader cancels;
 * - the result it states: only the engine's echo is "stopped", and the receipt
 *   carries a readback from the same source;
 * - the target it requires: a run with no bound pair is refused with the host's
 *   sentence, never with an empty list;
 * - the page it opens: the hidden-record entry opens the read-only list and says
 *   what the reader will see.
 */

import { describe, expect, it } from "vitest";

import type {
  BackgroundProcessStopConfirmation,
  CommandCall,
  CommandReply,
  MergerChange,
} from "@haruyuki/core";

import {
  MAINTENANCE_RECORDS_ACTION_PATHS,
  backgroundProcessesReceipt,
  maintenanceRecordsCommandOfPath,
  runMaintenanceRecordsCommand,
  type MaintenanceRecordsName,
  type MaintenanceRecordsPorts,
} from "../maintenance-records-command.js";
import {
  createMaintenanceCommandDispatch,
  type MaintenanceCommandDispatch,
} from "../maintenance-command-dispatch.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

/** One monitor process, still running. */
const RUNNING_ROW = {
  process_id: "monitor-1",
  kind: "monitor",
  description: "watch the build",
  source: "command",
  started_at_ms: 1_700_000_000_000,
  status: "running",
  persistent: true,
};

/** One shell command that already ended with an exit code. */
const FINISHED_ROW = {
  process_id: "bash-2",
  kind: "bash",
  command: "ls -la",
  exit_code: 0,
  started_at_ms: 1_700_000_050_000,
  status: "completed",
};

/** One device status frame for this conversation. */
function deviceChange(rows: readonly unknown[]): MergerChange {
  return {
    authorAgentId: AGENT,
    runtimeAgentId: AGENT,
    subagentId: null,
    conversationId: CONVERSATION,
    at: 1,
    kind: "state.device",
    value: {
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      device_status: { background_processes: rows },
      event_seq: 7,
    },
  } as MergerChange;
}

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
      for (const listener of [...listeners]) listener(change);
    },
  };
}

/** Timers a case fires by hand, so the replay deadline is never the wall clock. */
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
  };
}

/** One recorded call and the reply it was answered with. */
interface SentCall {
  readonly call: CommandCall;
  readonly reply: CommandReply;
}

/** The fake process one record case runs over. */
function harnessOf(options: {
  /** One row set per device replay, in arrival order. */
  readonly readings?: readonly (readonly unknown[])[];
  /** The answer to a stop request, or absent to leave it unanswered. */
  readonly stopReply?: CommandReply;
  /** Whether a replay answers at all; `false` leaves the deadline to settle. */
  readonly answers?: boolean;
  readonly confirmStop?: ((request: BackgroundProcessStopConfirmation) => Promise<boolean>) | null;
  readonly openRecords?: ((agentId: string, conversationId: string) => boolean) | undefined;
  readonly withStream?: boolean;
}) {
  const stream = streamOf();
  const timers = timersOf();
  const sent: SentCall[] = [];
  const confirmations: BackgroundProcessStopConfirmation[] = [];
  const opened: string[] = [];
  const readings = [...(options.readings ?? [])];
  let stopped = false;

  const send = async (call: CommandCall): Promise<CommandReply> => {
    if (call.capability === "queue.stopMonitor") {
      const reply: CommandReply = options.stopReply ?? {
        ok: true,
        completion: "answered",
        data: { stopped: true, process_id: "monitor-1" },
      };

      sent.push({ call, reply });
      stopped = true;

      return reply;
    }

    const rows = readings.shift() ?? [];
    const reply: CommandReply = { ok: true, completion: "accepted" };

    sent.push({ call, reply });

    if (options.answers !== false) stream.push(deviceChange(rows));

    return reply;
  };

  const ports: MaintenanceRecordsPorts = {
    agentId: AGENT,
    conversationId: CONVERSATION,
    generation: GENERATION,
    ...(options.withStream === false ? {} : { changes: stream.changes }),
    send,
    timers: timers.timers,
    currentGeneration: () => GENERATION,
    ...(options.confirmStop === undefined
      ? {}
      : options.confirmStop === null
        ? {}
        : {
            confirmStop: async (request: BackgroundProcessStopConfirmation) => {
              confirmations.push(request);

              const accepted = await options.confirmStop!(request);

              // The readback follows a stop the person did not cancel; a cancel
              // never reaches the request at all.
              if (accepted) void stopped;

              return accepted;
            },
          }),
    ...(options.openRecords === undefined
      ? {}
      : {
          openRecords: (agentId: string, conversationId: string) => {
            opened.push(`${agentId}/${conversationId}`);

            return options.openRecords!(agentId, conversationId);
          },
        }),
  };

  return { ports, stream, timers, sent, confirmations, opened };
}

/** @param name the verb @param harness the fake process @param args the typed text */
function run(
  name: MaintenanceRecordsName,
  harness: ReturnType<typeof harnessOf>,
  args = "",
): Promise<CommandReply> {
  return runMaintenanceRecordsCommand(name, harness.ports, args);
}

/** @param reply an answered reply @returns its receipt text */
function outputOf(reply: CommandReply): string {
  if (!reply.ok) throw new Error(`expected an answered reply, got ${reply.code}`);

  const data = (reply as { readonly data?: { readonly output?: unknown } }).data;
  const output: unknown = data?.output;

  return typeof output === "string" ? output : "";
}

describe("maintenanceRecordsCommandOfPath", () => {
  it("carries the two record paths and nothing else", () => {
    expect(maintenanceRecordsCommandOfPath("maintenance bg")).toBe("bg");
    expect(maintenanceRecordsCommandOfPath("maintenance sessions")).toBe("sessions");
    expect(maintenanceRecordsCommandOfPath("doctor")).toBeNull();
    expect(MAINTENANCE_RECORDS_ACTION_PATHS).toEqual(["maintenance bg", "maintenance sessions"]);
  });
});

describe("backgroundProcessesReceipt", () => {
  it("states an empty reading as one, rather than drawing nothing", () => {
    expect(backgroundProcessesReceipt([], `${AGENT}/${CONVERSATION}`)).toBe(
      `maintenance bg: no background processes are running for ${AGENT}/${CONVERSATION}`,
    );
  });

  it("draws one line per row with the engine's own facts", () => {
    const harness = harnessOf({ readings: [[RUNNING_ROW, FINISHED_ROW]] });

    return run("bg", harness).then((reply) => {
      const output = outputOf(reply);

      expect(output).toContain(
        `maintenance bg: 2 background processes for ${AGENT}/${CONVERSATION}`,
      );
      expect(output).toContain(
        `- monitor-1 [monitor] running, since ${new Date(1_700_000_000_000).toISOString()}: watch the build (source command, persistent)`,
      );
      expect(output).toContain(
        `- bash-2 [shell command] completed, since ${new Date(1_700_000_050_000).toISOString()}: ls -la`,
      );
      expect(output).toContain("Stop one with: /maintenance bg stop <process id>");
    });
  });
});

describe("maintenance bg", () => {
  it("states an empty list the engine replayed", async () => {
    const harness = harnessOf({ readings: [[]] });

    expect(outputOf(await run("bg", harness))).toBe(
      `maintenance bg: no background processes are running for ${AGENT}/${CONVERSATION}`,
    );
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.call.capability).toBe("conversation.sync");
  });

  it("answers unknown, never empty, when the replay does not arrive", async () => {
    const harness = harnessOf({ readings: [[]], answers: false });
    const pending = run("bg", harness);

    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.timers.fire();

    const reply = await pending;

    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
    if (!reply.ok) expect(reply.detail).toContain("did not replay a status");
  });

  it("refuses with a sentence when this build has no device-state source", async () => {
    const harness = harnessOf({ withStream: false });

    const reply = await run("bg", harness);

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    if (!reply.ok) expect(reply.detail).toContain("no device-state source");
    expect(harness.sent).toHaveLength(0);
  });

  it("refuses a stop form without a process id with the usage line", async () => {
    const harness = harnessOf({ readings: [[RUNNING_ROW]] });

    for (const args of ["stop", "stop one two", "list"]) {
      const reply = await run("bg", harness, args);

      expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });

      if (!reply.ok) expect(reply.detail).toContain("usage: /maintenance bg");
    }

    expect(harness.sent).toHaveLength(0);
  });

  it("refuses to stop an id the engine does not report", async () => {
    const harness = harnessOf({ readings: [[RUNNING_ROW]] });

    const reply = await run("bg", harness, "stop monitor-9");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("no background process");

    // The pre-read is the only call: no stop was sent for a row nobody saw.
    expect(harness.sent.map((entry) => entry.call.capability)).toEqual(["conversation.sync"]);
  });

  it("asks the host's confirmation to name the process the engine reported", async () => {
    const harness = harnessOf({
      readings: [[RUNNING_ROW], []],
      confirmStop: async () => true,
    });

    const reply = await run("bg", harness, "stop monitor-1");

    expect(harness.confirmations).toHaveLength(1);
    expect(harness.confirmations[0]).toEqual({
      agentId: AGENT,
      conversationId: CONVERSATION,
      processId: "monitor-1",
      ending: {
        kind: "monitor",
        description: "watch the build",
        source: "command",
        persistent: true,
      },
    });
    expect(outputOf(reply)).toContain(
      `stopped background process monitor-1 for ${AGENT}/${CONVERSATION}`,
    );
  });

  it("sends nothing when the reader cancels", async () => {
    const harness = harnessOf({
      readings: [[RUNNING_ROW]],
      confirmStop: async () => false,
    });

    const reply = await run("bg", harness, "stop monitor-1");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("nothing was sent");

    // Exactly one call, and it is the pre-read: a cancel is zero signal.
    expect(harness.sent.map((entry) => entry.call.capability)).toEqual(["conversation.sync"]);
  });

  it("refuses a stop when this build has no native confirmation", async () => {
    const harness = harnessOf({ readings: [[RUNNING_ROW]] });

    const reply = await run("bg", harness, "stop monitor-1");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    if (!reply.ok) expect(reply.detail).toContain("no native confirmation");
    expect(harness.sent.map((entry) => entry.call.capability)).toEqual(["conversation.sync"]);
  });

  it("re-reads the same source after the stop and states what remains", async () => {
    const harness = harnessOf({
      readings: [[RUNNING_ROW], [FINISHED_ROW]],
      confirmStop: async () => true,
    });

    const reply = await run("bg", harness, "stop monitor-1");
    const output = outputOf(reply);

    expect(output).toContain("stopped background process monitor-1");
    expect(output).toContain("What is running now:");
    expect(output).toContain(`maintenance bg: 1 background process for ${AGENT}/${CONVERSATION}`);
    expect(output).toContain("- bash-2 [shell command]");

    // One pre-read, one stop, one readback — the readback asks the same wire.
    expect(harness.sent.map((entry) => entry.call.capability)).toEqual([
      "conversation.sync",
      "queue.stopMonitor",
      "conversation.sync",
    ]);
  });

  it("keeps the engine's own sentence when it did not stop the process", async () => {
    const harness = harnessOf({
      readings: [[RUNNING_ROW], [RUNNING_ROW]],
      confirmStop: async () => true,
      stopReply: {
        ok: true,
        completion: "answered",
        data: { stopped: false, error: "the monitor is owned by another turn" },
      },
    });

    const output = outputOf(await run("bg", harness, "stop monitor-1"));

    expect(output).toContain(
      "the engine did not stop background process monitor-1 for agent-ada/conv-1: the monitor is owned by another turn",
    );
  });

  it("reports a lost stop answer as unknown and still reads the list back", async () => {
    const harness = harnessOf({
      readings: [[RUNNING_ROW], [RUNNING_ROW]],
      confirmStop: async () => true,
      stopReply: { ok: false, code: "TIMEOUT", detail: "the answer did not arrive" },
    });

    const output = outputOf(await run("bg", harness, "stop monitor-1"));

    expect(output).toContain("is unknown: its answer did not arrive");
    expect(output).toContain("What is running now:");
  });
});

describe("maintenance sessions", () => {
  it("opens the read-only record list for the bound agent", async () => {
    const harness = harnessOf({ openRecords: () => true });

    const output = outputOf(await run("sessions", harness));

    expect(harness.opened).toEqual([`${AGENT}/${CONVERSATION}`]);
    expect(output).toContain(`opened the read-only hidden records for ${AGENT}`);
    expect(output).toContain("nothing there can be edited or deleted");
  });

  it("refuses a surplus argument with the usage line", async () => {
    const harness = harnessOf({ openRecords: () => true });

    expect(await run("sessions", harness, "here")).toMatchObject({
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
    });
    expect(harness.opened).toEqual([]);
  });

  it("refuses when this build cannot open the page, and says so", async () => {
    const harness = harnessOf({});

    const reply = await run("sessions", harness);

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    if (!reply.ok) expect(reply.detail).toContain("cannot open the settings page");
  });

  it("reports a page that did not open rather than claiming it did", async () => {
    const harness = harnessOf({ openRecords: () => false });

    const reply = await run("sessions", harness);

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    if (!reply.ok) expect(reply.detail).toContain("did not open at its hidden records");
  });
});

/** A dispatcher over a fake child, for the binding checks the panel's route owns. */
function dispatcherOf(options: { readonly records?: MaintenanceRecordsPorts }): {
  readonly dispatch: MaintenanceCommandDispatch;
  readonly sent: CommandCall[];
} {
  const sent: CommandCall[] = [];

  const dispatch = createMaintenanceCommandDispatch({
    source: {
      connection: () => ({ home: HOME, generation: GENERATION, phase: "ready" }),
      async invoke(_home, call) {
        sent.push(call);

        return { ok: true, completion: "answered", data: {} };
      },
    },
    commandsOf: () => ["doctor"],
    conversation: () => ({ streaming: false, pendingApprovals: 0 }),
    ...(options.records === undefined ? {} : { records: options.records }),
  });

  return { dispatch, sent };
}

describe("the record paths on the maintenance dispatcher", () => {
  it("carries both paths, so a panel may offer them", () => {
    const { dispatch } = dispatcherOf({});

    expect(dispatch.handles("maintenance bg")).toBe(true);
    expect(dispatch.handles("maintenance sessions")).toBe(true);
    expect(dispatch.handles("doctor")).toBe(true);
  });

  it("refuses with the host's sentence when no pair is bound", async () => {
    const { dispatch } = dispatcherOf({});

    for (const scope of [
      { agentId: "", conversationId: CONVERSATION },
      { agentId: AGENT, conversationId: "" },
    ]) {
      const reply = await dispatch.run(scope, "maintenance bg", "");

      expect(reply).toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });

      // The sentence names the missing half; nothing was sent and no list exists.
      if (!reply.ok) expect(reply.detail).toMatch(/named no (agent|conversation)/);
    }
  });

  it("stamps the live pair and generation onto the record ports", async () => {
    const harness = harnessOf({ readings: [[RUNNING_ROW]] });
    const { dispatch, sent } = dispatcherOf({ records: harness.ports });

    const reply = await dispatch.run(
      { agentId: AGENT, conversationId: CONVERSATION },
      "maintenance bg",
      "",
    );

    expect(outputOf(reply)).toContain("monitor-1");
    // The record route sends through its own port, stamped with the pair the
    // host verified; the dispatcher's child port is not asked directly.
    expect(harness.sent[0]?.call.runtime).toEqual({
      agent_id: AGENT,
      conversation_id: CONVERSATION,
    });
    expect(sent).toHaveLength(0);
  });

  it("refuses a missing route rather than answering an empty list", async () => {
    const { dispatch } = dispatcherOf({});

    const reply = await dispatch.run(
      { agentId: AGENT, conversationId: CONVERSATION },
      "maintenance bg",
      "",
    );

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
  });
});
