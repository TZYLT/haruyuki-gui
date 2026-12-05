/**
 * Home switches and reconnects: the maintenance reading must not carry the rows
 * of the engine that is gone.
 *
 * The projection keeps no list between reads -- every read forces a replay and
 * folds the first frame that belongs to it -- so the risk is not a cached value.
 * It is the connection: a home switch or a child restart replaces the engine
 * between two reads, and the rows that arrived belong to the engine before the
 * move. These cases drive the real wiring over a connection that changes, and
 * assert on the thing a reader would be misled by: a second read that still
 * names the first home's process.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  createMaintenanceCommandWiring,
  type MaintenanceCommandWiring,
} from "../maintenance-command-wiring.js";
import type { AgentCommandConnection, AgentCommandFrame } from "../agent-command-wire.js";

const HOME_A = "dh-aaaaaaaaaaaaaaaa";
const HOME_B = "dh-bbbbbbbbbbbbbbbb";
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE = { agentId: AGENT, conversationId: CONVERSATION } as const;

/** One monitor on home A. */
const ROW_A = {
  process_id: "monitor-a",
  kind: "monitor",
  description: "watch home A",
  source: "command",
  started_at_ms: 1_700_000_000_000,
  status: "running",
  persistent: true,
};

/** One shell command on home B. */
const ROW_B = {
  process_id: "bash-b",
  kind: "bash",
  command: "ls",
  exit_code: 0,
  started_at_ms: 1_700_000_500_000,
  status: "completed",
};

/** Timers a case fires by hand, so a replay deadline is never the wall clock. */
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

/**
 * The real wiring over a connection that changes between reads.
 *
 * Each `conversation.sync` runs the next queued script, which is how a case
 * decides which home's frame (if any) answers that read. The frame is stamped
 * with the connection the runtime serves *now*, as the production frame pipe
 * does.
 */
function harnessOf() {
  const timers = timersOf();
  const listeners = new Set<
    (frame: AgentCommandFrame, connection: AgentCommandConnection) => void
  >();
  const scripts: (() => void)[] = [];
  const invocations: CommandCall[] = [];
  // A plain mutable value: the test moves the host between engines, and the
  // runtime's own connection is a fresh value after every hop.
  let connection: { home: string; generation: number; phase: string } = {
    home: HOME_A,
    generation: 1,
    phase: "ready",
  };

  const harness = {
    /** Queue what the next forced replay will do. */
    onSync(script: () => void): void {
      scripts.push(script);
    },
    /** Move the host to another engine home and a new child generation. */
    switchTo(home: string, generation: number): void {
      connection = { ...connection, home, generation };
    },
    /** Deliver one device-process frame from the given connection. */
    emit(rows: readonly unknown[], from = { ...connection }): void {
      const payload = JSON.stringify({
        v: 1,
        ch: "control",
        seq: 0,
        t: "device.processes",
        body: {
          runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
          event_seq: 1,
          device_status: { background_processes: rows },
        },
      });

      for (const listener of [...listeners]) {
        listener({ channel: "control", payload }, { ...from } as AgentCommandConnection);
      }
    },
    invocations,
    timers,
  };

  const wiring: MaintenanceCommandWiring = createMaintenanceCommandWiring({
    source: {
      connection: () => ({ ...connection }),
      async invoke(_home, call) {
        invocations.push(call);

        if (call.capability === "conversation.sync") scripts.shift()?.();

        return { ok: true, completion: "accepted" } satisfies CommandReply;
      },
    },
    sessionRequest: () => true,
    onFrame: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    recordsTimers: timers.timers,
  });

  return { ...harness, wiring };
}

/** @param wiring the composed wiring @param args what the reader typed */
function runBg(wiring: MaintenanceCommandWiring, args = ""): Promise<CommandReply> {
  return wiring.run(SCOPE, "maintenance bg", args);
}

/** @param reply an answered reply @returns its receipt text */
function textOf(reply: CommandReply): string {
  if (!reply.ok) return "";

  const data = (reply as { readonly data?: { readonly output?: unknown } }).data;

  return typeof data?.output === "string" ? data.output : "";
}

/** Let the read reach its deadline before a case fires the fake timer. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("maintenance bg across a home switch", () => {
  it("does not report home A's rows after the switch", async () => {
    const harness = harnessOf();

    harness.onSync(() => harness.emit([ROW_A]));

    const first = await runBg(harness.wiring);

    expect(textOf(first)).toContain("monitor-a");

    // The host moves to home B. The next read runs on the new connection; the
    // only frame that arrives is a late one from home A's child.
    harness.switchTo(HOME_B, 2);
    harness.onSync(() => harness.emit([ROW_A], { home: HOME_A, generation: 1, phase: "ready" }));

    const pending = runBg(harness.wiring);

    await flush();
    harness.timers.fire();

    const second = await pending;

    // The old frame cannot answer the new read, and the deadline is the answer:
    // a list would claim the new engine stated one.
    expect(second).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(JSON.stringify(second)).not.toContain("monitor-a");
    expect(textOf(second)).not.toContain("monitor-a");

    harness.wiring.dispose();
  });

  it("shows only home B's rows once home B answers", async () => {
    const harness = harnessOf();

    harness.onSync(() => harness.emit([ROW_A]));

    expect(textOf(await runBg(harness.wiring))).toContain("monitor-a");

    harness.switchTo(HOME_B, 2);
    harness.onSync(() => harness.emit([ROW_B]));

    const reply = textOf(await runBg(harness.wiring));

    expect(reply).toContain("bash-b");
    expect(reply).not.toContain("monitor-a");

    harness.wiring.dispose();
  });

  it("reports stale, not rows, when the connection moves while one read is in flight", async () => {
    const harness = harnessOf();

    // Home A answers the forced replay, and the host moves to home B before the
    // read returns: the rows that arrived belong to the engine before the move.
    harness.onSync(() => {
      harness.emit([ROW_A]);
      harness.switchTo(HOME_B, 2);
    });

    const reply = await runBg(harness.wiring);

    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(JSON.stringify(reply)).not.toContain("monitor-a");

    // The next read is the one that may report rows, and it reports home B's.
    harness.onSync(() => harness.emit([ROW_B]));

    const next = textOf(await runBg(harness.wiring));

    expect(next).toContain("bash-b");
    expect(next).not.toContain("monitor-a");

    harness.wiring.dispose();
  });
});
