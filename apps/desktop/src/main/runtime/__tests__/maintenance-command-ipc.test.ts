/**
 * The desktop maintenance route over a fake renderer channel and a fake child.
 *
 * These cases are about the five things the route can get wrong, each of which
 * the shared verbs cannot repair afterwards:
 *
 * - the pane it answers: a request without a current claim, or naming another
 *   pair than the claim was verified for, is refused before any port is touched;
 * - the declaration it honours: a command the runtime did not advertise, or an
 *   advertisement that could not be read, is refused before anything is sent;
 * - the guard it applies: a busy conversation, a waiting approval or an
 *   unreadable pair is refused, not sent behind a turn nobody stopped;
 * - the consent it obtains: a recompile without the native dialog, or with the
 *   reader cancelling, sends nothing;
 * - the answer it reports: an unknown outcome stays unknown, a lost claim turns
 *   the answer into a stale one, and the receipt is never retold as an effect.
 *
 * The shared verbs have their own tests; what is under test here is the route
 * and the small owner that binds them to this process.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { PaneBinding } from "../conversation.js";
import {
  MAINTENANCE_COMMAND_BAD_REQUEST,
  MAINTENANCE_COMMAND_CHANNEL,
  MAINTENANCE_COMMAND_PANE_REFUSED,
  MAINTENANCE_COMMAND_STALE_CLAIM,
  MAINTENANCE_COMMAND_TARGET_NOT_CLAIMED,
  MAINTENANCE_COMMAND_UNCONFIRMED,
  createDesktopMaintenanceCommands,
  registerMaintenanceCommandIpc,
  type DesktopMaintenanceCommandDeps,
  type MaintenanceCommandIpcMain,
  type MaintenanceNativeConfirm,
} from "../maintenance-command-ipc.js";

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

/** One command the fake child recorded. */
interface Sent {
  readonly call: CommandCall;
  readonly home: string;
}

/** The fake child and the one reading every test starts from. */
interface Child {
  readonly sent: Sent[];
  readonly deps: DesktopMaintenanceCommandDeps;
}

/**
 * Build the fake child.
 *
 * @param answer the reply every call gets, or a function of the call
 * @param overrides reader overrides for one case
 * @returns the recorder and the owner deps
 */
function childOf(
  answer: CommandReply | ((call: CommandCall) => Promise<CommandReply>) = {
    ok: true,
    completion: "answered",
    data: { output: "" },
  },
  overrides: Partial<DesktopMaintenanceCommandDeps> = {},
): Child {
  const sent: Sent[] = [];

  return {
    sent,
    deps: {
      invoke: async (call) => {
        sent.push({ call, home: HOME });

        return typeof answer === "function" ? answer(call) : answer;
      },
      connection: () => ({ home: HOME, generation: GENERATION }),
      commandsOf: () => ["doctor", "reflect"],
      conversation: () => ({ streaming: false, pendingApprovals: 0 }),
      ...overrides,
    },
  };
}

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The fake `ipcMain` pair and the way a test delivers one request. */
interface FakeIpc {
  readonly main: MaintenanceCommandIpcMain;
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
      const listener = channels.get(MAINTENANCE_COMMAND_CHANNEL);

      if (listener === undefined) throw new Error("the route is not registered");

      return listener({ sender }, request);
    },
  };
}

/** A ledger that knows one sender at one generation. */
const LEDGER = {
  keyOf: (sender: unknown) => (sender === SENDER ? "sender-1" : null),
  generationOf: () => 1,
};

/** @param live the binding `resolve` answers, or `null` */
function bindingsOf(live: PaneBinding | null = PANE) {
  return {
    resolve: () => live,
  };
}

/** One route over the fakes. */
function routeOf(options: {
  readonly child: Child;
  readonly ipc?: FakeIpc;
  readonly live?: PaneBinding | null;
  readonly confirm?: MaintenanceNativeConfirm;
  readonly channel?: string;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}) {
  const ipc = options.ipc ?? ipcOf();

  const dispose = registerMaintenanceCommandIpc({
    ipc: ipc.main,
    commands: createDesktopMaintenanceCommands(options.child.deps),
    bindings: bindingsOf(options.live === undefined ? PANE : options.live),
    ledger: LEDGER,
    ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
    ...(options.channel === undefined ? {} : { channel: options.channel }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  return { ipc, dispose };
}

/** One runSlash request in the route's wire shape. */
function slashRequest(
  commandId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    verb: "runSlash",
    claim: "claim-1",
    target: TARGET,
    commandId,
    ...overrides,
  };
}

/** One recompile request in the route's wire shape. */
function recompileRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { verb: "recompile", claim: "claim-1", target: TARGET, ...overrides };
}

describe("registerMaintenanceCommandIpc", () => {
  it("registers on the module's own channel and removes it on dispose", () => {
    const ipc = ipcOf();
    const { dispose } = routeOf({ child: childOf(), ipc });

    expect(ipc.channels.has(MAINTENANCE_COMMAND_CHANNEL)).toBe(true);

    dispose();
    dispose();

    expect(ipc.removed).toEqual([MAINTENANCE_COMMAND_CHANNEL]);
  });

  it("accepts a channel override", async () => {
    const ipc = ipcOf();
    routeOf({ child: childOf(), ipc, channel: "bridge:control.test.maintenance" });

    const listener = ipc.channels.get("bridge:control.test.maintenance");

    expect(listener).toBeDefined();
    expect(ipc.channels.has(MAINTENANCE_COMMAND_CHANNEL)).toBe(false);
  });

  it("refuses a sender this process does not track", async () => {
    const { ipc } = routeOf({ child: childOf() });

    const reply = await ipc.deliver(slashRequest("doctor"), { id: 99 });

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_PANE_REFUSED });
  });

  it("refuses a request with no claim", async () => {
    const { ipc } = routeOf({ child: childOf() });

    const reply = await ipc.deliver({ verb: "runSlash", target: TARGET, commandId: "doctor" });

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_PANE_REFUSED });
  });

  it("refuses a claim that is not current in this window", async () => {
    const { ipc } = routeOf({ child: childOf(), live: null });

    const reply = await ipc.deliver(slashRequest("doctor"));

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_PANE_REFUSED });
  });

  it("refuses a target another agent owns", async () => {
    const { ipc } = routeOf({ child: childOf() });

    const reply = await ipc.deliver(
      slashRequest("doctor", { target: { ...TARGET, agentId: "agent-bo" } }),
    );

    expect(reply).toMatchObject({
      ok: false,
      code: MAINTENANCE_COMMAND_TARGET_NOT_CLAIMED,
      commandId: "doctor",
    });
  });

  it("refuses a target another conversation owns", async () => {
    const { ipc } = routeOf({ child: childOf() });

    const reply = await ipc.deliver(
      slashRequest("doctor", { target: { ...TARGET, conversationId: "conv-2" } }),
    );

    expect(reply).toMatchObject({
      ok: false,
      code: MAINTENANCE_COMMAND_TARGET_NOT_CLAIMED,
      commandId: "doctor",
    });
  });

  it("refuses a request whose verb or target cannot be read", async () => {
    const { ipc } = routeOf({ child: childOf() });

    const noVerb = await ipc.deliver({ claim: "claim-1" });
    const noTarget = await ipc.deliver({ verb: "runSlash", claim: "claim-1", commandId: "doctor" });
    const noCommand = await ipc.deliver({ verb: "runSlash", claim: "claim-1", target: TARGET });

    expect(noVerb).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
    expect(noTarget).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
    expect(noCommand).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
  });

  it("refuses a target without a usable home or generation", async () => {
    const { ipc } = routeOf({ child: childOf() });

    const noScope = await ipc.deliver(
      slashRequest("doctor", { target: { ...TARGET, scope: { home: HOME } } }),
    );
    const zero = await ipc.deliver(
      slashRequest("doctor", { target: { ...TARGET, scope: { home: HOME, generation: 0 } } }),
    );

    expect(noScope).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
    expect(zero).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
  });

  it("runs an advertised doctor and answers its receipt", async () => {
    const child = childOf(answered({ output: "" }));
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("doctor", { args: "why slow" }));

    expect(reply).toEqual({
      ok: true,
      outcome: {
        state: "completed",
        commandId: "doctor",
        output: "",
        settlement: "command-receipt",
      },
    });

    expect(child.sent).toHaveLength(1);
    expect(child.sent[0]?.call).toMatchObject({
      capability: "slash.exec",
      body: { command_id: "doctor", args: "why slow" },
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
    });
  });

  it("runs the engine's own init word and answers its receipt", async () => {
    const child = childOf(answered({ output: "Memory initialization completed" }), {
      commandsOf: () => ["doctor", "reflect", "init"],
    });
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("init"));

    // `/memory init` rides the same slash route as doctor: the page names the
    // engine's id `init`, and the engine's sentence comes back untouched.
    expect(reply).toEqual({
      ok: true,
      outcome: {
        state: "completed",
        commandId: "init",
        output: "Memory initialization completed",
        settlement: "command-receipt",
      },
    });

    expect(child.sent).toHaveLength(1);
    expect(child.sent[0]?.call).toMatchObject({
      capability: "slash.exec",
      body: { command_id: "init" },
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
    });
  });

  it("keeps the engine's refusal words for init and the shared sentence beside them", async () => {
    const sentence = "Memory initialization is unavailable while the store is locked.";
    const child = childOf(
      { ok: false, code: "REJECTED", detail: "refused by REJECTED", engineText: sentence },
      { commandsOf: () => ["init"] },
    );
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("init"));

    expect(reply).toMatchObject({
      ok: true,
      outcome: {
        state: "refused",
        code: "ENGINE_REFUSED",
        commandId: "init",
        sent: true,
        engineText: sentence,
      },
    });
  });

  it("still refuses a memory word that is not the engine's init command", async () => {
    const child = childOf(answered({ output: "" }), {
      commandsOf: () => ["doctor", "reflect", "init", "memfs"],
    });
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("memfs"));

    // The route's closed list is the trap: only `init` of the memory family has
    // an `execute_command` arm, so only `init` may cross this route.
    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
    expect(child.sent).toHaveLength(0);
  });

  it("refuses an undeclared command before the child is reached", async () => {
    const child = childOf();
    const ownIpc = ipcOf();

    registerMaintenanceCommandIpc({
      ipc: ownIpc.main,
      commands: createDesktopMaintenanceCommands({
        ...child.deps,
        commandsOf: () => ["reload"],
      }),
      bindings: bindingsOf(),
      ledger: LEDGER,
    });

    const reply = await ownIpc.deliver(slashRequest("doctor"));

    expect(reply).toMatchObject({ ok: true, outcome: { state: "refused", code: "UNDECLARED" } });
    expect(child.sent).toHaveLength(0);
  });

  it("refuses an advertisement that could not be read", async () => {
    const child = childOf(undefined, { commandsOf: () => null });
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("reflect"));

    expect(reply).toMatchObject({
      ok: true,
      outcome: { state: "refused", code: "DECLARATION_UNREADABLE" },
    });
    expect(child.sent).toHaveLength(0);
  });

  it("refuses a busy conversation and a waiting approval before any send", async () => {
    const busy = childOf(undefined, {
      conversation: () => ({ streaming: true, pendingApprovals: 0 }),
    });
    const waiting = childOf(undefined, {
      conversation: () => ({ streaming: false, pendingApprovals: 1 }),
    });

    const busyReply = await routeOf({ child: busy }).ipc.deliver(slashRequest("doctor"));
    const waitingReply = await routeOf({ child: waiting }).ipc.deliver(slashRequest("doctor"));

    expect(busyReply).toMatchObject({ ok: true, outcome: { state: "refused", code: "BUSY" } });
    expect(waitingReply).toMatchObject({
      ok: true,
      outcome: { state: "refused", code: "APPROVAL_PENDING" },
    });
    expect(busy.sent).toHaveLength(0);
    expect(waiting.sent).toHaveLength(0);
  });

  it("refuses when the conversation facts cannot be read", async () => {
    const child = childOf(undefined, { conversation: () => null });
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("doctor"));

    expect(reply).toMatchObject({
      ok: true,
      outcome: { state: "refused", code: "GUARD_UNREADABLE" },
    });
    expect(child.sent).toHaveLength(0);
  });

  it("refuses a target captured under a connection that moved", async () => {
    const child = childOf(undefined, {
      connection: () => ({ home: "dh-other", generation: GENERATION + 1 }),
    });
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("doctor"));

    expect(reply).toMatchObject({
      ok: true,
      outcome: { state: "refused", code: "STALE_CONNECTION" },
    });
    expect(child.sent).toHaveLength(0);
  });

  it("keeps an unknown outcome unknown and never retries it", async () => {
    const child = childOf(async () => {
      throw new Error("the socket is gone");
    });
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("reflect"));

    expect(reply).toMatchObject({
      ok: true,
      outcome: { state: "unknown", code: "SEND_THREW", sent: true },
    });
    expect(child.sent).toHaveLength(1);
  });

  it("refuses a recompile when this build has no native dialog", async () => {
    const child = childOf();
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(recompileRequest());

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_UNCONFIRMED });
    expect(child.sent).toHaveLength(0);
  });

  it("sends no recompile when the reader cancels the dialog", async () => {
    const child = childOf();
    const asked: unknown[] = [];
    const { ipc } = routeOf({
      child,
      confirm: async (request) => {
        asked.push(request);

        return false;
      },
    });

    const reply = await ipc.deliver(recompileRequest());

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_UNCONFIRMED });
    expect(asked).toEqual([
      {
        kind: "recompile",
        agentId: PANE.agentId,
        conversationId: PANE.conversationId,
        home: HOME,
        generation: GENERATION,
      },
    ]);
    expect(child.sent).toHaveLength(0);
  });

  it("answers a thrown dialog without sending", async () => {
    const child = childOf();
    const { ipc } = routeOf({
      child,
      confirm: async () => {
        throw new Error("the dialog could not open");
      },
    });

    const reply = await ipc.deliver(recompileRequest());

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_UNCONFIRMED });
    expect(child.sent).toHaveLength(0);
  });

  it("sends the recompile after the dialog accepted and reports the result", async () => {
    const child = childOf(answered({ result: "ok" }));
    const event: string[] = [];
    const { ipc } = routeOf({
      child,
      confirm: async () => {
        event.push("confirm");

        return true;
      },
    });

    const reply = await ipc.deliver(recompileRequest());

    expect(event).toEqual(["confirm"]);
    expect(reply).toEqual({
      ok: true,
      outcome: {
        state: "completed",
        commandId: "recompile",
        conversationId: PANE.conversationId,
        result: "ok",
        settlement: "command-receipt",
      },
    });
    expect(child.sent[0]?.call).toMatchObject({
      capability: "conversation.recompile",
      body: { conversation_id: PANE.conversationId },
    });
  });

  it("turns an answer that outlived its claim into a stale one", async () => {
    const child = childOf(answered({ output: "" }));

    let live: PaneBinding | null = PANE;
    const ipc = ipcOf();

    registerMaintenanceCommandIpc({
      ipc: ipc.main,
      commands: createDesktopMaintenanceCommands({
        ...child.deps,
        // The first resolution is the pane that asked; by the time the answer
        // arrives the claim is gone.
        invoke: async (call) => {
          live = null;

          return child.deps.invoke(call);
        },
      }),
      bindings: {
        resolve: () => live,
      },
      ledger: LEDGER,
    });

    const reply = await ipc.deliver(slashRequest("doctor"));

    expect(reply).toEqual({
      ok: false,
      code: MAINTENANCE_COMMAND_STALE_CLAIM,
      detail: "the pane claim ended before the command answered",
      commandId: "doctor",
      sent: true,
    });
    expect(child.sent).toHaveLength(1);
  });

  it("does not guard a refusal that never left this process", async () => {
    const child = childOf();
    let live: PaneBinding | null = PANE;
    const ipc = ipcOf();

    registerMaintenanceCommandIpc({
      ipc: ipc.main,
      commands: createDesktopMaintenanceCommands({
        ...child.deps,
        commandsOf: () => {
          live = null;

          return ["reload"];
        },
      }),
      bindings: {
        resolve: () => live,
      },
      ledger: LEDGER,
    });

    const reply = await ipc.deliver(slashRequest("doctor"));

    expect(reply).toMatchObject({ ok: true, outcome: { state: "refused", code: "UNDECLARED" } });
  });

  it("refuses a second command while one is in flight for the conversation", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const child = childOf(
      async () =>
        new Promise<CommandReply>((resolve) => {
          gate.release = () => resolve(answered({ output: "" }));
        }),
    );
    const { ipc } = routeOf({ child });

    const first = ipc.deliver(slashRequest("doctor"));
    const second = await ipc.deliver(slashRequest("reflect"));

    expect(second).toMatchObject({
      ok: true,
      outcome: { state: "refused", code: "ALREADY_IN_FLIGHT" },
    });

    gate.release?.();
    await first;

    expect(child.sent).toHaveLength(1);
  });

  it("refuses arguments longer than the route carries", async () => {
    const child = childOf();
    const { ipc } = routeOf({ child });

    const reply = await ipc.deliver(slashRequest("doctor", { args: "x".repeat(5000) }));

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
    expect(child.sent).toHaveLength(0);
  });

  it("answers a malformed request without throwing", async () => {
    const { ipc } = routeOf({ child: childOf() });

    const reply = await ipc.deliver("not an object");

    expect(reply).toMatchObject({ ok: false, code: MAINTENANCE_COMMAND_BAD_REQUEST });
  });
});
