import { describe, expect, it } from "vitest";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  AGENT_COMMAND_ASK_CHANNEL,
  createAgentCommandAssembly,
  createPublishedConnection,
  preferencePortOf,
  registerAgentCommandAskIpc,
  type AgentAskDialogPort,
} from "../agent-command-assembly.js";
import { AGENT_COMMAND_CHANNEL } from "../../agent-command-owner.js";
import type { AgentCommandIpcMain } from "../agent-command-ipc.js";
import type { PaneBinding } from "../conversation.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;
const SENDER = { id: 7 };
const CLAIM = "claim-1";

const ADA = { id: "agent-ada", name: "Ada", description: "writes tests" } as const;
const BO = { id: "agent-bo", name: "Bo", description: null } as const;

const PANE: PaneBinding = {
  token: CLAIM,
  agentId: "agent-ada",
  conversationId: "default",
  generation: 1,
  tabId: "tab-1",
};

/** The synthetic engine: a listing, a read-back and a patch, nothing else. */
interface EngineRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
}

interface Engine {
  readonly records: readonly EngineRecord[];
  readonly calls: CommandCall[];
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
}

/**
 * Build the engine a real dispatch would reach.
 *
 * @param records the agents this home lists
 * @returns the engine, its calls and its invoker
 */
function engineOf(records: readonly EngineRecord[]): Engine {
  const state = { records: [...records] };
  const calls: CommandCall[] = [];

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    switch (call.capability) {
      case "agent.list":
        return { ok: true, completion: "answered", data: { agents: state.records } };
      case "agent.get": {
        const id = call.body["agent_id"];
        const agent = state.records.find((record) => record.id === id);

        return agent === undefined
          ? { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "no such agent" }
          : { ok: true, completion: "answered", data: { agent } };
      }
      case "agent.update": {
        const id = call.body["agent_id"];
        const patch = call.body["body"];
        const fields = typeof patch === "object" && patch !== null ? patch : {};

        state.records = state.records.map((record) =>
          record.id === id ? { ...record, ...(fields as Record<string, unknown>) } : record,
        );

        return { ok: true, completion: "accepted" };
      }
      default:
        throw new Error(`the test engine has no ${call.capability}`);
    }
  };

  return {
    get records() {
      return state.records;
    },
    calls,
    invoke,
  };
}

/** A preference store over a map: the same three members the shell's store has. */
interface PreferenceStore {
  readonly values: Map<string, unknown>;
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
}

/** @param initial the keys already stored @returns the store */
function storeOf(initial: Record<string, unknown> = {}): PreferenceStore {
  const values = new Map<string, unknown>(Object.entries(initial));

  return {
    values,
    get: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
    delete: (key) => {
      values.delete(key);
    },
  };
}

/** What one assembly harness holds. */
interface Harness {
  readonly channels: readonly string[];
  readonly removed: readonly string[];
  readonly engine: Engine;
  readonly store: PreferenceStore;
  readonly moves: { home: string; generation: number } | null;
  readonly owner: ReturnType<typeof createAgentCommandAssembly>["owner"];
  move(next: { home: string; generation: number } | null): void;
  send(request: unknown, channel?: string): Promise<unknown>;
  dispose(): void;
}

/**
 * Assemble the owner and its route over a synthetic engine.
 *
 * @param options what the test wants wired differently
 * @returns the harness
 */
function harnessOf(
  options: {
    readonly agents?: readonly EngineRecord[];
    readonly stored?: Record<string, unknown>;
    readonly pane?: PaneBinding | null;
    readonly senderKey?: string | null;
    readonly failInvoke?: boolean;
    readonly loseClaimAfterAnswer?: boolean;
  } = {},
): Harness {
  const channels: string[] = [];
  const removed: string[] = [];
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
  const engine = engineOf(options.agents ?? [ADA, BO]);
  const store = storeOf(options.stored ?? {});
  const moves: { current: { home: string; generation: number } | null } = {
    current: { home: HOME, generation: GENERATION },
  };
  let resolves = 0;

  const ipc: AgentCommandIpcMain = {
    handle(channel, listener) {
      channels.push(channel);
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      removed.push(channel);
      handlers.delete(channel);
    },
  };

  const pane = options.pane === undefined ? PANE : options.pane;
  const claimLostAfterAnswer = options.loseClaimAfterAnswer === true;

  const assembly = createAgentCommandAssembly({
    ipc,
    invoke: async (call) => {
      if (options.failInvoke === true) throw new Error("the dispatcher is gone");

      return engine.invoke(call);
    },
    preferences: preferencePortOf(store),
    connection: createPublishedConnection(() => moves.current),
    bindings: {
      resolve: () => {
        resolves += 1;

        if (claimLostAfterAnswer && resolves > 1) return null;

        return pane;
      },
    },
    ledger: {
      keyOf: () => (options.senderKey === undefined ? "win-1" : options.senderKey),
      generationOf: () => 1,
    },
  });

  return {
    channels,
    removed,
    engine,
    store,
    moves: moves.current,
    owner: assembly.owner,
    move: (next) => {
      moves.current = next;
    },
    send: (request, channel = AGENT_COMMAND_CHANNEL) => {
      const handler = handlers.get(channel);

      if (handler === undefined) throw new Error(`nothing answers ${channel}`);

      return Promise.resolve(handler({ sender: SENDER }, request));
    },
    dispose: assembly.dispose,
  };
}

/** @param request one request @returns it with the valid claim */
function claimed<T extends Record<string, unknown>>(request: T): T & { claim: string } {
  return { ...request, claim: CLAIM };
}

/** The wire target, flat as the route decodes it. */
const TARGET = { agentId: "agent-ada", home: HOME, generation: GENERATION } as const;

describe("createAgentCommandAssembly", () => {
  it("registers the command route and removes it once", () => {
    const harness = harnessOf();

    expect(harness.channels).toEqual([AGENT_COMMAND_CHANNEL]);
    expect(AGENT_COMMAND_CHANNEL).toBe("bridge:control.agent.command");

    harness.dispose();
    harness.dispose();

    expect(harness.removed).toEqual([AGENT_COMMAND_CHANNEL]);
  });

  it("answers the directory from the live engine and the stored pins", async () => {
    const harness = harnessOf({ stored: { "pin.agents": ["agent-ada", "agent-gone"] } });

    const answer = (await harness.send(claimed({ verb: "read" }))) as {
      ok: boolean;
      value: {
        agents: readonly unknown[];
        pinnedIds: readonly string[];
        droppedIds: readonly string[];
      };
    };

    expect(answer.ok).toBe(true);
    expect(answer.value.pinnedIds).toEqual(["agent-ada"]);
    // An id the home does not list is reported and left in the file.
    expect(answer.value.droppedIds).toEqual(["agent-gone"]);
    expect(harness.store.values.get("pin.agents")).toEqual(["agent-ada", "agent-gone"]);
  });

  it("renames through the dispatcher and answers the read-back directory", async () => {
    const harness = harnessOf();

    const answer = (await harness.send(
      claimed({ verb: "rename", target: TARGET, name: "Ada Lovelace" }),
    )) as {
      ok: boolean;
      value: { agent: { name: string }; confirmation: string };
      directory: { agents: readonly { id: string; name: string }[] };
    };

    expect(answer.ok).toBe(true);
    expect(answer.value.agent.name).toBe("Ada Lovelace");
    expect(answer.value.confirmation).toBe("readback");
    expect(answer.directory.agents.find((agent) => agent.id === "agent-ada")?.name).toBe(
      "Ada Lovelace",
    );
    expect(harness.engine.calls.map((call) => call.capability)).toEqual([
      "agent.update",
      "agent.get",
      "agent.list",
    ]);
  });

  it("pins through the one preference store and reports the set", async () => {
    const harness = harnessOf();

    const answer = (await harness.send(claimed({ verb: "pin", target: TARGET }))) as {
      ok: boolean;
      value: { pinnedIds: readonly string[] };
    };

    expect(answer.ok).toBe(true);
    expect(answer.value.pinnedIds).toEqual(["agent-ada"]);
    expect(harness.store.values.get("pin.agents")).toEqual(["agent-ada"]);
  });

  it("refuses a request with no claim before any port is touched", async () => {
    const harness = harnessOf();

    const answer = (await harness.send({ verb: "read" })) as { ok: boolean; code: string };

    expect(answer.ok).toBe(false);
    expect(answer.code).toBe("AGENT_COMMAND_PANE_REFUSED");
    expect(harness.engine.calls).toEqual([]);
  });

  it("refuses a sender this process does not track", async () => {
    const harness = harnessOf({ senderKey: null });

    const answer = (await harness.send(claimed({ verb: "read" }))) as { ok: boolean; code: string };

    expect(answer.code).toBe("AGENT_COMMAND_PANE_REFUSED");
  });

  it("refuses a target the claim does not own", async () => {
    const harness = harnessOf();

    const answer = (await harness.send(
      claimed({ verb: "pin", target: { ...TARGET, agentId: "agent-bo" } }),
    )) as { ok: boolean; code: string };

    expect(answer.code).toBe("AGENT_COMMAND_TARGET_NOT_CLAIMED");
    expect(harness.engine.calls).toEqual([]);
  });

  it("refuses a write stamped with a connection that has moved", async () => {
    const harness = harnessOf();

    harness.move({ home: HOME, generation: GENERATION + 1 });

    const answer = (await harness.send(
      claimed({ verb: "rename", target: TARGET, name: "Ada Lovelace" }),
    )) as { ok: boolean; code: string };

    expect(answer.ok).toBe(false);
    expect(answer.code).toBe("STALE_TARGET");
    expect(harness.engine.calls).toEqual([]);
  });

  it("refuses a write whose connection was withdrawn", async () => {
    const harness = harnessOf();

    harness.move(null);

    const answer = (await harness.send(claimed({ verb: "pin", target: TARGET }))) as {
      ok: boolean;
      code: string;
    };

    expect(answer.code).toBe("STALE_TARGET");
    expect(harness.store.values.get("pin.agents")).toBeUndefined();
  });

  it("reports a write whose claim ended after it answered as sent and stale", async () => {
    const harness = harnessOf({ loseClaimAfterAnswer: true });

    const answer = (await harness.send(
      claimed({ verb: "rename", target: TARGET, name: "Ada Lovelace" }),
    )) as { ok: boolean; code: string; sent: boolean };

    expect(answer.ok).toBe(false);
    expect(answer.code).toBe("STALE_TARGET");
    expect(answer.sent).toBe(true);
    expect(harness.engine.records[0]?.name).toBe("Ada Lovelace");
  });

  it("reports a dispatcher that threw as unreadable, not as a refusal", async () => {
    const harness = harnessOf({ failInvoke: true });

    const answer = (await harness.send(
      claimed({ verb: "rename", target: TARGET, name: "Ada Lovelace" }),
    )) as { ok: boolean; code: string; sent: boolean };

    expect(answer.code).toBe("UNREADABLE");
    expect(answer.sent).toBe(true);
  });

  it("answers the directory for a home with no agents", async () => {
    const harness = harnessOf({ agents: [] });

    const answer = (await harness.send(claimed({ verb: "read" }))) as {
      ok: boolean;
      value: { agents: readonly unknown[]; pinnedIds: readonly string[] };
    };

    expect(answer.ok).toBe(true);
    expect(answer.value.agents).toEqual([]);
    expect(answer.value.pinnedIds).toEqual([]);
  });
});

describe("preferencePortOf", () => {
  it("reads and writes the one store it was given", () => {
    const store = storeOf({ "pin.agents": ["agent-ada"] });
    const port = preferencePortOf(store);

    expect(port.get("pin.agents")).toEqual(["agent-ada"]);

    port.set("pin.agents", []);

    expect(store.values.get("pin.agents")).toEqual([]);

    port.delete("pin.agents");

    expect(store.values.has("pin.agents")).toBe(false);
  });
});

describe("createPublishedConnection", () => {
  it("reads the pair again at each call", () => {
    let published: { home: string; generation: number } | null = null;
    const connection = createPublishedConnection(() => published);

    expect(connection()).toBeNull();

    published = { home: HOME, generation: 3 };

    expect(connection()).toEqual({ home: HOME, generation: 3 });

    published = { home: "dh-fedcba9876543210", generation: 4 };

    expect(connection()).toEqual({ home: "dh-fedcba9876543210", generation: 4 });
  });

  it.each([
    ["a blank home", { home: "   ", generation: 1 }],
    ["a zero generation", { home: HOME, generation: 0 }],
    ["a fraction", { home: HOME, generation: 1.5 }],
  ])("answers null for %s", (_label, published) => {
    const connection = createPublishedConnection(() => published);

    expect(connection()).toBeNull();
  });

  it("answers null when the reader throws", () => {
    const connection = createPublishedConnection(() => {
      throw new Error("the runtime has no status yet");
    });

    expect(connection()).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The native question                                                       */
/* ------------------------------------------------------------------------- */

/** A dialog that answers whatever the test said, and records what it drew. */
interface DialogRecorder {
  readonly shown: {
    readonly message: string;
    readonly detail?: string;
    readonly buttons: readonly string[];
  }[];
  readonly port: AgentAskDialogPort;
}

/** @param response the button index to answer @returns the recorder */
function dialogOf(response: number): DialogRecorder {
  const shown: DialogRecorder["shown"] = [];

  return {
    shown,
    port: {
      showMessageBox: async (options) => {
        shown.push({
          message: options.message,
          ...(options.detail === undefined ? {} : { detail: options.detail }),
          buttons: options.buttons,
        });

        return { response };
      },
    },
  };
}

/** What one ask harness holds. */
interface AskHarness {
  readonly dialog: DialogRecorder;
  readonly channels: readonly string[];
  readonly removed: string[];
  send(request: unknown): Promise<unknown>;
  dispose(): void;
}

/** @param options what the test wants answered differently @returns the harness */
function askHarnessOf(options: {
  readonly response: number;
  readonly pane?: PaneBinding | null;
  readonly throwing?: boolean;
}): AskHarness {
  const dialog = dialogOf(options.response);
  const channels: string[] = [];
  const removed: string[] = [];
  let handler: ((event: unknown, request?: unknown) => unknown) | null = null;

  const dispose = registerAgentCommandAskIpc({
    ipc: {
      handle(channel, listener) {
        channels.push(channel);
        handler = listener;
      },
      removeHandler(channel) {
        removed.push(channel);
      },
    },
    dialog:
      options.throwing === true
        ? {
            showMessageBox: async () => {
              throw new Error("no window to be modal to");
            },
          }
        : dialog.port,
    bindings: { resolve: () => (options.pane === undefined ? PANE : options.pane) },
    ledger: { keyOf: () => "win-1", generationOf: () => 1 },
  });

  return {
    dialog,
    channels,
    removed,
    send: (request) => {
      if (handler === null) throw new Error("the route registered no handler");

      return Promise.resolve(handler({ sender: SENDER }, request));
    },
    dispose,
  };
}

describe("registerAgentCommandAskIpc", () => {
  it("registers its own channel and removes it once", () => {
    const harness = askHarnessOf({ response: 1 });

    expect(harness.channels).toEqual([AGENT_COMMAND_ASK_CHANNEL]);
    expect(AGENT_COMMAND_ASK_CHANNEL).toBe("bridge:control.agent.ask");

    harness.dispose();
    harness.dispose();

    expect(harness.removed).toEqual([AGENT_COMMAND_ASK_CHANNEL]);
  });

  it("answers a profile-save confirmation with the pressed button", async () => {
    const yes = askHarnessOf({ response: 1 });
    const no = askHarnessOf({ response: 0 });

    const question = {
      kind: "profile-save",
      agentId: "agent-ada",
      agentName: "Ada",
      name: "Lovelace",
    };

    expect(await yes.send({ claim: CLAIM, question })).toEqual({ ok: true, value: true });
    expect(await no.send({ claim: CLAIM, question })).toEqual({ ok: true, value: false });
    expect(yes.dialog.shown[0]?.message).toContain("Lovelace");
    expect(yes.dialog.shown[0]?.buttons).toEqual(["Cancel", "Rename and pin"]);
  });

  it("answers a cancelled question as no", async () => {
    const harness = askHarnessOf({ response: 99 });

    const answer = await harness.send({
      claim: CLAIM,
      question: { kind: "personality", agentId: "agent-ada", preset: "linus" },
    });

    expect(answer).toEqual({ ok: true, value: false });
  });

  it("answers a choice with the value behind the picked row", async () => {
    const harness = askHarnessOf({ response: 2 });

    const answer = await harness.send({
      claim: CLAIM,
      question: {
        kind: "choose-profile",
        action: "load",
        options: [
          { value: "Ada", label: "Ada" },
          { value: "Bo", label: "Bo" },
        ],
      },
    });

    expect(answer).toEqual({ ok: true, value: "Bo" });
    expect(harness.dialog.shown[0]?.buttons).toEqual(["Cancel", "Ada", "Bo"]);
  });

  it("answers a cancelled choice as no pick", async () => {
    const harness = askHarnessOf({ response: 0 });

    const answer = await harness.send({
      claim: CLAIM,
      question: {
        kind: "choose-personality",
        options: [{ value: "blank", label: "blank" }],
      },
    });

    expect(answer).toEqual({ ok: true, value: null });
  });

  it("refuses a question with no claim", async () => {
    const harness = askHarnessOf({ response: 1 });

    const answer = (await harness.send({
      question: { kind: "personality", agentId: "agent-ada", preset: "linus" },
    })) as {
      ok: boolean;
      code: string;
    };

    expect(answer.ok).toBe(false);
    expect(answer.code).toBe("AGENT_COMMAND_PANE_REFUSED");
    expect(harness.dialog.shown).toEqual([]);
  });

  it("refuses a claim this window does not hold", async () => {
    const harness = askHarnessOf({ response: 1, pane: null });

    const answer = (await harness.send({
      claim: CLAIM,
      question: { kind: "personality", agentId: "agent-ada", preset: "linus" },
    })) as { ok: boolean; code: string };

    expect(answer.code).toBe("AGENT_COMMAND_PANE_REFUSED");
    expect(harness.dialog.shown).toEqual([]);
  });

  it("refuses a question about another agent before raising it", async () => {
    const harness = askHarnessOf({ response: 1 });

    const answer = (await harness.send({
      claim: CLAIM,
      question: { kind: "personality", agentId: "agent-bo", preset: "linus" },
    })) as { ok: boolean; code: string };

    expect(answer.code).toBe("AGENT_COMMAND_TARGET_NOT_CLAIMED");
    expect(harness.dialog.shown).toEqual([]);
  });

  it("refuses a question it cannot decode", async () => {
    const harness = askHarnessOf({ response: 1 });

    const answer = (await harness.send({ claim: CLAIM, question: { kind: "surprise" } })) as {
      ok: boolean;
      code: string;
    };

    expect(answer.code).toBe("AGENT_COMMAND_BAD_REQUEST");
    expect(harness.dialog.shown).toEqual([]);
  });

  it("treats a dialog that could not be raised as no answer", async () => {
    const harness = askHarnessOf({ response: 1, throwing: true });

    const yes = await harness.send({
      claim: CLAIM,
      question: { kind: "profile-save", agentId: "agent-ada", agentName: null, name: "Lovelace" },
    });

    expect(yes).toEqual({ ok: true, value: false });

    const pick = await harness.send({
      claim: CLAIM,
      question: {
        kind: "choose-profile",
        action: "load",
        options: [{ value: "Ada", label: "Ada" }],
      },
    });

    expect(pick).toEqual({ ok: true, value: null });
  });
});
