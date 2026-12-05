/**
 * The desktop maintenance records route over a fake renderer channel and a fake
 * engine.
 *
 * These cases are about the five things the route can get wrong, each of which
 * the shared projection cannot repair afterwards:
 *
 * - the pane it answers: a request without a current claim, or naming another
 *   pair than the claim was verified for, is refused before any port is touched;
 * - the connection it reads: a request stamped for a connection this process no
 *   longer serves is refused rather than answered from the new one;
 * - the frame it waits for: a forced replay that names another scope is ignored,
 *   one that never arrives is `unknown`, and one that does not decode reports the
 *   problem instead of an empty list;
 * - the consent it obtains: a stop without the native dialog, or with the reader
 *   cancelling, sends nothing;
 * - the answer it reports: only the engine's own echo is `stopped`, a refusal
 *   keeps the engine's sentence, and a lost claim turns the answer into `stale`.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { MergerChange } from "@haruyuki/core";

import type { PaneBinding } from "../conversation.js";
import {
  registerMaintenanceRecordsIpc,
  type MaintenanceRecordsIpcMain,
  type MaintenanceRecordsIpcDeps,
} from "../maintenance-records-ipc.js";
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

/** One device status frame for the route's scope. */
function deviceChange(
  rows: unknown,
  scope: { agentId: string; conversationId: string } = TARGET,
): MergerChange {
  return {
    authorAgentId: scope.agentId,
    runtimeAgentId: scope.agentId,
    subagentId: null,
    conversationId: scope.conversationId,
    at: 1,
    kind: "state.device",
    value: {
      runtime: { agent_id: scope.agentId, conversation_id: scope.conversationId },
      device_status: { background_processes: rows },
    },
  } as MergerChange;
}

/** One monitor row, the shape a stop case starts from. */
const MONITOR_ROW = {
  process_id: "monitor-1",
  kind: "monitor",
  description: "watch the build",
  source: "command",
  started_at_ms: 1_700_000_000_000,
  status: "running",
  persistent: true,
};

/** The fake `ipcMain` pair and the way a test delivers one request. */
interface FakeIpc {
  readonly main: MaintenanceRecordsIpcMain;
  readonly channels: Map<string, (event: unknown, request?: unknown) => unknown>;
  readonly removed: string[];
  deliver(request: unknown, sender?: unknown): Promise<unknown>;
}

/** @returns the fake ipc pair */
function ipcOf(): FakeIpc {
  const channels = new Map<string, (event: unknown, request?: unknown) => unknown>();
  const removed: string[] = [];

  return {
    channels,
    removed,
    main: {
      handle(channel, listener) {
        channels.set(channel, listener);
      },
      removeHandler(channel) {
        removed.push(channel);
        channels.delete(channel);
      },
    },
    async deliver(request, sender = SENDER) {
      const listener = channels.get(MAINTENANCE_RECORDS_CHANNEL);

      if (listener === undefined) throw new Error("the route is not registered");

      return listener({ sender }, request);
    },
  };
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
      for (const listener of listeners) listener(change);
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
  };
}

/** The whole fake process one route case runs over. */
function routeOf(options: {
  readonly answer?: (
    call: CommandCall,
    stream: { push(change: MergerChange): void },
  ) => Promise<CommandReply>;
  readonly live?: () => { home: string; generation: number } | null;
  readonly confirm?: MaintenanceRecordsIpcDeps["confirm"];
  readonly claimLive?: () => boolean;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}) {
  const ipc = ipcOf();
  const stream = streamOf();
  const timers = timersOf();
  const sent: CommandCall[] = [];
  let claimHeld = true;

  const dispose = registerMaintenanceRecordsIpc({
    ipc: ipc.main,
    bindings: {
      resolve: () =>
        (options.claimLive === undefined ? claimHeld : options.claimLive()) ? PANE : null,
    },
    ledger: {
      keyOf: (sender: unknown) => (sender === SENDER ? "sender-1" : null),
      generationOf: () => 1,
    },
    send: async (call) => {
      sent.push(call);

      return options.answer === undefined
        ? { ok: true, completion: "accepted" }
        : options.answer(call, stream);
    },
    changes: stream.changes,
    live: options.live ?? (() => ({ home: HOME, generation: GENERATION })),
    timers: timers.timers,
    ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  return {
    ipc,
    stream,
    timers,
    sent,
    dispose,
  };
}

/** One list request in the route's wire shape. */
function listRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { verb: "bgList", claim: "claim-1", target: TARGET, ...overrides };
}

/** One stop request in the route's wire shape. */
function stopRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { verb: "bgStop", claim: "claim-1", target: TARGET, processId: "monitor-1", ...overrides };
}

/** Let the route reach its deadline before the case fires the fake timer. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("registerMaintenanceRecordsIpc", () => {
  it("registers on the shared channel and removes it on dispose", () => {
    const { ipc, dispose } = routeOf({});

    expect(ipc.channels.has(MAINTENANCE_RECORDS_CHANNEL)).toBe(true);

    dispose();
    dispose();

    expect(ipc.removed).toEqual([MAINTENANCE_RECORDS_CHANNEL]);
  });

  it("refuses a sender it does not track", async () => {
    const { ipc } = routeOf({});

    expect(await ipc.deliver(listRequest(), { id: 99 })).toMatchObject({
      ok: false,
      code: "not-claimed",
      sent: false,
    });
  });

  it("refuses a request without a claim", async () => {
    const { ipc } = routeOf({});

    expect(await ipc.deliver({ verb: "bgList", target: TARGET })).toMatchObject({
      ok: false,
      code: "not-claimed",
    });
  });

  it("refuses a claim this window does not hold", async () => {
    const { ipc, sent } = routeOf({ claimLive: () => false });

    expect(await ipc.deliver(listRequest())).toMatchObject({
      ok: false,
      code: "not-claimed",
    });
    expect(sent).toHaveLength(0);
  });

  it("refuses a target its claim did not verify", async () => {
    const { ipc, sent } = routeOf({});

    const reply = await ipc.deliver(
      listRequest({
        target: { ...TARGET, conversationId: "conv-2" },
      }),
    );

    expect(reply).toMatchObject({ ok: false, code: "claim-mismatch", verb: "bgList" });
    expect(sent).toHaveLength(0);
  });

  it("refuses a request stamped for a connection this process no longer serves", async () => {
    const { ipc, sent } = routeOf({ live: () => ({ home: HOME, generation: GENERATION + 1 }) });

    expect(await ipc.deliver(listRequest())).toMatchObject({ ok: false, code: "not-live" });
    expect(sent).toHaveLength(0);
  });

  it("refuses a request that names no known verb", async () => {
    const { ipc } = routeOf({});

    expect(await ipc.deliver({ verb: "bgDelete", claim: "claim-1", target: TARGET })).toMatchObject(
      {
        ok: false,
        code: "invalid-request",
      },
    );
  });

  it("answers the forced replay with the rows the engine reported", async () => {
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(deviceChange([MONITOR_ROW]));

        return { ok: true, completion: "answered", data: undefined };
      },
    });

    const reply = await route.ipc.deliver(listRequest());

    expect(route.sent).toHaveLength(1);
    expect(route.sent[0]).toMatchObject({
      capability: "conversation.sync",
      body: { force_device_status: true },
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
    });
    expect(reply).toMatchObject({ ok: true, verb: "bgList", reading: { state: "read" } });

    if (typeof reply !== "object" || reply === null) throw new Error("no reply");

    const reading = (reply as { reading: { rows: readonly { processId: string }[] } }).reading;

    expect(reading.rows.map((row) => row.processId)).toEqual(["monitor-1"]);
  });

  it("reports an empty list as a reading", async () => {
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(deviceChange([]));

        return { ok: true, completion: "accepted" };
      },
    });

    expect(await route.ipc.deliver(listRequest())).toMatchObject({
      ok: true,
      reading: { state: "read", rows: [] },
    });
  });

  it("reports an unanswered replay as unknown, never as an empty list", async () => {
    const route = routeOf({ answer: async () => ({ ok: true, completion: "accepted" }) });
    const running = route.ipc.deliver(listRequest());

    await flush();
    route.timers.fire();

    expect(await running).toMatchObject({ ok: false, code: "unknown", sent: true });
  });

  it("ignores a frame about another conversation", async () => {
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(
          deviceChange([MONITOR_ROW], { agentId: "agent-bob", conversationId: "conv-2" }),
        );

        return { ok: true, completion: "accepted" };
      },
    });
    const running = route.ipc.deliver(listRequest());

    await flush();
    route.timers.fire();

    expect(await running).toMatchObject({ ok: false, code: "unknown" });
  });

  it("reports a frame it cannot read as an unreadable answer, with the problem", async () => {
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(deviceChange({ not: "a list" }));

        return { ok: true, completion: "accepted" };
      },
    });

    expect(await route.ipc.deliver(listRequest())).toMatchObject({
      ok: false,
      code: "unreadable-answer",
      problem: "unreadable-list",
    });
  });

  it("reports a stale reading when the connection moves before the replay is sent", async () => {
    let calls = 0;
    const route = routeOf({
      live: () => {
        calls += 1;

        // The entry check sees the connection the request was stamped for; the
        // reader's own fence then sees the connection that replaced it.
        return { home: HOME, generation: calls === 1 ? GENERATION : GENERATION + 1 };
      },
    });

    expect(await route.ipc.deliver(listRequest())).toMatchObject({
      ok: false,
      code: "stale",
      sent: true,
    });
    expect(route.sent).toHaveLength(0);
  });

  it("refuses a reading when no connection is live", async () => {
    const route = routeOf({ live: () => null });

    expect(await route.ipc.deliver(listRequest())).toMatchObject({
      ok: false,
      code: "not-live",
      sent: false,
    });
    expect(route.sent).toHaveLength(0);
  });

  it("turns a list that outlived its pane claim into a stale answer", async () => {
    let resolves = 0;
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(deviceChange([]));

        return { ok: true, completion: "accepted" };
      },
      claimLive: () => {
        resolves += 1;

        return resolves === 1;
      },
    });

    expect(await route.ipc.deliver(listRequest())).toMatchObject({
      ok: false,
      code: "stale",
      sent: true,
    });
  });

  it("refuses a stop when no native confirmation exists", async () => {
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(deviceChange([MONITOR_ROW]));

        return { ok: true, completion: "accepted" };
      },
    });

    expect(await route.ipc.deliver(stopRequest())).toMatchObject({
      ok: false,
      code: "unconfirmed",
      sent: false,
    });
    expect(route.sent).toHaveLength(1);
  });

  it("sends nothing when the reader cancels the confirmation", async () => {
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(deviceChange([MONITOR_ROW]));

        return { ok: true, completion: "accepted" };
      },
      confirm: () => Promise.resolve(false),
    });

    expect(await route.ipc.deliver(stopRequest())).toMatchObject({
      ok: false,
      code: "unconfirmed",
      sent: false,
    });
    expect(route.sent).toHaveLength(1);
  });

  it("names the process and its scope in the confirmation", async () => {
    const asked: unknown[] = [];
    const route = routeOf({
      answer: async (call, stream) => {
        if (call.capability === "conversation.sync") {
          stream.push(deviceChange([MONITOR_ROW]));

          return { ok: true, completion: "accepted" };
        }

        return {
          ok: true,
          completion: "answered",
          data: { process_id: "monitor-1", stopped: true },
        };
      },
      confirm: (request) => {
        asked.push(request);

        return Promise.resolve(true);
      },
    });

    await route.ipc.deliver(stopRequest());

    expect(asked).toEqual([
      {
        agentId: PANE.agentId,
        conversationId: PANE.conversationId,
        processId: "monitor-1",
        ending: {
          kind: "monitor",
          description: "watch the build",
          source: "command",
          persistent: true,
        },
      },
    ]);
  });

  it("refuses a stop of a process this scope is not running", async () => {
    const route = routeOf({
      answer: async (_call, stream) => {
        stream.push(deviceChange([]));

        return { ok: true, completion: "accepted" };
      },
      confirm: () => Promise.resolve(true),
    });

    expect(await route.ipc.deliver(stopRequest())).toMatchObject({
      ok: false,
      code: "not-listed",
      sent: false,
    });
    expect(route.sent).toHaveLength(1);
  });

  it("reports the engine's echo as stopped", async () => {
    const route = routeOf({
      answer: async (call, stream) => {
        if (call.capability === "conversation.sync") {
          stream.push(deviceChange([MONITOR_ROW]));

          return { ok: true, completion: "accepted" };
        }

        return {
          ok: true,
          completion: "answered",
          data: { process_id: "monitor-1", stopped: true },
        };
      },
      confirm: () => Promise.resolve(true),
    });

    expect(await route.ipc.deliver(stopRequest())).toEqual({
      ok: true,
      verb: "bgStop",
      stop: { state: "stopped", processId: "monitor-1" },
    });
    expect(route.sent.at(-1)).toMatchObject({
      capability: "queue.stopMonitor",
      body: { process_id: "monitor-1" },
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
    });
  });

  it("keeps the engine's refusal sentence on a refused stop", async () => {
    const route = routeOf({
      answer: async (call, stream) => {
        if (call.capability === "conversation.sync") {
          stream.push(deviceChange([MONITOR_ROW]));

          return { ok: true, completion: "accepted" };
        }

        return {
          ok: false,
          code: "REJECTED",
          detail: "the engine refused request r-1: Monitor does not belong to this conversation",
          engineText: "Monitor does not belong to this conversation",
        };
      },
      confirm: () => Promise.resolve(true),
    });

    expect(await route.ipc.deliver(stopRequest())).toMatchObject({
      ok: false,
      code: "refused",
      sent: true,
      engineText: "Monitor does not belong to this conversation",
    });
  });

  it("reports a lost stop answer as unknown rather than stopped", async () => {
    const route = routeOf({
      answer: async (call, stream) => {
        if (call.capability === "conversation.sync") {
          stream.push(deviceChange([MONITOR_ROW]));

          return { ok: true, completion: "accepted" };
        }

        return { ok: false, code: "TIMEOUT", detail: "no answer" };
      },
      confirm: () => Promise.resolve(true),
    });

    expect(await route.ipc.deliver(stopRequest())).toMatchObject({
      ok: true,
      stop: { state: "unknown", processId: "monitor-1" },
    });
  });

  it("turns a stop that outlived its pane claim into a stale answer", async () => {
    let resolves = 0;
    const route = routeOf({
      answer: async (call, stream) => {
        if (call.capability === "conversation.sync") {
          stream.push(deviceChange([MONITOR_ROW]));

          return { ok: true, completion: "accepted" };
        }

        return {
          ok: true,
          completion: "answered",
          data: { process_id: "monitor-1", stopped: true },
        };
      },
      claimLive: () => {
        resolves += 1;

        // The route resolves the claim three times: entry, after the list, after
        // the stop. The stop's own re-check is the one that must see it gone.
        return resolves < 3;
      },
      confirm: () => Promise.resolve(true),
    });

    expect(await route.ipc.deliver(stopRequest())).toMatchObject({
      ok: false,
      code: "stale",
      sent: true,
    });
  });
});
