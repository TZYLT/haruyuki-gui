import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult } from "../engine/client/types.js";
import type {
  ModBlockedCommand,
  ModCatalog,
  ModCommand,
  ModCatalogSnapshot,
  ModTarget,
} from "../session/mod-commands.js";
import {
  createModCommandActions,
  modCommandReceiptsAdvertised,
  type ModCommandDeclaration,
  type ModCommandEngineFacts,
  type ModCommandOutcome,
  type ModCommandPort,
} from "./mod-command-actions.js";

const AGENT = "agent-mod";
const CONVERSATION = "conv-mod";
const GENERATION = 3;

/** One declaration as the page would have shown it. */
function declarationOf(
  id = "deploy",
  overrides: Partial<ModCommandDeclaration> = {},
): ModCommandDeclaration {
  return { id, description: `Runs ${id}`, usage: null, ...overrides };
}

/** The target for the default agent and conversation, on the default generation. */
function targetOf(
  connection: number = GENERATION,
  agentId: string = AGENT,
  conversationId: string = CONVERSATION,
): { readonly agentId: string; readonly conversationId: string; readonly connection: number } {
  return { agentId, conversationId, connection };
}

/** A freezable declared command. */
function commandOf(declaration: ModCommandDeclaration): ModCommand {
  return Object.freeze({
    id: declaration.id,
    description: declaration.description,
    usage: declaration.usage,
  });
}

/** A fake catalog: snapshots by target, with a generation a test can move. */
function catalogOf(options: { readonly connection?: number } = {}): {
  readonly catalog: ModCatalog;
  readonly setConnection: (next: number) => void;
  readonly declare: (
    target: ModTarget,
    commands: readonly ModCommandDeclaration[],
    extra?: {
      readonly blocked?: readonly ModCommandDeclaration[];
      readonly repeated?: readonly string[];
      readonly connection?: number;
    },
  ) => void;
  readonly withdraw: (target: ModTarget) => void;
} {
  let connection = options.connection ?? GENERATION;
  const held = new Map<string, ModCatalogSnapshot>();
  const keyOf = (target: ModTarget): string => `${target.agentId}\u0000${target.conversationId}`;

  const catalog: ModCatalog = {
    get connection() {
      return connection;
    },
    snapshotOf(agentId, conversationId) {
      return held.get(`${agentId}\u0000${conversationId}`) ?? null;
    },
    subscribe(target, listener) {
      listener(held.get(keyOf(target)) ?? null);
      return () => {};
    },
  };

  return {
    catalog,
    setConnection: (next) => {
      connection = next;
    },
    declare: (target, commands, extra = {}) => {
      const blocked: readonly ModBlockedCommand[] = Object.freeze(
        (extra.blocked ?? []).map((declaration) =>
          Object.freeze({ ...commandOf(declaration), reason: "reserved-name" as const }),
        ),
      );
      const snapshot: ModCatalogSnapshot = Object.freeze({
        target: Object.freeze({ agentId: target.agentId, conversationId: target.conversationId }),
        connection: extra.connection ?? connection,
        commands: Object.freeze(commands.map(commandOf)),
        blocked,
        repeated: Object.freeze([...(extra.repeated ?? [])]),
      });

      held.set(keyOf(target), snapshot);
    },
    withdraw: (target) => {
      held.delete(keyOf(target));
    },
  };
}

/** Engine facts a test can move between runs. */
function engineOf(options: { readonly ready?: boolean; readonly info?: unknown } = {}): {
  readonly facts: ModCommandEngineFacts;
  readonly setReady: (next: boolean) => void;
  readonly setInfo: (next: unknown) => void;
} {
  let ready = options.ready ?? true;
  let info: unknown =
    options.info === undefined
      ? { raw: { type: "app_server_info_response", capabilities: { mod_command_receipts: true } } }
      : options.info;

  return {
    facts: {
      ready: () => ready,
      appServerInfo: () => info,
    },
    setReady: (next) => {
      ready = next;
    },
    setInfo: (next) => {
      info = next;
    },
  };
}

/** A request id a test can predict. */
const REQUEST_ID = "req-mod-1";

/** The body of a recorded request, read opaquely by a test. */
function bodyOf(request: CommandRequest): { command_id?: unknown; args?: unknown } {
  const body = request.body;

  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

/** One successful answer for a request, as the channel would decode it. */
function answered(
  request: CommandRequest,
  options: { readonly output?: string } = {},
): CommandResult {
  const output = options.output ?? `ran ${String(bodyOf(request)["command_id"])}`;

  return {
    ok: true,
    data: { output },
    raw: {
      type: "execute_command_response",
      request_id: request.requestId,
      success: true,
      output,
    },
  };
}

/** One engine refusal, as the channel decodes a `success: false` answer. */
function rejected(request: CommandRequest, output: string): CommandResult {
  return {
    ok: false,
    error: { code: "REJECTED", detail: "the engine refused the request", engineText: output },
  };
}

/** A promise a test can settle from the outside. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/** The sender under test: records requests and answers from one function. */
function senderOf(
  answer: (request: CommandRequest) => CommandResult | Promise<CommandResult> = answered,
): {
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
  readonly requests: readonly CommandRequest[];
  readonly count: () => number;
} {
  const requests: CommandRequest[] = [];

  return {
    requests,
    count: () => requests.length,
    send: async (request) => {
      requests.push(request);
      return answer(request);
    },
  };
}

/** The harness every test builds: catalog, engine facts, sender, actions. */
function harnessOf(
  options: {
    readonly answer?: (request: CommandRequest) => CommandResult | Promise<CommandResult>;
    readonly connection?: number;
    readonly ready?: boolean;
    readonly info?: unknown;
    readonly declare?: boolean;
  } = {},
): {
  readonly actions: ReturnType<typeof createModCommandActions>;
  readonly catalog: ReturnType<typeof catalogOf>;
  readonly engine: ReturnType<typeof engineOf>;
  readonly sender: ReturnType<typeof senderOf>;
  readonly port: ModCommandPort;
  readonly target: ModTarget;
} {
  const catalog = catalogOf(
    options.connection === undefined ? {} : { connection: options.connection },
  );
  const engine = engineOf({
    ...(options.ready === undefined ? {} : { ready: options.ready }),
    ...(options.info === undefined ? {} : { info: options.info }),
  });
  const sender = senderOf(options.answer);
  const target: ModTarget = { agentId: AGENT, conversationId: CONVERSATION };
  let minted = 0;
  const mintRequestId = (): string => {
    minted += 1;

    return minted === 1 ? REQUEST_ID : `${REQUEST_ID}-${String(minted)}`;
  };

  if (options.declare !== false) {
    catalog.declare(target, [declarationOf()]);
  }

  const actions = createModCommandActions({
    catalog: catalog.catalog,
    engine: engine.facts,
    send: sender.send,
    mintRequestId,
  });

  return {
    actions,
    catalog,
    engine,
    sender,
    port: { catalog: catalog.catalog, engine: engine.facts, send: sender.send },
    target,
  };
}

describe("modCommandReceiptsAdvertised", () => {
  it("accepts only a literal true flag", () => {
    expect(
      modCommandReceiptsAdvertised({ raw: { capabilities: { mod_command_receipts: true } } }),
    ).toBe(true);
    expect(modCommandReceiptsAdvertised({ capabilities: { mod_command_receipts: true } })).toBe(
      true,
    );
    expect(modCommandReceiptsAdvertised({ raw: { capabilities: {} } })).toBe(false);
    expect(
      modCommandReceiptsAdvertised({ raw: { capabilities: { mod_command_receipts: false } } }),
    ).toBe(false);
    expect(
      modCommandReceiptsAdvertised({ raw: { capabilities: { mod_command_receipts: "true" } } }),
    ).toBe(false);
    expect(
      modCommandReceiptsAdvertised({ raw: { capabilities: { mod_command_receipts: 1 } } }),
    ).toBe(false);
    expect(modCommandReceiptsAdvertised(null)).toBe(false);
    expect(modCommandReceiptsAdvertised(undefined)).toBe(false);
    expect(modCommandReceiptsAdvertised("app_server_info_response")).toBe(false);
    expect(modCommandReceiptsAdvertised({ raw: null, capabilities: [] })).toBe(false);
  });
});

describe("mod command actions: capability gates", () => {
  it("refuses before sending on an engine that does not advertise receipts", async () => {
    const { actions, sender } = harnessOf({ info: { raw: { capabilities: {} } } });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({
      state: "refused",
      code: "RECEIPTS_UNAVAILABLE",
      commandId: "deploy",
      sent: false,
    });
    expect(sender.count()).toBe(0);
  });

  it("refuses when the flag is present but false", async () => {
    const { actions, sender } = harnessOf({
      info: { raw: { capabilities: { mod_command_receipts: false } } },
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome.state).toBe("refused");
    expect(outcome).not.toHaveProperty("requestId");
    expect(sender.count()).toBe(0);
  });

  it("refuses when the engine is not ready", async () => {
    const { actions, sender } = harnessOf({ ready: false });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "refused", code: "NOT_READY", sent: false });
    expect(sender.count()).toBe(0);
  });

  it("refuses when the capability answer cannot be read", async () => {
    const { actions, sender } = harnessOf({ info: null });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "refused", code: "RECEIPTS_UNAVAILABLE" });
    expect(sender.count()).toBe(0);
  });
});

describe("mod command actions: declaration re-read", () => {
  it("refuses a target captured on a connection that has ended", async () => {
    const { actions, sender } = harnessOf();

    const outcome = await actions.run(targetOf(GENERATION - 1), declarationOf());

    expect(outcome).toMatchObject({ state: "refused", code: "STALE_CONNECTION", sent: false });
    expect(sender.count()).toBe(0);
  });

  it("refuses a target whose runtime declared nothing", async () => {
    const { actions, sender } = harnessOf({ declare: false });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "refused", code: "UNDECLARED", sent: false });
    expect(sender.count()).toBe(0);
  });

  it("refuses a command that was withdrawn from the same connection", async () => {
    const { actions, sender } = harnessOf();

    const outcome = await actions.run(targetOf(), declarationOf("missing"));

    expect(outcome).toMatchObject({ state: "refused", code: "UNDECLARED", sent: false });
    expect(sender.count()).toBe(0);
  });

  it("refuses a declaration the surface owns the name of", async () => {
    const { actions, sender, catalog, target } = harnessOf({ declare: false });

    catalog.declare(target, [], { blocked: [declarationOf("clear")] });

    const outcome = await actions.run(targetOf(), declarationOf("clear"));

    expect(outcome).toMatchObject({ state: "refused", code: "BLOCKED_NAME", sent: false });
    expect(sender.count()).toBe(0);
  });

  it("refuses when the description changed since the page read it", async () => {
    const { actions, sender, catalog, target } = harnessOf({ declare: false });

    catalog.declare(target, [declarationOf("deploy", { description: "New words" })]);

    const outcome = await actions.run(targetOf(), declarationOf("deploy"));

    expect(outcome).toMatchObject({ state: "refused", code: "DECLARATION_CHANGED" });
    expect(sender.count()).toBe(0);
  });

  it("refuses when the usage hint changed since the page read it", async () => {
    const { actions, sender, catalog, target } = harnessOf({ declare: false });

    catalog.declare(target, [declarationOf("deploy", { usage: "<target>" })]);

    const outcome = await actions.run(targetOf(), declarationOf("deploy"));

    expect(outcome).toMatchObject({ state: "refused", code: "DECLARATION_CHANGED" });
    expect(sender.count()).toBe(0);
  });

  it("refuses a declaration stamped with an older connection", async () => {
    const { actions, sender, catalog, target } = harnessOf({ declare: false });

    catalog.declare(target, [declarationOf()], { connection: GENERATION - 1 });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "refused", code: "DECLARATION_CHANGED" });
    expect(sender.count()).toBe(0);
  });

  it("refuses when the live generation cannot be read", async () => {
    const broken: ModCatalog = {
      get connection(): number {
        throw new Error("no projector");
      },
      snapshotOf: () => null,
      subscribe: () => () => {},
    };
    const actions = createModCommandActions({
      catalog: broken,
      engine: engineOf().facts,
      send: senderOf().send,
      mintRequestId: () => REQUEST_ID,
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "refused", code: "STALE_CONNECTION" });
  });
});

describe("mod command actions: the completed arm", () => {
  it("sends one correlated request and reports the runtime's answer", async () => {
    const { actions, sender, target } = harnessOf();

    const outcome = await actions.run(targetOf(), declarationOf(), "  beta  ");

    expect(sender.count()).toBe(1);

    const [request] = sender.requests;

    expect(request).toMatchObject({
      capability: "slash.exec",
      requestId: REQUEST_ID,
      runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
    });
    expect(bodyOf(request!)).toEqual({ command_id: "deploy", args: "beta" });

    expect(outcome).toEqual({
      state: "completed",
      requestId: REQUEST_ID,
      commandId: "deploy",
      output: "ran deploy",
      settlement: "receipt",
      declaration: "unchanged",
    });
    expect(actions.pending(target)).toBeNull();
  });

  it("omits args when the caller passed none", async () => {
    const { actions, sender } = harnessOf();

    await actions.run(targetOf(), declarationOf());

    expect(bodyOf(sender.requests[0]!)).toEqual({ command_id: "deploy" });
  });

  it("keeps an admission receipt a receipt and never claims the agent finished", async () => {
    const { actions, catalog, target } = harnessOf({
      declare: false,
      answer: (request) => answered(request, { output: "Running /ask..." }),
    });

    catalog.declare(target, [declarationOf("ask")]);

    const outcome = await actions.run(targetOf(), declarationOf("ask"));

    expect(outcome).toEqual({
      state: "completed",
      requestId: REQUEST_ID,
      commandId: "ask",
      output: "Running /ask...",
      settlement: "receipt",
      declaration: "unchanged",
    });
  });

  it("reports a declaration withdrawn while the command ran", async () => {
    const { actions, catalog, target } = harnessOf({
      answer: (request) => {
        catalog.withdraw(target);

        return answered(request);
      },
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "completed", declaration: "withdrawn" });
  });
});

describe("mod command actions: refusals never look like success", () => {
  it("maps the engine's rejected answer to a refusal with its words", async () => {
    const { actions } = harnessOf({
      answer: (request) => rejected(request, "no permission to deploy"),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({
      state: "refused",
      code: "ENGINE_REFUSED",
      commandId: "deploy",
      requestId: REQUEST_ID,
      sent: true,
      engineText: "no permission to deploy",
    });
    expect(outcome.state).not.toBe("completed");
  });

  it("treats a raw success: false frame as a refusal", async () => {
    const { actions } = harnessOf({
      answer: (request) => ({
        ok: true,
        data: {},
        raw: {
          type: "execute_command_response",
          request_id: request.requestId,
          success: false,
          output: "busy",
        },
      }),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({
      state: "refused",
      code: "ENGINE_REFUSED",
      engineText: "busy",
    });
  });

  it("refuses when the engine says it does not know the route", async () => {
    const { actions } = harnessOf({
      answer: () => ({
        ok: false,
        error: { code: "UNKNOWN_COMMAND", detail: "the engine does not implement slash.exec" },
      }),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "refused", code: "UNKNOWN_CAPABILITY" });
  });

  it("refuses a blank target without reading the catalog", async () => {
    const { actions, sender } = harnessOf();

    const outcome = await actions.run(
      { agentId: "", conversationId: CONVERSATION, connection: GENERATION },
      declarationOf(),
    );

    expect(outcome).toMatchObject({ state: "refused", code: "INVALID_TARGET", sent: false });
    expect(sender.count()).toBe(0);
  });
});

describe("mod command actions: unknown is not completion", () => {
  it("reports a timeout as unknown and sends exactly once", async () => {
    const { actions, sender } = harnessOf({
      answer: () => ({
        ok: false,
        error: { code: "TIMEOUT", detail: "timeout after 180000 ms waiting for slash.exec" },
      }),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({
      state: "unknown",
      code: "NO_RECEIPT",
      requestId: REQUEST_ID,
      sent: true,
    });
    expect(sender.count()).toBe(1);
  });

  it("reports a closed link as unknown", async () => {
    const { actions } = harnessOf({
      answer: () => ({
        ok: false,
        error: { code: "NOT_CONNECTED", detail: "the channel closed before the request was sent" },
      }),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "unknown", code: "NO_RECEIPT" });
  });

  it("reports an answer that does not echo this request's id as unknown", async () => {
    const { actions } = harnessOf({
      answer: (request) => ({
        ok: true,
        data: { output: "someone else's" },
        raw: {
          type: "execute_command_response",
          request_id: `${request.requestId}-other`,
          success: true,
          output: "someone else's",
        },
      }),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "unknown", code: "UNATTRIBUTED" });
  });

  it("does not treat a transcript frame as this request's answer", async () => {
    const { actions } = harnessOf({
      answer: () => ({
        ok: true,
        data: { message_type: "slash_command_end", success: true },
        raw: {
          type: "stream_delta",
          delta: { message_type: "slash_command_end", command_id: "deploy", success: true },
        },
      }),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "unknown", code: "UNATTRIBUTED" });
  });

  it("reports an answer with no verdict as unknown", async () => {
    const { actions } = harnessOf({
      answer: (request) => ({
        ok: true,
        data: {},
        raw: { type: "execute_command_response", request_id: request.requestId },
      }),
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "unknown", code: "UNATTRIBUTED" });
  });

  it("reports a throwing channel as unknown", async () => {
    const { actions, target } = harnessOf({
      answer: () => {
        throw new Error("wiring bug");
      },
    });

    const outcome = await actions.run(targetOf(), declarationOf());

    expect(outcome).toMatchObject({ state: "unknown", code: "SEND_THREW", sent: true });
    expect(actions.pending(target)).toBeNull();
  });
});

describe("mod command actions: connection movement", () => {
  it("does not report an answer from an earlier link as this target's outcome", async () => {
    const gate = deferred();
    const { actions, catalog } = harnessOf({
      answer: async (request) => {
        await gate.promise;

        return answered(request);
      },
    });

    const running = actions.run(targetOf(), declarationOf());

    await Promise.resolve();
    catalog.setConnection(GENERATION + 1);

    gate.resolve();

    const outcome = await running;

    expect(outcome).toMatchObject({ state: "unknown", code: "RECONNECTED", sent: true });
    expect(outcome.state).not.toBe("completed");
  });

  it("forgets a request from an ended link and allows the new link to run", async () => {
    const gate = deferred();
    const { actions, sender, catalog, target } = harnessOf({
      answer: async (request) => {
        if (sender.count() === 1) {
          await gate.promise;
        }

        return answered(request);
      },
    });

    const first = actions.run(targetOf(), declarationOf());

    await Promise.resolve();

    // The page re-reads the declaration on the new connection.
    catalog.setConnection(GENERATION + 1);
    catalog.declare(target, [declarationOf()]);

    const second = await actions.run(targetOf(GENERATION + 1), declarationOf());

    gate.resolve();

    const firstOutcome = await first;

    expect(firstOutcome).toMatchObject({ state: "unknown", code: "RECONNECTED" });
    expect(second.state).toBe("completed");
    expect(sender.count()).toBe(2);
    expect(sender.requests[0]?.requestId).not.toBe(sender.requests[1]?.requestId);
  });
});

describe("mod command actions: single flight", () => {
  it("refuses a second request while one is in flight instead of queueing it", async () => {
    const gate = deferred();
    const { actions, sender, target } = harnessOf({
      answer: async (request) => {
        await gate.promise;

        return answered(request);
      },
    });

    const first = actions.run(targetOf(), declarationOf());

    await Promise.resolve();
    expect(actions.pending(target)).toBe(REQUEST_ID);

    const second = await actions.run(targetOf(), declarationOf());

    expect(second).toMatchObject({ state: "refused", code: "BUSY", sent: false });
    expect(sender.count()).toBe(1);

    gate.resolve();

    const firstOutcome = await first;

    expect(firstOutcome.state).toBe("completed");
    expect(actions.pending(target)).toBeNull();

    const third = await actions.run(targetOf(), declarationOf());

    expect(third.state).toBe("completed");
    expect(sender.count()).toBe(2);
  });
});

describe("mod command actions: request id policy", () => {
  it("falls back to a non-empty id when the supplier returns nothing", async () => {
    const catalog = catalogOf();
    const target: ModTarget = { agentId: AGENT, conversationId: CONVERSATION };

    catalog.declare(target, [declarationOf()]);

    const sender = senderOf();
    const actions = createModCommandActions({
      catalog: catalog.catalog,
      engine: engineOf().facts,
      send: sender.send,
      mintRequestId: () => "",
    });

    const outcome: ModCommandOutcome = await actions.run(targetOf(), declarationOf());

    expect(outcome.state).toBe("completed");
    expect(sender.requests[0]?.requestId).toBeTruthy();
    expect(sender.requests[0]?.requestId).not.toBe("");
  });
});
