import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "../command/types.js";
import type { AgentConnection } from "./agent-command-actions.js";
import {
  MAINTENANCE_FAILURE_CODES,
  MAINTENANCE_SLASH_COMMANDS,
  createMaintenanceCommandActions,
  mayClearPendingRecompile,
  type MaintenanceCommandPort,
  type MaintenanceConversationState,
  type MaintenanceTarget,
} from "./maintenance-command-actions.js";

const HOME = "home-one";
const GENERATION = 4;
const CONNECTION: AgentConnection = { home: HOME, generation: GENERATION };
const AGENT = "agent-ada";
const CONVERSATION = "conversation-1";

const TARGET: MaintenanceTarget = {
  agentId: AGENT,
  conversationId: CONVERSATION,
  scope: CONNECTION,
};

const IDLE: MaintenanceConversationState = { streaming: false, pendingApprovals: 0 };

/** An answered reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The command layer reports a written call that has no correlated answer. */
function accepted(): CommandReply {
  return { ok: true, completion: "accepted" };
}

/** One failing reply, with the engine's words when it had any. */
function refuse(
  code:
    | "COMMAND_UNKNOWN_CAPABILITY"
    | "COMMAND_CAPABILITY_UNAVAILABLE"
    | "COMMAND_SCOPE_REQUIRED"
    | "UNKNOWN_COMMAND"
    | "REJECTED"
    | "TIMEOUT"
    | "NOT_CONNECTED"
    | "SEND_FAILED"
    | "MALFORMED_RESPONSE"
    | "AUTH_FAILED",
  text?: string,
): CommandReply {
  const base = { ok: false, code, detail: `refused by ${code}` } as const;

  return text === undefined ? base : { ...base, engineText: text };
}

interface PortOptions {
  readonly answer?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly connection?: () => AgentConnection;
  readonly supportedCommands?: (agentId: string) => readonly string[] | null;
  readonly conversation?: (
    agentId: string,
    conversationId: string,
  ) => MaintenanceConversationState | null;
}

/** A maintenance port that records every call and answers from the options. */
function portOf(options: PortOptions = {}): {
  readonly port: MaintenanceCommandPort;
  readonly calls: readonly CommandCall[];
} {
  const calls: CommandCall[] = [];

  const port: MaintenanceCommandPort = {
    invoke: async (call: CommandCall): Promise<CommandReply> => {
      calls.push(call);

      if (options.answer === undefined) throw new Error("the test set up no answer");
      return options.answer(call);
    },
    connection: options.connection ?? ((): AgentConnection => CONNECTION),
    supportedCommands:
      options.supportedCommands ?? ((): readonly string[] => ["doctor", "reflect"]),
    conversation: options.conversation ?? ((): MaintenanceConversationState => IDLE),
  };

  return { port, calls };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/** One promise whose settlement the test controls. */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

describe("the maintenance slash commands", () => {
  it("dispatches doctor on the slash route with the captured pair", async () => {
    const { port, calls } = portOf({ answer: () => answered({ output: "" }) });
    const actions = createMaintenanceCommandActions(port);

    const outcome = await actions.runSlash(TARGET, "doctor", "  stuck tool  ");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      capability: "slash.exec",
      body: { command_id: "doctor", args: "stuck tool" },
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
    });
    expect(outcome).toEqual({
      state: "completed",
      commandId: "doctor",
      output: "",
      settlement: "command-receipt",
    });
  });

  it("omits an empty argument string instead of sending a blank one", async () => {
    const { port, calls } = portOf({ answer: () => answered({ output: "" }) });
    const actions = createMaintenanceCommandActions(port);

    await actions.runSlash(TARGET, "doctor");

    expect(calls[0]?.body).toEqual({ command_id: "doctor" });
  });

  it("reports a doctor receipt without inventing the diagnosis", async () => {
    const { port } = portOf({ answer: () => answered({ output: "" }) });
    const actions = createMaintenanceCommandActions(port);

    const outcome = await actions.runSlash(TARGET, "doctor");

    // The receipt says the injected turn ended; the answer itself is the
    // conversation stream, which this module does not read.
    expect(outcome.state).toBe("completed");
    expect("output" in outcome && outcome.output).toBe("");
  });

  it("passes a reflect answer through verbatim, even when it describes a refusal", async () => {
    const sentence = "Reflection needs the memory filesystem to be enabled for this agent.";
    const { port } = portOf({ answer: () => answered({ output: sentence }) });
    const actions = createMaintenanceCommandActions(port);

    const outcome = await actions.runSlash(TARGET, "reflect", "why now");

    // The engine reports several launch refusals with a successful answer. This
    // module must not parse that sentence into a verdict, so the outcome is the
    // receipt plus the engine's words and nothing else.
    expect(outcome).toEqual({
      state: "completed",
      commandId: "reflect",
      output: sentence,
      settlement: "command-receipt",
    });
  });

  it("dispatches init on the slash route under the engine's own command id", async () => {
    const { port, calls } = portOf({
      supportedCommands: () => ["doctor", "reflect", "init"],
      answer: () => answered({ output: "Memory initialization completed" }),
    });
    const actions = createMaintenanceCommandActions(port);

    const outcome = await actions.runSlash(TARGET, "init");

    // `/memory init` is the one memory word the engine runs itself: the caller
    // names the engine's id, and the answer is the engine's sentence, not one
    // this module composed while the turn ran.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      capability: "slash.exec",
      body: { command_id: "init" },
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
    });
    expect(outcome).toEqual({
      state: "completed",
      commandId: "init",
      output: "Memory initialization completed",
      settlement: "command-receipt",
    });
  });

  it("quotes the engine's own refusal for an init it declined", async () => {
    const sentence = "Memory initialization is unavailable while the store is locked.";
    const { port } = portOf({
      supportedCommands: () => ["init"],
      answer: () => refuse("REJECTED", sentence),
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "init");

    // A declined init is the engine's words, kept verbatim, plus the shared
    // sentence naming the gate: the page shows both rather than guessing.
    expect(outcome).toMatchObject({
      state: "refused",
      code: "ENGINE_REFUSED",
      commandId: "init",
      sent: true,
      engineText: sentence,
    });
  });

  it("refuses an init the runtime does not advertise, sending nothing", async () => {
    const { port, calls } = portOf({
      supportedCommands: () => ["doctor", "reflect"],
      answer: () => answered({ output: "" }),
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "init");

    expect(outcome).toMatchObject({ state: "refused", code: "UNDECLARED", sent: false });
    expect(calls).toHaveLength(0);
  });

  it("refuses when the runtime does not advertise the command", async () => {
    const { port, calls } = portOf({
      supportedCommands: () => ["reload"],
      answer: () => answered({ output: "" }),
    });
    const actions = createMaintenanceCommandActions(port);

    const outcome = await actions.runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "UNDECLARED", sent: false });
    expect(calls).toHaveLength(0);
  });

  it("refuses when the command advertisement cannot be read", async () => {
    const { port, calls } = portOf({
      supportedCommands: () => null,
      answer: () => answered({ output: "" }),
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({
      state: "refused",
      code: "DECLARATION_UNREADABLE",
      sent: false,
    });
    expect(calls).toHaveLength(0);
  });

  it("refuses a mixed advertisement rather than trusting the string half", async () => {
    const { port, calls } = portOf({
      supportedCommands: () => ["doctor", 7] as unknown as readonly string[],
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "DECLARATION_UNREADABLE" });
    expect(calls).toHaveLength(0);
  });

  it("refuses when reading the advertisement throws", async () => {
    const { port } = portOf({
      supportedCommands: () => {
        throw new Error("the device reading is not assembled");
      },
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "DECLARATION_UNREADABLE" });
  });

  it("refuses while the conversation is writing", async () => {
    const { port, calls } = portOf({
      conversation: () => ({ streaming: true, pendingApprovals: 0 }),
      answer: () => answered({ output: "" }),
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "reflect");

    expect(outcome).toMatchObject({ state: "refused", code: "BUSY", sent: false });
    expect(calls).toHaveLength(0);
  });

  it("refuses while an approval is waiting", async () => {
    const { port, calls } = portOf({
      conversation: () => ({ streaming: false, pendingApprovals: 1 }),
      answer: () => answered({ output: "" }),
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "APPROVAL_PENDING", sent: false });
    expect(calls).toHaveLength(0);
  });

  it("refuses when the busy and approval facts cannot be read", async () => {
    const { port, calls } = portOf({ conversation: () => null });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "GUARD_UNREADABLE" });
    expect(calls).toHaveLength(0);
  });

  it("refuses when the guard getter throws", async () => {
    const { port } = portOf({
      conversation: () => {
        throw new Error("the snapshot is not assembled");
      },
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "GUARD_UNREADABLE" });
  });

  it("refuses a target whose captured connection is no longer live", async () => {
    const { port, calls } = portOf({ answer: () => answered({ output: "" }) });
    const stale: MaintenanceTarget = {
      ...TARGET,
      scope: { home: HOME, generation: GENERATION - 1 },
    };

    const outcome = await createMaintenanceCommandActions(port).runSlash(stale, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "STALE_CONNECTION", sent: false });
    expect(calls).toHaveLength(0);
  });

  it("refuses when the live connection cannot be read", async () => {
    const { port } = portOf({
      connection: () => {
        throw new Error("no binding");
      },
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "refused", code: "STALE_CONNECTION" });
  });

  it("reports unknown when the connection moved while the request was in flight", async () => {
    let live = CONNECTION;
    const { port } = portOf({
      connection: () => live,
      answer: () => {
        live = { home: HOME, generation: GENERATION + 1 };
        return answered({ output: "Started a reflection pass for this conversation." });
      },
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "reflect");

    expect(outcome).toMatchObject({
      state: "unknown",
      code: "RECONNECTED",
      sent: true,
    });
  });

  it("reports a timeout as unknown, never as completed or refused", async () => {
    const { port } = portOf({ answer: () => refuse("TIMEOUT") });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "unknown", code: "NO_RECEIPT", sent: true });
  });

  it("reports a closed channel as unknown because the request may have landed", async () => {
    const { port } = portOf({ answer: () => refuse("NOT_CONNECTED") });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "unknown", code: "NO_RECEIPT" });
  });

  it("carries the engine's refusal sentence on a real refusal", async () => {
    const { port } = portOf({
      answer: () => refuse("REJECTED", "Failed: the diagnosis turn failed"),
    });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({
      state: "refused",
      code: "ENGINE_REFUSED",
      sent: true,
      engineText: "Failed: the diagnosis turn failed",
    });
  });

  it("refuses a command this build's engine does not implement", async () => {
    const { port } = portOf({ answer: () => refuse("UNKNOWN_COMMAND") });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "reflect");

    expect(outcome).toMatchObject({
      state: "refused",
      code: "CAPABILITY_UNAVAILABLE",
      sent: false,
    });
  });

  it("treats a written but unanswered call as unknown", async () => {
    const { port } = portOf({ answer: () => accepted() });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "reflect");

    expect(outcome).toMatchObject({ state: "unknown", code: "NO_RECEIPT", sent: true });
  });

  it("treats an answer without the command result text as unreadable", async () => {
    const { port } = portOf({ answer: () => answered({ output: 12 }) });

    const outcome = await createMaintenanceCommandActions(port).runSlash(TARGET, "doctor");

    expect(outcome).toMatchObject({ state: "unknown", code: "MALFORMED_RESPONSE" });
  });

  it("reports a throwing command path as unknown and frees the target", async () => {
    let attempts = 0;
    const { port } = portOf({
      answer: () => {
        attempts += 1;

        if (attempts === 1) throw new Error("the pipe is closed");
        return answered({ output: "" });
      },
    });
    const actions = createMaintenanceCommandActions(port);

    const first = await actions.runSlash(TARGET, "doctor");
    const second = await actions.runSlash(TARGET, "doctor");

    expect(first).toMatchObject({ state: "unknown", code: "SEND_THREW" });
    expect(second.state).toBe("completed");
    expect(actions.pending(TARGET)).toBeNull();
  });

  it("keeps one maintenance command in flight per conversation", async () => {
    const gate = deferred<CommandReply>();
    const { port, calls } = portOf({ answer: () => gate.promise });
    const actions = createMaintenanceCommandActions(port);

    const first = actions.runSlash(TARGET, "doctor");
    const second = await actions.runSlash(TARGET, "reflect");

    expect(second).toMatchObject({ state: "refused", code: "ALREADY_IN_FLIGHT", sent: false });
    expect(calls).toHaveLength(1);
    expect(actions.pending(TARGET)).toBe("doctor");

    gate.resolve(answered({ output: "" }));
    await first;

    expect(actions.pending(TARGET)).toBeNull();
  });

  it("treats one maintenance command as in flight for recompile too", async () => {
    const gate = deferred<CommandReply>();
    const { port } = portOf({ answer: () => gate.promise });
    const actions = createMaintenanceCommandActions(port);

    const first = actions.runSlash(TARGET, "doctor");
    const second = await actions.recompile(TARGET, { confirm: true });

    expect(second).toMatchObject({ state: "refused", code: "ALREADY_IN_FLIGHT" });

    gate.resolve(answered({ output: "" }));
    await first;
  });

  it("keeps the maintenance slash command ids as the module's whole slash surface", () => {
    expect(MAINTENANCE_SLASH_COMMANDS).toEqual(["doctor", "reflect", "init"]);
    expect(new Set(MAINTENANCE_FAILURE_CODES).size).toBe(MAINTENANCE_FAILURE_CODES.length);
  });
});

describe("the recompile verb", () => {
  it("refuses without the caller's explicit confirmation and sends nothing", async () => {
    const { port, calls } = portOf({ answer: () => answered({ result: null }) });
    const actions = createMaintenanceCommandActions(port);

    const refused = await actions.recompile(TARGET, { confirm: false });

    expect(refused).toMatchObject({ state: "refused", code: "UNCONFIRMED", sent: false });
    expect(calls).toHaveLength(0);
  });

  it("sends the recompile with the conversation id and no runtime scope", async () => {
    const { port, calls } = portOf({ answer: () => answered({ result: "Applied two changes" }) });
    const actions = createMaintenanceCommandActions(port);

    const outcome = await actions.recompile(TARGET, { confirm: true });

    expect(calls[0]).toEqual({
      capability: "conversation.recompile",
      body: { conversation_id: CONVERSATION },
    });
    expect(outcome).toEqual({
      state: "completed",
      commandId: "recompile",
      conversationId: CONVERSATION,
      result: "Applied two changes",
      settlement: "command-receipt",
    });
  });

  it("names the agent only for the implicit default conversation", async () => {
    const { port, calls } = portOf({ answer: () => answered({ result: null }) });
    const actions = createMaintenanceCommandActions(port);
    const defaultTarget: MaintenanceTarget = { ...TARGET, conversationId: "default" };

    await actions.recompile(defaultTarget, { confirm: true });

    expect(calls[0]?.body).toEqual({
      conversation_id: "default",
      body: { agent_id: AGENT },
    });
  });

  it("reports a null result as a completed receipt", async () => {
    const { port } = portOf({ answer: () => answered({ result: null }) });

    const outcome = await createMaintenanceCommandActions(port).recompile(TARGET, {
      confirm: true,
    });

    expect(outcome).toMatchObject({ state: "completed", result: null });
  });

  it("refuses while the conversation is writing", async () => {
    const { port, calls } = portOf({
      conversation: () => ({ streaming: true, pendingApprovals: 0 }),
      answer: () => answered({ result: null }),
    });

    const outcome = await createMaintenanceCommandActions(port).recompile(TARGET, {
      confirm: true,
    });

    expect(outcome).toMatchObject({ state: "refused", code: "BUSY" });
    expect(calls).toHaveLength(0);
  });

  it("refuses while an approval is waiting", async () => {
    const { port, calls } = portOf({
      conversation: () => ({ streaming: false, pendingApprovals: 2 }),
      answer: () => answered({ result: null }),
    });

    const outcome = await createMaintenanceCommandActions(port).recompile(TARGET, {
      confirm: true,
    });

    expect(outcome).toMatchObject({ state: "refused", code: "APPROVAL_PENDING" });
    expect(calls).toHaveLength(0);
  });

  it("refuses a stale target and sends nothing", async () => {
    const { port, calls } = portOf({ answer: () => answered({ result: null }) });
    const stale: MaintenanceTarget = {
      ...TARGET,
      scope: { home: "another-home", generation: GENERATION },
    };

    const outcome = await createMaintenanceCommandActions(port).recompile(stale, {
      confirm: true,
    });

    expect(outcome).toMatchObject({ state: "refused", code: "STALE_CONNECTION" });
    expect(calls).toHaveLength(0);
  });

  it("carries the engine's recompile refusal sentence", async () => {
    const { port } = portOf({ answer: () => refuse("REJECTED", "the runtime is stopping") });

    const outcome = await createMaintenanceCommandActions(port).recompile(TARGET, {
      confirm: true,
    });

    expect(outcome).toMatchObject({
      state: "refused",
      code: "ENGINE_REFUSED",
      sent: true,
      engineText: "the runtime is stopping",
    });
  });

  it("reports a recompile timeout as unknown so the marker is not cleared", async () => {
    const { port } = portOf({ answer: () => refuse("TIMEOUT") });

    const outcome = await createMaintenanceCommandActions(port).recompile(TARGET, {
      confirm: true,
    });

    expect(outcome).toMatchObject({ state: "unknown", code: "NO_RECEIPT", sent: true });
    expect(mayClearPendingRecompile(outcome)).toBe(false);
  });

  it("treats a recompile answer with no readable result as unknown", async () => {
    const { port } = portOf({ answer: () => answered({}) });

    const outcome = await createMaintenanceCommandActions(port).recompile(TARGET, {
      confirm: true,
    });

    expect(outcome).toMatchObject({ state: "unknown", code: "MALFORMED_RESPONSE" });
    expect(mayClearPendingRecompile(outcome)).toBe(false);
  });

  it("allows the pending marker to clear only on a completed receipt", async () => {
    const { port } = portOf({
      answer: (call) =>
        call.capability === "conversation.recompile"
          ? answered({ result: null })
          : answered({ output: "" }),
    });
    const actions = createMaintenanceCommandActions(port);

    const completed = await actions.recompile(TARGET, { confirm: true });
    const refused = await actions.recompile(TARGET, { confirm: false });

    expect(mayClearPendingRecompile(completed)).toBe(true);
    expect(mayClearPendingRecompile(refused)).toBe(false);
  });
});
