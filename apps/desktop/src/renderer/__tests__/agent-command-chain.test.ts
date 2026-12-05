/**
 * The desktop agent commands, end to end over the wire.
 *
 * Why this test crosses layers
 *   The pieces that make one command work are the renderer's transport, the
 *   narrow request it composes, the main process's claim check, the owner over
 *   its three ports, the shared verbs and the engine dispatch. A test of any one
 *   of them proves only that its half is internally consistent; the failures
 *   this feature actually has are disagreements between the halves -- a claim
 *   the owner never sees, a verb whose answer the surface drops, a confirmation
 *   nobody was asked for. The harness here is deliberately the real modules on
 *   both sides of a fake `ipcMain`, with a synthetic engine and one preference
 *   store, so those disagreements fail the test.
 *
 * What is synthetic and what is real
 *   Real: the renderer transport module, this window's wiring, the claim-only
 *   route, the ask route, the owner and every shared verb it calls. Synthetic:
 *   the engine (three capability replies over one listing), the preference store
 *   (a map with the same three members), the returns the transport would use
 *   (`confirm`/`choose` reach the ask route, which is real, but the platform
 *   dialog is a recorder) and the claim registry (one pane, held or lost).
 */

import { describe, expect, it } from "vitest";
import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { ConversationCommandTransport } from "@haruyuki/ui";

import {
  AGENT_COMMAND_ASK_CHANNEL as MAIN_ASK_CHANNEL,
  createAgentCommandAssembly,
  preferencePortOf,
  registerAgentCommandAskIpc,
  type AgentAskDialogPort,
} from "../../main/runtime/agent-command-assembly.js";
import { AGENT_COMMAND_CHANNEL as MAIN_COMMAND_CHANNEL } from "../../main/agent-command-owner.js";
import type { AgentCommandIpcMain } from "../../main/runtime/agent-command-ipc.js";
import type { PaneBinding } from "../../main/runtime/conversation.js";
import {
  AGENT_COMMAND_ASK_CHANNEL,
  AGENT_COMMAND_CHANNEL,
  buildWindowAgentCommandTransport,
} from "../agent-command-transport-wiring.js";
import { mergeConversationCommandTransports } from "../agent-command-transport-merge.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;
const CLAIM = "claim-1";
const SENDER = { id: 7 };

interface EngineRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
}

const ADA: EngineRecord = { id: "agent-ada", name: "Ada", description: "writes tests" };
const BO: EngineRecord = { id: "agent-bo", name: "Bo", description: null };

const PANE: PaneBinding = {
  token: CLAIM,
  agentId: "agent-ada",
  conversationId: "default",
  generation: 1,
  tabId: "tab-1",
};

/** One refusal a test wants the synthetic engine to give to a write. */
interface EngineRefusal {
  readonly detail: string;
  readonly engineText?: string;
}

/** The synthetic engine: one listing, one read-back, one patch. */
function engineOf(
  initial: readonly EngineRecord[],
  refuseUpdate?: EngineRefusal,
): {
  readonly records: readonly EngineRecord[];
  readonly calls: readonly CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
} {
  const state = { records: [...initial] };
  const calls: CommandCall[] = [];

  return {
    get records() {
      return state.records;
    },
    calls,
    invoke: async (call) => {
      calls.push(call);

      switch (call.capability) {
        case "agent.list":
          return { ok: true, completion: "answered", data: { agents: state.records } };
        case "agent.get": {
          const agent = state.records.find((record) => record.id === call.body["agent_id"]);

          return agent === undefined
            ? { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "no such agent" }
            : { ok: true, completion: "answered", data: { agent } };
        }
        case "agent.update": {
          if (refuseUpdate !== undefined) {
            return refuseUpdate.engineText === undefined
              ? { ok: false, code: "REJECTED", detail: refuseUpdate.detail }
              : {
                  ok: false,
                  code: "REJECTED",
                  detail: refuseUpdate.detail,
                  engineText: refuseUpdate.engineText,
                };
          }

          const patch = call.body["body"];
          const fields = typeof patch === "object" && patch !== null ? patch : {};

          state.records = state.records.map((record) =>
            record.id === call.body["agent_id"]
              ? { ...record, ...(fields as typeof record) }
              : record,
          );

          return { ok: true, completion: "accepted" };
        }
        default:
          throw new Error(`the test engine has no ${call.capability}`);
      }
    },
  };
}

/** One answer the fake bridge carried back, by channel. */
interface BridgeReply {
  readonly channel: string;
  readonly answer: unknown;
}

/** What one chain harness holds. */
interface Chain {
  readonly engine: ReturnType<typeof engineOf>;
  readonly pressed: readonly number[];
  readonly dialogs: readonly string[];
  readonly replies: readonly BridgeReply[];
  readonly transport: ReturnType<typeof buildWindowAgentCommandTransport>;
  press(response: number): void;
  loseClaim(): void;
  move(next: { home: string; generation: number } | null): void;
  failDispatch(): void;
  pinned(): unknown;
}

/**
 * Assemble the real chain behind one pane.
 *
 * @param options the pinned set, the agent and the dialog answers
 * @returns the chain and the handles a test needs
 */
function chainOf(
  options: {
    readonly pinned?: readonly string[];
    readonly initial?: readonly EngineRecord[];
    readonly dialogAnswer?: number;
    readonly refuseUpdate?: EngineRefusal;
  } = {},
): Chain {
  const engine = engineOf(options.initial ?? [ADA, BO], options.refuseUpdate);
  const values = new Map<string, unknown>(
    options.pinned === undefined ? [] : [["pin.agents", [...options.pinned]]],
  );
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
  const pressed: number[] = [];
  const dialogs: string[] = [];
  const replies: BridgeReply[] = [];
  const state = {
    claim: PANE as PaneBinding | null,
    connection: { home: HOME, generation: GENERATION } as {
      home: string;
      generation: number;
    } | null,
    dispatchFails: false,
    dialogAnswer: options.dialogAnswer ?? 1,
  };

  const ipc: AgentCommandIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };

  const dialog: AgentAskDialogPort = {
    showMessageBox: async (question) => {
      dialogs.push(question.message);

      return { response: state.dialogAnswer };
    },
  };

  createAgentCommandAssembly({
    ipc,
    invoke: async (call) => {
      if (state.dispatchFails) throw new Error("the dispatcher is gone");

      return engine.invoke(call);
    },
    preferences: preferencePortOf({
      get: (key) => values.get(key),
      set: (key, value) => {
        values.set(key, value);
      },
      delete: (key) => {
        values.delete(key);
      },
    }),
    connection: () => state.connection,
    bindings: { resolve: () => state.claim },
    ledger: { keyOf: () => "win-1", generationOf: () => 1 },
  });

  registerAgentCommandAskIpc({
    ipc,
    dialog,
    bindings: { resolve: () => state.claim },
    ledger: { keyOf: () => "win-1", generationOf: () => 1 },
  });

  const bridge = {
    invoke: async (channel: string, payload?: unknown): Promise<unknown> => {
      const handler = handlers.get(channel);

      if (handler === undefined) throw new Error(`nothing answers ${channel}`);

      const answer = await handler({ sender: SENDER }, payload);

      replies.push({ channel, answer });

      return answer;
    },
  };

  const transport = buildWindowAgentCommandTransport({
    bridge,
    claim: () => (state.claim === null ? null : CLAIM),
    currentAgentId: () => "agent-ada",
    agentId: "agent-ada",
    home: HOME,
    generation: GENERATION,
  });

  return {
    engine,
    pressed,
    dialogs,
    replies,
    transport,
    press: (response) => {
      pressed.push(response);
      state.dialogAnswer = response;
    },
    loseClaim: () => {
      state.claim = null;
    },
    move: (next) => {
      state.connection = next;
    },
    failDispatch: () => {
      state.dispatchFails = true;
    },
    pinned: () => values.get("pin.agents"),
  };
}

/**
 * The last answer the command route gave this chain.
 *
 * @param chain the harness
 * @returns the raw answer, still untrusted
 */
function lastCommandAnswer(chain: Chain): unknown {
  for (let index = chain.replies.length - 1; index >= 0; index -= 1) {
    const entry = chain.replies[index];

    if (entry !== undefined && entry.channel === AGENT_COMMAND_CHANNEL) return entry.answer;
  }

  return undefined;
}

describe("the agent command chain", () => {
  it("names the same two channels on both sides of the bridge", () => {
    expect(AGENT_COMMAND_CHANNEL).toBe(MAIN_COMMAND_CHANNEL);
    expect(AGENT_COMMAND_ASK_CHANNEL).toBe(MAIN_ASK_CHANNEL);
    expect(AGENT_COMMAND_CHANNEL).toBe("bridge:control.agent.command");
    expect(AGENT_COMMAND_ASK_CHANNEL).toBe("bridge:control.agent.ask");
  });

  it("reads the directory the engine lists", async () => {
    const chain = chainOf();

    const result = await chain.transport.run("agent list", "");

    expect(result).toEqual({ kind: "completed", output: "Ada, Bo" });
    expect(chain.engine.calls.map((call) => call.capability)).toEqual(["agent.list"]);
  });

  it("shows the read-back name after a rename, not just that it finished", async () => {
    const chain = chainOf();

    const result = await chain.transport.run("agent rename", "Ada Lovelace");

    expect(result).toEqual({ kind: "completed", output: "Ada Lovelace" });
    expect(chain.engine.records.find((agent) => agent.id === "agent-ada")?.name).toBe(
      "Ada Lovelace",
    );
    expect(
      chain.transport.directory()?.agents.find((agent) => agent.id === "agent-ada")?.name,
    ).toBe("Ada Lovelace");
  });

  it("shows the pinned names after a pin, and stores the pin once", async () => {
    const chain = chainOf();

    const result = await chain.transport.run("agent pin", "");

    expect(result).toEqual({ kind: "completed", output: "Ada" });
    expect(chain.pinned()).toEqual(["agent-ada"]);
  });

  it("refuses a profile save nobody confirmed and writes nothing", async () => {
    const chain = chainOf();
    chain.press(0);

    const result = await chain.transport.run("agent profile", "save Lovelace");

    expect(result).toEqual({ kind: "refused", reason: null });
    expect(chain.dialogs).toHaveLength(1);
    expect(chain.engine.calls.some((call) => call.capability === "agent.update")).toBe(false);
    expect(chain.pinned()).toBeUndefined();
  });

  it("renames then pins a confirmed profile save and shows the pinned name", async () => {
    const chain = chainOf();
    chain.press(1);

    const result = await chain.transport.run("agent profile", "save Lovelace");

    expect(result).toEqual({ kind: "completed", output: "Lovelace" });
    expect(chain.engine.records.find((agent) => agent.id === "agent-ada")?.name).toBe("Lovelace");
    expect(chain.pinned()).toEqual(["agent-ada"]);
  });

  it("asks a native pick when a profile load names none, and shows the located agent", async () => {
    const chain = chainOf({ pinned: ["agent-ada", "agent-bo"], dialogAnswer: 2 });

    const result = await chain.transport.run("agent profile", "load");

    expect(chain.dialogs).toHaveLength(1);
    expect(chain.dialogs[0]).toContain("saved profile");
    expect(result).toEqual({ kind: "completed", output: "Bo" });
  });

  it("keeps the picker's cancellation as a refusal with nothing sent", async () => {
    const chain = chainOf({ pinned: ["agent-ada"], dialogAnswer: 0 });

    const result = await chain.transport.run("agent profile", "delete");

    expect(result).toEqual({ kind: "refused", reason: null });
    expect(chain.pinned()).toEqual(["agent-ada"]);
  });

  it("refuses a command whose pane claim this window no longer holds", async () => {
    const chain = chainOf();
    chain.loseClaim();

    const result = await chain.transport.run("agent list", "");

    expect(result.kind).toBe("refused");
  });

  it("reports a write against a connection that has moved as a refusal with the owner's sentence", async () => {
    const chain = chainOf();
    chain.move({ home: HOME, generation: GENERATION + 1 });

    const result = await chain.transport.run("agent rename", "Ada Lovelace");

    expect(result.kind).toBe("refused");
    expect(result.kind === "refused" ? result.reason : null).toContain("no longer current");
    expect(chain.engine.calls).toEqual([]);
  });

  it("reports a dropped connection as a refusal, not as a completion", async () => {
    const chain = chainOf();
    chain.move(null);

    const result = await chain.transport.run("agent pin", "");

    expect(result.kind).toBe("refused");
    expect(chain.pinned()).toBeUndefined();
  });

  it("carries the engine's own sentence to the receipt as a field of its own", async () => {
    const chain = chainOf({
      refuseUpdate: {
        detail: "the engine refused the write",
        engineText: "another agent already uses that name",
      },
    });

    const result = await chain.transport.run("agent rename", "Grace");
    const answer = lastCommandAnswer(chain);

    expect(answer).toMatchObject({
      ok: false,
      code: "REFUSED",
      engineText: "another agent already uses that name",
    });
    expect(result).toEqual({ kind: "refused", reason: "another agent already uses that name" });
  });

  it("falls back to the detail when an older answer carries no engine sentence", async () => {
    const chain = chainOf({ refuseUpdate: { detail: "the engine refused the rename" } });

    const result = await chain.transport.run("agent rename", "Grace");
    const answer = lastCommandAnswer(chain);

    expect(answer).toMatchObject({ ok: false, code: "REFUSED" });
    expect(typeof answer === "object" && answer !== null && "engineText" in answer).toBe(false);
    expect(result).toEqual({ kind: "refused", reason: "the engine refused the rename" });
  });

  it("reports a dispatcher that threw as a refusal carrying the route's sentence", async () => {
    const chain = chainOf();
    chain.failDispatch();

    const result = await chain.transport.run("agent list", "");

    // The route caught the throw and answered its own `UNREADABLE`, so the page
    // gets a refusal with a reason rather than an arm claiming nothing ran.
    expect(result.kind).toBe("refused");
    expect(result.kind === "refused" ? result.reason : null).toBe("the dispatcher is gone");
  });

  it("advertises the extension paths for a complete binding", () => {
    const chain = chainOf();

    // The three engine verbs are wired to the main process's own extension
    // routes, and every one of them is fenced on the confirmed binding, so a
    // complete binding advertises all three.
    expect(chain.transport.supports("agent personality")).toBe(true);
    expect(chain.transport.supports("agent system")).toBe(true);
    expect(chain.transport.supports("agent toolset")).toBe(true);
    expect(chain.transport.supports("agent list")).toBe(true);
  });
});

describe("mergeConversationCommandTransports", () => {
  /** @param path one path @returns a transport that answers only that path */
  const one = (path: string, label: string): ConversationCommandTransport => ({
    scopeKey: label,
    supports: (candidate) => candidate === path,
    run: async () => ({ kind: "completed", output: label }),
  });

  it("answers nothing when neither transport exists", () => {
    expect(mergeConversationCommandTransports(undefined, undefined)).toBeUndefined();
  });

  it("keeps the session transport's key and words and unions the paths", () => {
    const merged = mergeConversationCommandTransports(
      one("session new", "session"),
      one("agent list", "agent"),
    );

    expect(merged?.scopeKey).toBe("session");
    expect(merged?.supports("session new")).toBe(true);
    expect(merged?.supports("agent list")).toBe(true);
    expect(merged?.supports("agent pinned")).toBe(false);
  });

  it("runs each path through the transport that advertises it", async () => {
    const merged = mergeConversationCommandTransports(
      one("session new", "session"),
      one("agent list", "agent"),
    );

    expect(await merged?.run("session new", "")).toEqual({ kind: "completed", output: "session" });
    expect(await merged?.run("agent list", "")).toEqual({ kind: "completed", output: "agent" });
  });

  it("lets the agent transport own the slot when the pane has no session verbs", () => {
    const merged = mergeConversationCommandTransports(undefined, one("agent list", "agent"));

    expect(merged?.scopeKey).toBe("agent");
    expect(merged?.supports("agent list")).toBe(true);
  });
});
