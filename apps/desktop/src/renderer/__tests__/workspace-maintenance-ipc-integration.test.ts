/**
 * The desktop maintenance path end to end: page adapter, real IPC route, mock
 * engine.
 *
 * Why this test crosses two processes in one file
 *   The adapter's own tests fake the route, and the route's own tests fake the
 *   renderer channel. Neither of them answers the question this change exists
 *   for: does typing `/doctor` in the desktop composer reach a real registered
 *   handler and come back as a receipt the page can draw? So this case wires the
 *   real route (`registerMaintenanceCommandIpc` over a fake `ipcMain`), the real
 *   renderer section (`buildWindowMaintenanceCommandTransport` over a fake
 *   preload bridge) and a synthetic command engine that answers like a child
 *   process. Nothing here starts the host and nothing touches a real engine.
 *
 * What is synthetic
 *   The command engine is a mock: it records the call and returns a hand-written
 *   `CommandReply`. The dialog is a fake returning the reader's answer. The
 *   claim registry and sender ledger are in-memory. The only real code under test
 *   is this repository's adapter, route and shared maintenance gates.
 *
 * The four outcomes a reader must be able to tell apart
 *   a receipt (the command ran), a refusal naming a gate (nothing was sent, or
 *   the engine said no), an unknown outcome (nobody can say), and a missing
 *   declaration the window refuses before the route is asked.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { PaneBinding } from "../../main/runtime/conversation.js";
import {
  MAINTENANCE_COMMAND_CHANNEL,
  createDesktopMaintenanceCommands,
  registerMaintenanceCommandIpc,
  type MaintenanceCommandIpcMain,
  type MaintenanceNativeConfirm,
} from "../../main/runtime/maintenance-command-ipc.js";
import { buildWindowMaintenanceCommandTransport } from "../workspace-maintenance-command-wiring.js";
import type { MaintenanceCommandDeclaration } from "../workspace-maintenance-commands.js";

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

/** One fake `ipcMain` channel table. */
interface FakeIpc {
  readonly main: MaintenanceCommandIpcMain;
  deliver(request: unknown): Promise<unknown>;
}

/** @returns the fake ipc pair */
function ipcOf(): FakeIpc {
  const channels = new Map<string, (event: unknown, request?: unknown) => unknown>();

  return {
    main: {
      handle(channel, listener) {
        channels.set(channel, listener);
      },
      removeHandler(channel) {
        channels.delete(channel);
      },
    },
    async deliver(request) {
      const listener = channels.get(MAINTENANCE_COMMAND_CHANNEL);

      if (listener === undefined) throw new Error("the maintenance route is not registered");

      return listener({ sender: SENDER }, request);
    },
  };
}

/** The synthetic command engine and its readings. */
interface Engine {
  readonly calls: CommandCall[];
  readonly deps: Parameters<typeof createDesktopMaintenanceCommands>[0];
}

/**
 * Build the mock engine.
 *
 * @param reply the answer every call gets, or a function of none
 * @param options the connection, declarations, idle facts and a callback that
 * runs just after a call is recorded
 * @returns the recorder and the deps the route consumes
 */
function engineOf(
  reply: CommandReply | (() => Promise<CommandReply>) = {
    ok: true,
    completion: "answered",
    data: { output: "the engine answered" },
  },
  options: {
    readonly commands?: readonly string[] | null;
    /**
     * The live connection, or a function that throws when there is none.
     *
     * The route's own port is `() => AgentConnection`: a missing connection is
     * expressed as the read throwing, which the shared verbs turn into a visible
     * refusal rather than a captured value.
     */
    readonly connection?: () => { readonly home: string; readonly generation: number };
    readonly streaming?: boolean;
    readonly approvals?: number;
    readonly onCall?: () => void;
  } = {},
): Engine {
  const calls: CommandCall[] = [];

  return {
    calls,
    deps: {
      invoke: async (call) => {
        calls.push(call);
        options.onCall?.();

        return typeof reply === "function" ? reply() : reply;
      },
      connection: options.connection ?? (() => ({ home: HOME, generation: GENERATION })),
      commandsOf: () => options.commands ?? ["doctor", "reflect"],
      conversation: () => ({
        streaming: options.streaming ?? false,
        pendingApprovals: options.approvals ?? 0,
      }),
    },
  };
}

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/**
 * Build the renderer section plus the route behind its bridge.
 *
 * @param options the engine, the declaration, the dialog and the live claim
 * @returns the transport and the way the test observes the wire
 */
function harnessOf(options: {
  readonly engine: ReturnType<typeof engineOf>;
  readonly declaration?: MaintenanceCommandDeclaration;
  readonly confirm?: MaintenanceNativeConfirm;
  readonly live?: () => PaneBinding | null;
}): {
  readonly transport: ReturnType<typeof buildWindowMaintenanceCommandTransport>;
  readonly bridgeCalls: unknown[];
} {
  const ipc = ipcOf();
  const bridgeCalls: unknown[] = [];

  registerMaintenanceCommandIpc({
    ipc: ipc.main,
    commands: createDesktopMaintenanceCommands(options.engine.deps),
    bindings: { resolve: () => (options.live ?? (() => PANE))() },
    ledger: {
      keyOf: (sender) => (sender === SENDER ? "sender-1" : null),
      generationOf: () => 1,
    },
    ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
  });

  const transport = buildWindowMaintenanceCommandTransport({
    bridge: {
      async invoke(channel, payload) {
        bridgeCalls.push({ channel, payload });

        if (channel !== MAINTENANCE_COMMAND_CHANNEL) {
          throw new Error(`the bridge refused ${channel}`);
        }

        return ipc.deliver(payload);
      },
    },
    agentId: PANE.agentId,
    conversationId: PANE.conversationId,
    home: HOME,
    generation: GENERATION,
    claim: () => PANE.token,
    currentAgentId: () => PANE.agentId,
    currentConversationId: () => PANE.conversationId,
    readDeclaration: () =>
      options.declaration ?? { kind: "declared", commands: ["doctor", "reflect"] },
    scopeKey: "pane-key",
  });

  return { transport, bridgeCalls };
}

describe("desktop maintenance end to end", () => {
  it("runs /doctor from the page through the real route to the mock engine and back as a receipt", async () => {
    const engine = engineOf(answered({ output: "the doctor looked and found nothing" }));
    const { transport, bridgeCalls } = harnessOf({ engine });

    const result = await transport.run("doctor", "why is it slow");

    expect(result).toEqual({
      kind: "completed",
      output: "the doctor looked and found nothing",
    });
    expect(bridgeCalls).toEqual([
      {
        channel: MAINTENANCE_COMMAND_CHANNEL,
        payload: {
          verb: "runSlash",
          claim: PANE.token,
          target: {
            agentId: PANE.agentId,
            conversationId: PANE.conversationId,
            scope: { home: HOME, generation: GENERATION },
          },
          commandId: "doctor",
          args: "why is it slow",
        },
      },
    ]);
    expect(engine.calls).toEqual([
      {
        capability: "slash.exec",
        body: { command_id: "doctor", args: "why is it slow" },
        runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
      },
    ]);
  });

  it("carries reflect's own words back to the page", async () => {
    const engine = engineOf(answered({ output: "reflection written" }));
    const { transport } = harnessOf({ engine });

    const result = await transport.run("reflect", "");

    expect(result).toEqual({ kind: "completed", output: "reflection written" });
    expect(engine.calls[0]?.capability).toBe("slash.exec");
    expect(engine.calls[0]?.body).toEqual({ command_id: "reflect" });
  });

  it("runs /memory init from the page through the real route to the mock engine", async () => {
    const engine = engineOf(answered({ output: "Memory initialization completed" }), {
      commands: ["doctor", "reflect", "init"],
    });
    const { transport, bridgeCalls } = harnessOf({
      engine,
      declaration: { kind: "declared", commands: ["doctor", "reflect", "init"] },
    });

    const result = await transport.run("memory init", "");

    // The page's word is `/memory init`; the wire carries the engine's id `init`.
    // Both halves are pinned here, because a mismatch is exactly what a reader
    // would see as "the command did nothing".
    expect(result).toEqual({ kind: "completed", output: "Memory initialization completed" });
    expect(bridgeCalls).toEqual([
      {
        channel: MAINTENANCE_COMMAND_CHANNEL,
        payload: {
          verb: "runSlash",
          claim: PANE.token,
          target: {
            agentId: PANE.agentId,
            conversationId: PANE.conversationId,
            scope: { home: HOME, generation: GENERATION },
          },
          commandId: "init",
          args: "",
        },
      },
    ]);
    expect(engine.calls).toEqual([
      {
        capability: "slash.exec",
        body: { command_id: "init" },
        runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
      },
    ]);
  });

  it("shows the engine's own refusal sentence for a declined /memory init", async () => {
    const sentence = "Memory initialization is unavailable while the store is locked.";
    const engine = engineOf(
      { ok: false, code: "REJECTED", detail: "refused by REJECTED", engineText: sentence },
      { commands: ["init"] },
    );
    const { transport } = harnessOf({
      engine,
      declaration: { kind: "declared", commands: ["init"] },
    });

    const result = await transport.run("memory init", "");

    // A refusal keeps the reader's line in the composer and shows the host's
    // sentence with the engine's own words beside it; it is never drawn as a
    // completed receipt, and no progress text is composed while the turn runs.
    expect(result).toEqual({
      kind: "refused",
      reason: `refused by REJECTED ${sentence}`,
    });
    expect(engine.calls).toHaveLength(1);
  });

  it("sends no recompile when the reader cancels the native question", async () => {
    const engine = engineOf(answered({ result: "ok" }));
    const asked: unknown[] = [];
    const { transport } = harnessOf({
      engine,
      confirm: async (request) => {
        asked.push(request);

        return false;
      },
    });

    const result = await transport.run("recompile", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "the reader cancelled before the recompile was sent.",
    });
    expect(asked).toHaveLength(1);
    expect(engine.calls).toHaveLength(0);
  });

  it("sends the recompile after the native question accepted", async () => {
    const engine = engineOf(answered({ result: "recompiled" }));
    const { transport } = harnessOf({ engine, confirm: async () => true });

    const result = await transport.run("recompile", "");

    expect(result).toEqual({ kind: "completed", output: "recompiled" });
    expect(engine.calls[0]).toMatchObject({
      capability: "conversation.recompile",
      body: { conversation_id: PANE.conversationId },
    });
  });

  it("refuses a slash command the window has no declaration for and sends no IPC", async () => {
    const engine = engineOf();
    const { transport, bridgeCalls } = harnessOf({
      engine,
      declaration: { kind: "unstated" },
    });

    const result = await transport.run("doctor", "");

    expect(result).toEqual({
      kind: "refused",
      reason:
        "The runtime has not stated which commands it supports for this agent yet, so /doctor was not sent.",
    });
    expect(bridgeCalls).toHaveLength(0);
    expect(engine.calls).toHaveLength(0);
  });

  it("lets the main process refuse a declaration the renderer thought was current", async () => {
    // The window's reading is one frame ahead of the connection: it believes a
    // reflect id is advertised, while the live advertisement the route reads has
    // already dropped it. The request must reach the route and be refused there,
    // with the engine untouched.
    const engine = engineOf(answered({ output: "should not run" }), { commands: ["doctor"] });
    const { transport, bridgeCalls } = harnessOf({ engine });

    const result = await transport.run("reflect", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "the runtime is not advertising this command for the target right now.",
    });
    expect(bridgeCalls).toHaveLength(1);
    expect(engine.calls).toHaveLength(0);
  });

  it("turns an answer that outlived its claim into unknown, not a retry", async () => {
    let live: PaneBinding | null = PANE;
    const engine = engineOf(answered({ output: "" }), {
      commands: ["doctor"],
      onCall: () => {
        live = null;
      },
    });
    const { transport } = harnessOf({
      engine,
      live: () => live,
    });

    // The claim is current when the route resolves it and gone by the time the
    // engine answers, which is what a pane switch looks like to this route.
    const result = await transport.run("doctor", "");

    expect(result).toEqual({ kind: "unknown" });
    expect(engine.calls).toHaveLength(1);
  });

  it("refuses a request on a connection that is no longer live", async () => {
    const engine = engineOf(answered({ output: "" }), {
      connection: () => {
        throw new Error("no connection is current");
      },
    });
    const { transport } = harnessOf({ engine });

    const result = await transport.run("doctor", "");

    expect(result).toEqual({
      kind: "refused",
      reason:
        "the live connection could not be read, so the captured one cannot be proven current.",
    });
    expect(engine.calls).toHaveLength(0);
  });

  it("keeps an engine that threw unknown and never sends the command twice", async () => {
    const engine = engineOf(async () => {
      throw new Error("the socket is gone");
    });
    const { transport } = harnessOf({ engine });

    const result = await transport.run("doctor", "");

    expect(result).toEqual({ kind: "unknown" });
    expect(engine.calls).toHaveLength(1);
  });

  it("reports the route's unconfirmed code without treating it as a receipt", async () => {
    const engine = engineOf(answered({ output: "no" }));
    const { transport } = harnessOf({
      engine,
      // No dialog at all: this build cannot ask a person.
    });

    const result = await transport.run("recompile", "");

    expect(result).toEqual({
      kind: "refused",
      reason: "this shell has no native confirmation, so the recompile was not started.",
    });
    expect(engine.calls).toHaveLength(0);
  });
});
