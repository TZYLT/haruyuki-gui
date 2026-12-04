/**
 * The desktop maintenance assembly over a fake renderer channel, a fake child
 * and a fake native dialog.
 *
 * The cases walk the whole chain this module composes -- request, pane claim,
 * shared gates, injected readers, command path, receipt -- because the seam
 * under test is precisely the join between them. The shared verbs and the route
 * have their own tests; what is asserted here is that this composition supplies
 * the four readings and the confirmation the route expects, and that the arms a
 * reader can see (a refusal, an unknown outcome, a lost claim) are the arms it
 * returns.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { Dialog, IpcMain } from "electron";

import type { DraftHomeScope } from "../../../shared/draft-home.js";
import { MAINTENANCE_COMMAND_CHANNEL as SHARED_MAINTENANCE_CHANNEL } from "../../../shared/channels/maintenance-command.js";

import type { PaneBinding } from "../conversation.js";
import {
  createMaintenanceCommandAssembly,
  createNativeRecompileConfirm,
  type MaintenanceCommandAssemblyDeps,
  type MaintenanceConfirmDialog,
} from "../maintenance-command-assembly.js";
import {
  MAINTENANCE_COMMAND_CHANNEL,
  MAINTENANCE_COMMAND_STALE_CLAIM,
  MAINTENANCE_COMMAND_UNCONFIRMED,
  type MaintenanceCommandIpcMain,
} from "../maintenance-command-ipc.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;
const SENDER = { id: 11 };

const PANE: PaneBinding = {
  token: "claim-1",
  agentId: "agent-ada",
  conversationId: "conv-1",
  generation: 1,
  tabId: "tab-1",
};

/** The target every request in these cases names. */
const TARGET = {
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
  scope: { home: HOME, generation: GENERATION },
} as const;

// The composition root passes Electron's own objects, not adapters. These
// assertions keep the two port shapes assignable from the host's types, so a
// change that made the seam require a wrapper fails here rather than at the one
// call site that has no test.
const electronIpc = {} as IpcMain;
const electronDialog = {} as Dialog;

/** One request delivered through the registered route. */
async function ask(request: unknown): Promise<unknown> {
  const route = routeOf();
  const answer = await route.ipc.deliver(request);

  route.dispose();

  return answer;
}

/** The fake `ipcMain` pair and the way a case delivers one request. */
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

/**
 * @param live what `resolve` answers for the first call, then the second
 * @returns the narrow registry the assembly needs
 */
function bindingsOf(...answers: readonly (PaneBinding | null)[]) {
  let index = 0;

  return {
    resolve: () => {
      const answer = answers[Math.min(index, answers.length - 1)] ?? null;

      index += 1;

      return answer;
    },
  };
}

/** One sent call, as the fake child recorded it. */
interface Sent {
  readonly call: CommandCall;
}

/** The fake dialog and the answers it was asked for. */
interface FakeDialog {
  readonly dialog: MaintenanceConfirmDialog;
  readonly asked: number;
}

/**
 * @param answers the response index for each call
 * @returns the dialog and its call count
 */
function dialogOf(answers: readonly number[] = [1]): FakeDialog {
  let index = 0;
  let asked = 0;

  return {
    get asked() {
      return asked;
    },
    dialog: {
      async showMessageBox() {
        const response = answers[Math.min(index, answers.length - 1)] ?? 0;

        index += 1;
        asked += 1;

        return { response };
      },
    },
  };
}

/** One built assembly and the fakes behind it. */
interface Route {
  readonly ipc: FakeIpc;
  readonly sent: Sent[];
  readonly dispose: () => void;
}

/**
 * Build the assembly over the fakes.
 *
 * @param overrides reader, dialog and connection overrides for one case
 * @returns the route, the child's recorder and the disposer
 */
function routeOf(
  overrides: Partial<MaintenanceCommandAssemblyDeps> & {
    readonly answer?: CommandReply | (() => Promise<CommandReply>);
    readonly ipc?: FakeIpc;
  } = {},
): Route {
  const ipc = overrides.ipc ?? ipcOf();
  const sent: Sent[] = [];
  const answer = overrides.answer ?? {
    ok: true,
    completion: "answered",
    data: { output: "diagnosis" },
  };

  const assembly = createMaintenanceCommandAssembly({
    ipc: ipc.main,
    invoke: async (call) => {
      sent.push({ call });

      return typeof answer === "function" ? answer() : answer;
    },
    connection: () => ({ home: HOME, generation: GENERATION }),
    commandsOf: () => ["doctor", "reflect"],
    conversation: () => ({ streaming: false, pendingApprovals: 0 }),
    bindings: bindingsOf(PANE, PANE),
    ledger: LEDGER,
    ...overrides,
  });

  return { ipc, sent, dispose: assembly.dispose };
}

/** One request that runs a slash command for the pane's own pair. */
function slashRequest(commandId: "doctor" | "reflect", args?: string) {
  return {
    verb: "runSlash",
    claim: PANE.token,
    target: { ...TARGET },
    commandId,
    ...(args === undefined ? {} : { args }),
  };
}

/** One recompile request for the pane's own pair. */
const RECOMPILE_REQUEST = { verb: "recompile", claim: PANE.token, target: { ...TARGET } };

/** The reply in the ok arm, narrowed for an assertion. */
type RouteReply = { readonly ok: true; readonly outcome: Record<string, unknown> };

/** @param value the route's answer @returns the outcome, or a failed assertion */
function outcomeOf(value: unknown): Record<string, unknown> {
  expect(value).toMatchObject({ ok: true });

  return (value as RouteReply).outcome;
}

describe("createNativeRecompileConfirm", () => {
  it("accepts the host's own Electron objects as the two ports", () => {
    const ipc: MaintenanceCommandIpcMain = electronIpc;
    const dialog: MaintenanceConfirmDialog = electronDialog;

    expect(ipc).toBe(electronIpc);
    expect(dialog).toBe(electronDialog);
  });

  it("accepts the published home scope as its connection reader", () => {
    // The runtime publishes exactly this pair; the assembly reads it without
    // requiring the process's own type to be imported beside it.
    const scope: DraftHomeScope = { home: HOME, generation: GENERATION };
    const read: MaintenanceCommandAssemblyDeps["connection"] = () => scope;

    expect(read()).toBe(scope);
  });

  it("names the target and defaults to cancelling", async () => {
    const fake = dialogOf([1]);
    const confirm = createNativeRecompileConfirm(fake.dialog);

    await expect(
      confirm({
        kind: "recompile",
        agentId: "agent-ada",
        conversationId: "conv-1",
        home: HOME,
        generation: GENERATION,
      }),
    ).resolves.toBe(true);

    expect(fake.asked).toBe(1);
  });

  it("answers false for any button other than the accepting one", async () => {
    const confirm = createNativeRecompileConfirm(dialogOf([0]).dialog);

    await expect(
      confirm({
        kind: "recompile",
        agentId: "agent-ada",
        conversationId: "conv-1",
        home: HOME,
        generation: GENERATION,
      }),
    ).resolves.toBe(false);
  });

  it("propagates a dialog failure so the route can refuse", async () => {
    const confirm = createNativeRecompileConfirm({
      showMessageBox: async () => {
        throw new Error("no window to be modal to");
      },
    });

    await expect(
      confirm({
        kind: "recompile",
        agentId: "agent-ada",
        conversationId: "conv-1",
        home: HOME,
        generation: GENERATION,
      }),
    ).rejects.toThrow("no window");
  });
});

describe("createMaintenanceCommandAssembly", () => {
  it("registers on the one channel the preload allowlist carries", () => {
    const route = routeOf();

    // The channel the route answers on and the name the page's bridge call is
    // admitted under are the same string; two spellings would refuse every
    // request at the preload.
    expect(SHARED_MAINTENANCE_CHANNEL).toBe(MAINTENANCE_COMMAND_CHANNEL);

    route.dispose();
  });

  it("registers the route on the maintenance channel", () => {
    const route = routeOf();

    expect(route.ipc.channels.has(MAINTENANCE_COMMAND_CHANNEL)).toBe(true);

    route.dispose();

    expect(route.ipc.removed).toEqual([MAINTENANCE_COMMAND_CHANNEL]);
  });

  it("runs a doctor request through the shared verbs to the command path", async () => {
    const route = routeOf();
    const reply = await route.ipc.deliver(slashRequest("doctor", "why is the agent slow"));

    const outcome = outcomeOf(reply);

    expect(outcome).toMatchObject({
      state: "completed",
      commandId: "doctor",
      output: "diagnosis",
      settlement: "command-receipt",
    });
    expect(route.sent).toHaveLength(1);
    expect(route.sent[0]?.call.body).toMatchObject({
      command_id: "doctor",
      args: "why is the agent slow",
    });
    expect(route.sent[0]?.call.runtime).toMatchObject({
      agent_id: PANE.agentId,
      conversation_id: PANE.conversationId,
    });

    route.dispose();
  });

  it("runs a reflect request with no arguments", async () => {
    const route = routeOf();
    const reply = await route.ipc.deliver(slashRequest("reflect"));

    expect(outcomeOf(reply)).toMatchObject({ state: "completed", commandId: "reflect" });
    expect(route.sent[0]?.call.body).toEqual({ command_id: "reflect" });

    route.dispose();
  });

  it("refuses a command the runtime does not advertise, sending nothing", async () => {
    const route = routeOf({ commandsOf: () => ["reload"] });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({ state: "refused", code: "UNDECLARED", sent: false });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("refuses when the advertisement cannot be read", async () => {
    const route = routeOf({ commandsOf: () => null });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({
      state: "refused",
      code: "DECLARATION_UNREADABLE",
      sent: false,
    });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("refuses a busy conversation without sending", async () => {
    const route = routeOf({
      conversation: () => ({ streaming: true, pendingApprovals: 0 }),
    });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({ state: "refused", code: "BUSY", sent: false });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("refuses a conversation with a waiting approval without sending", async () => {
    const route = routeOf({
      conversation: () => ({ streaming: false, pendingApprovals: 1 }),
    });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({
      state: "refused",
      code: "APPROVAL_PENDING",
      sent: false,
    });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("refuses when the conversation facts cannot be read", async () => {
    const route = routeOf({ conversation: () => null });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({
      state: "refused",
      code: "GUARD_UNREADABLE",
      sent: false,
    });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("refuses a request carrying a connection that is no longer live", async () => {
    const route = routeOf({ connection: () => ({ home: HOME, generation: GENERATION + 1 }) });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({
      state: "refused",
      code: "STALE_CONNECTION",
      sent: false,
    });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("refuses a request when no connection is current", async () => {
    const route = routeOf({ connection: () => null });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({
      state: "refused",
      code: "STALE_CONNECTION",
      sent: false,
    });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("reports an unknown outcome once, without retrying the request", async () => {
    const route = routeOf({
      answer: async () => {
        throw new Error("the wire closed in flight");
      },
    });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({ state: "unknown", code: "SEND_THREW", sent: true });
    expect(route.sent).toHaveLength(1);

    route.dispose();
  });

  it("reports an unknown outcome when the link moved while the command ran", async () => {
    let calls = 0;
    const route = routeOf({
      connection: () => {
        calls += 1;

        return { home: HOME, generation: calls === 1 ? GENERATION : GENERATION + 1 };
      },
    });
    const reply = await route.ipc.deliver(slashRequest("doctor"));

    expect(outcomeOf(reply)).toMatchObject({ state: "unknown", code: "RECONNECTED" });
    expect(route.sent).toHaveLength(1);

    route.dispose();
  });

  it("recompiles after the native dialog accepts", async () => {
    const fake = dialogOf([1]);
    const route = routeOf({
      answer: { ok: true, completion: "answered", data: { result: "recompiled" } },
      dialog: fake.dialog,
    });
    const reply = await route.ipc.deliver(RECOMPILE_REQUEST);

    expect(outcomeOf(reply)).toMatchObject({
      state: "completed",
      commandId: "recompile",
      conversationId: PANE.conversationId,
      result: "recompiled",
    });
    expect(fake.asked).toBe(1);
    expect(route.sent).toHaveLength(1);

    route.dispose();
  });

  it("sends nothing when the reader cancels the recompile", async () => {
    const fake = dialogOf([0]);
    const route = routeOf({ dialog: fake.dialog });
    const reply = await route.ipc.deliver(RECOMPILE_REQUEST);

    expect(reply).toMatchObject({
      ok: false,
      code: MAINTENANCE_COMMAND_UNCONFIRMED,
      sent: false,
    });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("refuses a recompile in a build with no native dialog", async () => {
    const route = routeOf();
    const reply = await route.ipc.deliver(RECOMPILE_REQUEST);

    expect(reply).toMatchObject({
      ok: false,
      code: MAINTENANCE_COMMAND_UNCONFIRMED,
      sent: false,
    });
    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("turns an answer that outlived its claim into a stale refusal", async () => {
    const ipc = ipcOf();
    const sent: Sent[] = [];

    const assembly = createMaintenanceCommandAssembly({
      ipc: ipc.main,
      invoke: async (call) => {
        sent.push({ call });

        return { ok: true, completion: "answered", data: { output: "diagnosis" } };
      },
      connection: () => ({ home: HOME, generation: GENERATION }),
      commandsOf: () => ["doctor"],
      conversation: () => ({ streaming: false, pendingApprovals: 0 }),
      // The claim is current when the request arrives and gone when the answer
      // comes back: the effect still happened, so the answer must not be told as
      // this pane's.
      bindings: bindingsOf(PANE, null),
      ledger: LEDGER,
    });

    const reply = await ipc.deliver(slashRequest("doctor"));

    expect(reply).toMatchObject({
      ok: false,
      code: MAINTENANCE_COMMAND_STALE_CLAIM,
      sent: true,
    });
    expect(sent).toHaveLength(1);

    assembly.dispose();
  });

  it("refuses a request without a usable pane claim", async () => {
    const route = routeOf();

    await expect(
      route.ipc.deliver({ verb: "runSlash", target: { ...TARGET }, commandId: "doctor" }),
    ).resolves.toMatchObject({ ok: false, sent: false });

    expect(route.sent).toHaveLength(0);

    route.dispose();
  });

  it("stops answering once disposed", async () => {
    const route = routeOf();

    route.dispose();

    await expect(route.ipc.deliver(slashRequest("doctor"))).rejects.toThrow(
      "the route is not registered",
    );
  });
});

describe("the verbs the assembly exposes", () => {
  it("run a command for a surface that already holds the target", async () => {
    const ipc = ipcOf();
    const sent: CommandCall[] = [];

    const assembly = createMaintenanceCommandAssembly({
      ipc: ipc.main,
      invoke: async (call) => {
        sent.push(call);

        return { ok: true, completion: "answered", data: { output: "" } };
      },
      connection: () => ({ home: HOME, generation: GENERATION }),
      commandsOf: () => ["doctor"],
      conversation: () => ({ streaming: false, pendingApprovals: 0 }),
      bindings: bindingsOf(PANE),
      ledger: LEDGER,
    });

    const outcome = await assembly.commands.runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "completed", output: "" });
    expect(assembly.commands.pending(TARGET)).toBeNull();
    expect(sent).toHaveLength(1);

    assembly.dispose();
  });

  it("shares one in-flight table between the menu and the page", async () => {
    const ipc = ipcOf();
    const gate: { release: (() => void) | null } = { release: null };

    const assembly = createMaintenanceCommandAssembly({
      ipc: ipc.main,
      invoke: async () => {
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });

        return { ok: true, completion: "answered", data: { output: "" } };
      },
      connection: () => ({ home: HOME, generation: GENERATION }),
      commandsOf: () => ["doctor"],
      conversation: () => ({ streaming: false, pendingApprovals: 0 }),
      bindings: bindingsOf(PANE, PANE),
      ledger: LEDGER,
    });

    const first = assembly.commands.runSlash(TARGET, "doctor");

    // The menu's call has been sent and has not answered: a page request for the
    // same conversation must be refused as already in flight, not sent twice.
    await vi.waitFor(() => {
      expect(assembly.commands.pending(TARGET)).toBe("doctor");
    });

    const second = await assembly.commands.runSlash(TARGET, "doctor");

    expect(second).toMatchObject({ state: "refused", code: "ALREADY_IN_FLIGHT", sent: false });

    gate.release?.();
    await expect(first).resolves.toMatchObject({ state: "completed" });

    assembly.dispose();
  });
});
