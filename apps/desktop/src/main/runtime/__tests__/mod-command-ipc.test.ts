/**
 * The mod command route's gates, in the order a request meets them.
 *
 * These cases drive the real shared mod command actions through this route's real
 * decoder and claim check, over a catalog double and a fake `ipcMain`. What is
 * pinned here is the part the renderer cannot prove and the shared actions cannot
 * know: which pair a sender is allowed to act on, that a declaration the page
 * drew must still be the one stated for that pair on that connection, that an
 * engine which cannot answer request ids is refused before a byte moves, and that
 * a request which is out when the link moves is reported as an unknown outcome
 * rather than replayed.
 */

import { describe, expect, it } from "vitest";

import type {
  CommandRequest,
  CommandResult,
  ModCatalog,
  ModCatalogSnapshot,
  ModCommandEngineFacts,
} from "@haruyuki/core";

import {
  MOD_COMMAND_RUN_CHANNEL,
  registerModCommandIpc,
  type ModCommandClaimRegistry,
  type ModCommandIpcDeps,
  type ModCommandIpcMain,
  type ModCommandRunReply,
  type ModCommandSenderLedger,
} from "../mod-command-ipc.js";

/** The declaration the page drew. */
const DECLARED = { id: "deploy", description: "deploy the app", usage: "<env>" } as const;

/** One pane's verified pair, and the connection it was verified on. */
const AGENT = "agent-a";
const CONVERSATION = "conv-1";
const TOKEN = "claim-token";

/** The `app_server_info` answer of a build that answers mod commands. */
const RECEIPTS = { raw: { capabilities: { mod_command_receipts: true } } };

/** The same answer from a build that predates the capability. */
const NO_RECEIPTS = { raw: { capabilities: {} } };

/** A sender the ledger knows. */
const SENDER = { id: 7 };

/** The payload a well-behaved page sends for {@link DECLARED}. */
const PAYLOAD = {
  token: TOKEN,
  agentId: AGENT,
  conversationId: CONVERSATION,
  connection: 4,
  declaration: DECLARED,
  args: " prod ",
} as const;

/**
 * A catalog double: one mutable reading per pair plus a connection counter.
 *
 * Deliberately the same shape as the session's own catalogue rather than a
 * convenience object, so the route is tested against the interface the shell
 * wires in.
 */
function catalogDouble(connection = 4): {
  readonly catalog: ModCatalog;
  readonly bump: () => void;
  readonly declare: (
    commands: readonly { id: string; description: string; usage: string | null }[],
    options?: {
      readonly blocked?: readonly { id: string; description: string; usage: string | null }[];
    },
  ) => void;
  readonly withdraw: () => void;
  readonly heldFor: () => ModCatalogSnapshot | null;
} {
  let generation = connection;
  let held: ModCatalogSnapshot | null = null;

  const snapshotOf = (agentId: string, conversationId: string): ModCatalogSnapshot | null => {
    if (held === null) return null;
    if (held.target.agentId !== agentId || held.target.conversationId !== conversationId) {
      return null;
    }

    return held;
  };

  return {
    catalog: {
      get connection(): number {
        return generation;
      },
      snapshotOf,
      subscribe(target, listener) {
        listener(snapshotOf(target.agentId, target.conversationId));

        return () => undefined;
      },
    },
    bump: () => {
      generation += 1;
      held = null;
    },
    declare: (commands, options = {}) => {
      held = {
        target: { agentId: AGENT, conversationId: CONVERSATION },
        connection: generation,
        commands: commands.map((command) => ({ ...command })),
        blocked: (options.blocked ?? []).map((command) => ({
          ...command,
          reason: "reserved-name",
        })),
        repeated: [],
      };
    },
    withdraw: () => {
      held = null;
    },
    heldFor: () => held,
  };
}

/** A fake `ipcMain` that keeps one handler per channel. */
function fakeIpc(): {
  readonly ipc: ModCommandIpcMain;
  readonly channels: () => string[];
  readonly call: (payload: unknown, event?: unknown) => Promise<ModCommandRunReply>;
  readonly handled: () => boolean;
} {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

  return {
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    channels: () => [...handlers.keys()],
    handled: () => handlers.has(MOD_COMMAND_RUN_CHANNEL),
    call: async (payload, event = { sender: SENDER }) => {
      const handler = handlers.get(MOD_COMMAND_RUN_CHANNEL);

      if (handler === undefined) throw new Error("the route is not registered");

      return (await handler(event, payload)) as ModCommandRunReply;
    },
  };
}

/** One harness: a catalog, a send log and the registered route. */
function harness(
  options: {
    readonly engine?: ModCommandEngineFacts;
    readonly bindings?: ModCommandClaimRegistry;
    readonly catalog?: ModCatalog | null;
    readonly send?: (request: CommandRequest) => Promise<CommandResult>;
  } = {},
): {
  readonly catalog: ReturnType<typeof catalogDouble>;
  readonly ipc: ReturnType<typeof fakeIpc>;
  readonly sent: CommandRequest[];
  readonly dispose: () => void;
} {
  const catalog = catalogDouble();
  catalog.declare([DECLARED]);

  const sent: CommandRequest[] = [];
  const ipc = fakeIpc();

  const ledger: ModCommandSenderLedger = {
    keyOf: (sender) => (sender === SENDER ? "sender-1" : null),
    generationOf: () => 1,
  };

  const bindings: ModCommandClaimRegistry = options.bindings ?? {
    resolve: (senderKey, generation, token) =>
      senderKey === "sender-1" && generation === 1 && token === TOKEN
        ? { agentId: AGENT, conversationId: CONVERSATION }
        : null,
  };

  const engine: ModCommandEngineFacts = options.engine ?? {
    ready: () => true,
    appServerInfo: () => RECEIPTS,
  };

  const send =
    options.send ??
    (async (request: CommandRequest): Promise<CommandResult> => {
      sent.push(request);

      return {
        ok: true,
        data: undefined,
        raw: { request_id: request.requestId, success: true, output: "deployed" },
      };
    });

  const deps: ModCommandIpcDeps = {
    ipc: ipc.ipc,
    ledger,
    bindings,
    catalog: () => (options.catalog === undefined ? catalog.catalog : options.catalog),
    engine,
    send,
  };

  const dispose = registerModCommandIpc(deps);

  return { catalog, ipc, sent, dispose };
}

describe("the mod command route's payload and claim", () => {
  it("refuses a payload that is not a request, before any claim or send", async () => {
    const { ipc, sent } = harness();

    for (const payload of [
      null,
      {},
      { ...PAYLOAD, token: "" },
      { ...PAYLOAD, agentId: 7 },
      { ...PAYLOAD, connection: -1 },
      { ...PAYLOAD, connection: 4.5 },
      { ...PAYLOAD, declaration: { ...DECLARED, usage: 7 } },
      { ...PAYLOAD, declaration: { ...DECLARED, description: "" } },
      { ...PAYLOAD, args: "" },
      { ...PAYLOAD, args: 7 },
    ]) {
      const reply = await ipc.call(payload);

      expect(reply.ok).toBe(false);
      if (!reply.ok) expect(reply.code).toBe("COMMAND_BAD_PAYLOAD");
    }

    expect(sent).toHaveLength(0);
  });

  it("refuses a sender with no claim, and one whose claim names another pair", async () => {
    const missing = harness({
      bindings: { resolve: () => null },
    });
    const wrongPair = harness({
      bindings: {
        resolve: () => ({ agentId: AGENT, conversationId: "conv-other" }),
      },
    });

    for (const { ipc, sent } of [missing, wrongPair]) {
      const reply = await ipc.call(PAYLOAD);

      expect(reply.ok).toBe(false);
      if (!reply.ok) expect(reply.code).toBe("NOT_CLAIMED");
      expect(sent).toHaveLength(0);
    }
  });

  it("refuses a sender the ledger does not know", async () => {
    const { ipc, sent } = harness();

    const reply = await ipc.call(PAYLOAD, { sender: { id: 8 } });

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.code).toBe("NOT_CLAIMED");
    expect(sent).toHaveLength(0);
  });

  it("refuses when this process holds no catalog", async () => {
    const { ipc, sent } = harness({ catalog: null });

    const reply = await ipc.call(PAYLOAD);

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.code).toBe("CATALOG_UNAVAILABLE");
    expect(sent).toHaveLength(0);
  });
});

describe("the mod command route's engine gate", () => {
  it("refuses an engine that does not advertise correlated answers, without sending", async () => {
    const { ipc, sent } = harness({
      engine: { ready: () => true, appServerInfo: () => NO_RECEIPTS },
    });

    const reply = await ipc.call(PAYLOAD);

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.outcome.state).toBe("refused");
    if (reply.outcome.state !== "refused") return;
    expect(reply.outcome.code).toBe("RECEIPTS_UNAVAILABLE");
    expect(reply.outcome.sent).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("refuses an engine that has not finished its handshake, without sending", async () => {
    const { ipc, sent } = harness({ engine: { ready: () => false, appServerInfo: () => null } });

    const reply = await ipc.call(PAYLOAD);

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.outcome.state).toBe("refused");
    if (reply.outcome.state !== "refused") return;
    expect(reply.outcome.code).toBe("NOT_READY");
    expect(sent).toHaveLength(0);
  });
});

describe("the mod command route's declaration match", () => {
  it("sends one exact request for a current declaration and reports a receipt", async () => {
    const { ipc, sent } = harness();

    const reply = await ipc.call(PAYLOAD);

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.claim).toBe("held");
    expect(reply.outcome).toMatchObject({
      state: "completed",
      commandId: "deploy",
      output: "deployed",
      settlement: "receipt",
      declaration: "unchanged",
    });

    expect(sent).toHaveLength(1);

    const request = sent[0];

    expect(request).toBeDefined();
    if (request === undefined) return;

    expect(request.capability).toBe("slash.exec");
    expect(request.runtime).toEqual({ agent_id: AGENT, conversation_id: CONVERSATION });
    expect(typeof request.requestId).toBe("string");
    expect(request.requestId).not.toBe("");
    expect(request.body).toEqual({ command_id: "deploy", args: "prod" });
  });

  it("refuses a declaration whose description the runtime has since changed", async () => {
    const { ipc, sent } = harness();

    const reply = await ipc.call({
      ...PAYLOAD,
      declaration: { ...DECLARED, description: "an older description" },
    });

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.outcome.state).toBe("refused");
    if (reply.outcome.state !== "refused") return;
    expect(reply.outcome.code).toBe("DECLARATION_CHANGED");
    expect(sent).toHaveLength(0);
  });

  it("refuses a declaration stamped with an ended connection", async () => {
    const { ipc, sent } = harness();

    const reply = await ipc.call({ ...PAYLOAD, connection: 3 });

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.outcome.state).toBe("refused");
    if (reply.outcome.state !== "refused") return;
    expect(reply.outcome.code).toBe("STALE_CONNECTION");
    expect(sent).toHaveLength(0);
  });

  it("refuses an id the runtime stopped declaring", async () => {
    const { ipc, sent, catalog } = harness();

    catalog.declare([]);

    const reply = await ipc.call(PAYLOAD);

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.outcome.state).toBe("refused");
    if (reply.outcome.state !== "refused") return;
    expect(reply.outcome.code).toBe("UNDECLARED");
    expect(sent).toHaveLength(0);
  });

  it("refuses an id the application owns the name of", async () => {
    const { ipc, sent, catalog } = harness();

    catalog.declare([], { blocked: [DECLARED] });

    const reply = await ipc.call(PAYLOAD);

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.outcome.state).toBe("refused");
    if (reply.outcome.state !== "refused") return;
    expect(reply.outcome.code).toBe("BLOCKED_NAME");
    expect(sent).toHaveLength(0);
  });

  it("refuses a second request while one is in flight, instead of queueing it", async () => {
    const opened: { release: (() => void) | null } = { release: null };
    const gate = new Promise<void>((resolve) => {
      opened.release = () => resolve();
    });

    const sent: CommandRequest[] = [];
    const { ipc } = harness({
      send: async (request) => {
        sent.push(request);

        await gate;

        return {
          ok: true,
          data: undefined,
          raw: { request_id: request.requestId, success: true, output: "done" },
        };
      },
    });

    const first = ipc.call(PAYLOAD);
    const second = await ipc.call(PAYLOAD);

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.outcome.state).toBe("refused");
    if (second.outcome.state !== "refused") return;
    expect(second.outcome.code).toBe("BUSY");
    expect(sent).toHaveLength(1);

    opened.release?.();
    await first;
  });
});

describe("the mod command route's connection boundary", () => {
  it("reports a link that moved mid-flight as an unknown outcome and does not replay it", async () => {
    const opened: { release: (() => void) | null } = { release: null };
    const gate = new Promise<void>((resolve) => {
      opened.release = () => resolve();
    });

    const sent: CommandRequest[] = [];
    const { ipc, catalog } = harness({
      send: async (request) => {
        sent.push(request);

        await gate;

        return {
          ok: true,
          data: undefined,
          raw: { request_id: request.requestId, success: true, output: "done" },
        };
      },
    });

    const pending = ipc.call(PAYLOAD);

    catalog.bump();
    opened.release?.();

    const reply = await pending;

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.outcome.state).toBe("unknown");
    if (reply.outcome.state !== "unknown") return;
    expect(reply.outcome.code).toBe("RECONNECTED");
    expect(sent).toHaveLength(1);
  });

  it("reports a claim that moved mid-flight beside the outcome", async () => {
    const opened: { release: (() => void) | null } = { release: null };
    const gate = new Promise<void>((resolve) => {
      opened.release = () => resolve();
    });

    let current = true;
    const { ipc } = harness({
      bindings: {
        resolve: () => (current ? { agentId: AGENT, conversationId: CONVERSATION } : null),
      },
      send: async (request) => {
        await gate;

        return {
          ok: true,
          data: undefined,
          raw: { request_id: request.requestId, success: true, output: "done" },
        };
      },
    });

    const pending = ipc.call(PAYLOAD);

    current = false;
    opened.release?.();

    const reply = await pending;

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.claim).toBe("moved");
    expect(reply.outcome.state).toBe("completed");
  });
});

describe("the mod command route's registration", () => {
  it("answers on its own channel and removes the handler when disposed", () => {
    const { ipc, dispose } = harness();

    expect(ipc.handled()).toBe(true);

    dispose();
    dispose();

    expect(ipc.handled()).toBe(false);
    expect(ipc.channels()).toEqual([]);
  });
});
