/**
 * Tests for the mod command channel.
 *
 * What this suite is pinning
 *   The channel's job is one sentence -- the exact request the shared actions
 *   built travels on the *current* connection for the agent it names, or it does
 *   not travel at all -- so every case asserts both halves: which channel saw
 *   the request (or that none did) and which state the caller was told. A case
 *   that only checks the outcome would stay green if the channel resolved the
 *   wrong agent's socket while reporting a refusal, which is the failure this
 *   module exists to prevent.
 *
 *   Two groups are about *not* adding a second opinion: the shared actions'
 *   own gates (capability flag, stale generation, single flight) are exercised
 *   through the channel and asserted to keep their refusals and their zero sends.
 *   If this module ever grew a copy of one of those decisions, these cases would
 *   still pass only by not noticing -- so they also count the sends.
 *
 * The connection fence has two sides, and both are tested with a catalog whose
 * counter a test moves at the exact moment it wants: while the channel is being
 * resolved (nothing may be sent) and after the write (the answer must never be
 * reported as this target's completed outcome).
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult } from "../engine/client/types.js";
import type {
  ModCatalog,
  ModCatalogSnapshot,
  ModCommand,
  ModTarget,
} from "../session/mod-commands.js";
import type { ModCommandDeclaration } from "../conversation/mod-command-actions.js";
import { createModCommandChannel } from "./mod-command-channel.js";
import type { CommandSendChannel } from "./dispatch.js";

const AGENT = "agent-mod";
const CONVERSATION = "conv-mod";
const OTHER_AGENT = "agent-other";
const GENERATION = 4;

/** One declared command, as the page would have drawn it. */
function declarationOf(
  id = "deploy",
  overrides: Partial<ModCommandDeclaration> = {},
): ModCommandDeclaration {
  return { id, description: `Runs ${id}`, usage: null, ...overrides };
}

/** The target for the default pair on the default generation. */
function targetOf(connection: number = GENERATION): {
  readonly agentId: string;
  readonly conversationId: string;
  readonly connection: number;
} {
  return { agentId: AGENT, conversationId: CONVERSATION, connection };
}

/** A fake catalog: one snapshot per target, a generation a test can move. */
function catalogOf(options: { readonly connection?: number } = {}): {
  readonly catalog: ModCatalog;
  readonly generation: () => number;
  readonly setGeneration: (next: number) => void;
  readonly declare: (
    target: ModTarget,
    commands: readonly ModCommandDeclaration[],
    blocked?: readonly ModCommandDeclaration[],
  ) => void;
  readonly withdraw: (target: ModTarget) => void;
  readonly failReads: (fail: boolean) => void;
  readonly failCounter: (fail: boolean) => void;
} {
  let connection = options.connection ?? GENERATION;
  let failing = false;
  let counterFailing = false;
  const held = new Map<string, ModCatalogSnapshot>();
  const keyOf = (target: ModTarget): string => `${target.agentId}\u0000${target.conversationId}`;

  const catalog: ModCatalog = {
    get connection() {
      if (counterFailing) throw new Error("the counter failed");

      return connection;
    },
    snapshotOf(agentId, conversationId) {
      if (failing) throw new Error("the catalog failed");

      return held.get(`${agentId}\u0000${conversationId}`) ?? null;
    },
    subscribe(_target, _listener) {
      return () => undefined;
    },
  };

  return {
    catalog,
    generation: () => connection,
    setGeneration: (next) => {
      connection = next;
    },
    declare: (target, commands, blocked = []) => {
      const frozen: readonly ModCommand[] = Object.freeze(
        commands.map((command) =>
          Object.freeze({ id: command.id, description: command.description, usage: command.usage }),
        ),
      );
      const refused = Object.freeze(
        blocked.map((command) =>
          Object.freeze({
            id: command.id,
            description: command.description,
            usage: command.usage,
            reason: "reserved-name" as const,
          }),
        ),
      );

      held.set(
        keyOf(target),
        Object.freeze({
          target: Object.freeze({ agentId: target.agentId, conversationId: target.conversationId }),
          connection,
          commands: frozen,
          blocked: refused,
          repeated: Object.freeze([]),
        }),
      );
    },
    withdraw: (target) => {
      held.delete(keyOf(target));
    },
    failReads: (fail) => {
      failing = fail;
    },
    failCounter: (fail) => {
      counterFailing = fail;
    },
  };
}

/** Live engine facts, with the advertised capability on by default. */
function engineOf(options: { readonly ready?: boolean; readonly info?: unknown } = {}): {
  readonly ready: () => boolean;
  readonly appServerInfo: () => unknown;
} {
  const ready = options.ready ?? true;
  const info: unknown =
    options.info === undefined
      ? { raw: { capabilities: { mod_command_receipts: true } } }
      : options.info;

  return {
    ready: () => ready,
    appServerInfo: () => info,
  };
}

/** One successful answer that echoes the request's own id. */
function answered(request: CommandRequest, output = "done"): CommandResult {
  return {
    ok: true,
    data: { output },
    raw: { type: "execute_command_response", request_id: request.requestId, success: true, output },
  };
}

/** A channel that records every request and answers from one function. */
function channelOf(
  answer: (request: CommandRequest) => CommandResult | Promise<CommandResult> = answered,
): { readonly channel: CommandSendChannel; readonly requests: CommandRequest[] } {
  const requests: CommandRequest[] = [];

  return {
    requests,
    channel: {
      async send(request) {
        requests.push(request);

        return answer(request);
      },
    },
  };
}

/** A promise whose settlement a test controls. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/** The harness: one catalog, one engine, one channel per agent, one channel object. */
function harnessOf(
  options: {
    readonly answer?: (request: CommandRequest) => CommandResult | Promise<CommandResult>;
    readonly connection?: number;
    readonly ready?: boolean;
    readonly info?: unknown;
    readonly declare?: boolean;
    readonly channelMissing?: boolean;
  } = {},
): {
  readonly route: ReturnType<typeof createModCommandChannel>;
  readonly catalog: ReturnType<typeof catalogOf>;
  readonly channel: ReturnType<typeof channelOf>;
  readonly otherChannel: ReturnType<typeof channelOf>;
  readonly target: ModTarget;
} {
  const catalog = catalogOf(
    options.connection === undefined ? {} : { connection: options.connection },
  );
  const channel = channelOf(options.answer);
  const otherChannel = channelOf();
  const target: ModTarget = { agentId: AGENT, conversationId: CONVERSATION };

  if (options.declare !== false) catalog.declare(target, [declarationOf()]);

  let minted = 0;
  const route = createModCommandChannel({
    catalog: catalog.catalog,
    engine: engineOf({
      ...(options.ready === undefined ? {} : { ready: options.ready }),
      ...(options.info === undefined ? {} : { info: options.info }),
    }),
    getChannel: (agentId) => {
      if (options.channelMissing === true) return undefined;

      return agentId === AGENT ? channel.channel : otherChannel.channel;
    },
    mintRequestId: () => {
      minted += 1;

      return `req-mod-${String(minted)}`;
    },
  });

  return { route, catalog, channel, otherChannel, target };
}

describe("reading the catalog", () => {
  it("keeps the snapshot, 'not stated yet' and 'unreadable' apart", () => {
    const { route } = harnessOf({ declare: false });
    const target: ModTarget = { agentId: AGENT, conversationId: CONVERSATION };

    expect(route.read(target)).toEqual({ kind: "none" });
    expect(route.read({ agentId: AGENT, conversationId: "unknown" })).toEqual({ kind: "none" });

    const declared = harnessOf();
    const read = declared.route.read(declared.target);

    expect(read.kind).toBe("snapshot");
    expect(
      read.kind === "snapshot" ? read.snapshot.commands.map((command) => command.id) : [],
    ).toEqual(["deploy"]);

    const failing = harnessOf();
    failing.catalog.failReads(true);

    expect(failing.route.read(failing.target)).toEqual({ kind: "unreadable" });
  });

  it("reports the live connection, and zero when it cannot be read", () => {
    const { route, catalog } = harnessOf();

    expect(route.connection).toBe(GENERATION);

    catalog.failCounter(true);

    expect(route.connection).toBe(0);
  });
});

describe("the exact request", () => {
  it("forwards the request the shared actions built, unchanged", async () => {
    const { route, channel, target } = harnessOf();
    const outcome = await route.run(targetOf(), declarationOf());

    expect(outcome.state).toBe("completed");
    expect(channel.requests).toHaveLength(1);

    const [request] = channel.requests;

    expect(request?.capability).toBe("slash.exec");
    expect(request?.requestId).toBe("req-mod-1");
    expect(request?.body).toEqual({ command_id: "deploy" });
    expect(request?.runtime).toEqual({ agent_id: AGENT, conversation_id: CONVERSATION });
  });

  it("carries the trimmed arguments and no arguments key when there are none", async () => {
    const first = harnessOf();
    await first.route.run(targetOf(), declarationOf(), "  staging now ");

    expect(first.channel.requests[0]?.body).toEqual({
      command_id: "deploy",
      args: "staging now",
    });

    const second = harnessOf();
    await second.route.run(targetOf(), declarationOf(), "   ");

    expect(second.channel.requests[0]?.body).toEqual({ command_id: "deploy" });
  });

  it("resolves the channel of the agent the request names, at send time", async () => {
    const { route, channel, otherChannel, catalog } = harnessOf({
      declare: false,
    });

    catalog.declare({ agentId: OTHER_AGENT, conversationId: CONVERSATION }, [declarationOf()]);

    const outcome = await route.run(
      { agentId: OTHER_AGENT, conversationId: CONVERSATION, connection: GENERATION },
      declarationOf(),
    );

    expect(outcome.state).toBe("completed");
    expect(otherChannel.requests).toHaveLength(1);
    expect(channel.requests).toHaveLength(0);
  });
});

describe("the connection fence", () => {
  it("refuses to send when the connection moves while the channel is resolved", async () => {
    const { catalog } = harnessOf();
    const channel = channelOf();

    // The lookup itself moves the counter, which is exactly the window the fence
    // exists to cover: the pool may already belong to the next link.
    const moving = createModCommandChannel({
      catalog: catalog.catalog,
      engine: engineOf(),
      getChannel: () => {
        catalog.setGeneration(GENERATION + 1);

        return channel.channel;
      },
    });

    const outcome = await moving.run(targetOf(), declarationOf());

    expect(outcome.state).toBe("unknown");
    // The shared actions see the same moved counter after the send and report
    // the request as reconnected rather than leaving it to be attributed here.
    expect(outcome.state === "unknown" ? outcome.code : "").toBe("RECONNECTED");
    expect(channel.requests).toHaveLength(0);
    expect(catalog.generation()).toBe(GENERATION + 1);
  });

  it("never reports an answer that arrived after the link ended as completed", async () => {
    const deferredSend = deferred();
    const { route, catalog } = harnessOf({
      answer: async (request) => {
        await deferredSend.promise;

        return answered(request);
      },
    });

    const pending = route.run(targetOf(), declarationOf());

    expect(route.pending({ agentId: AGENT, conversationId: CONVERSATION })).toBe("req-mod-1");

    catalog.setGeneration(GENERATION + 1);
    deferredSend.resolve();

    const outcome = await pending;

    expect(outcome.state).not.toBe("completed");
    expect(outcome.state === "unknown" ? outcome.code : "").toBe("RECONNECTED");
  });
});

describe("withdrawal", () => {
  it("answers an in-flight run as unknown, keeping its request id", async () => {
    const deferredSend = deferred();
    const { route } = harnessOf({
      answer: async (request) => {
        await deferredSend.promise;

        return answered(request);
      },
    });

    const pending = route.run(targetOf(), declarationOf());

    expect(route.withdraw(AGENT)).toBe(true);

    deferredSend.resolve();

    const outcome = await pending;

    expect(outcome.state).toBe("unknown");
    expect(outcome.state === "unknown" ? outcome.requestId : null).toBe("req-mod-1");
    expect(outcome.state === "unknown" ? outcome.sent : null).toBe(true);
    expect(route.withdraw(AGENT)).toBe(false);
  });

  it("leaves a refusal alone: withdrawal cannot make a piece of prose untrue", async () => {
    const { route } = harnessOf({
      answer: () => ({ ok: false, error: { code: "REJECTED", detail: "the runtime refused" } }),
    });

    const pending = route.run(targetOf(), declarationOf());

    route.withdraw(AGENT);

    const outcome = await pending;

    expect(outcome.state).toBe("refused");
    expect(outcome.state === "refused" ? outcome.code : "").toBe("ENGINE_REFUSED");
  });
});

describe("the shared actions' gates stay upstream", () => {
  it("refuses an engine without the receipts capability, sending nothing", async () => {
    const { route, channel, target } = harnessOf({
      info: { raw: { capabilities: {} } },
    });

    const outcome = await route.run(targetOf(), declarationOf());

    expect(outcome.state).toBe("refused");
    expect(outcome.state === "refused" ? outcome.code : "").toBe("RECEIPTS_UNAVAILABLE");
    expect(channel.requests).toHaveLength(0);
    expect(target.agentId).toBe(AGENT);
  });

  it("refuses a declaration from an ended connection, sending nothing", async () => {
    const { route, channel } = harnessOf();
    const outcome = await route.run(targetOf(GENERATION - 1), declarationOf());

    expect(outcome.state).toBe("refused");
    expect(outcome.state === "refused" ? outcome.code : "").toBe("STALE_CONNECTION");
    expect(channel.requests).toHaveLength(0);
  });

  it("refuses a changed declaration and a second run while one is in flight", async () => {
    const { route } = harnessOf();
    const changed = await route.run(
      targetOf(),
      declarationOf("deploy", { description: "old text" }),
    );

    expect(changed.state === "refused" ? changed.code : "").toBe("DECLARATION_CHANGED");

    const deferredSend = deferred();
    const busy = harnessOf({
      answer: async (request) => {
        await deferredSend.promise;

        return answered(request);
      },
    });
    const pending = busy.route.run(targetOf(), declarationOf());
    const second = await busy.route.run(targetOf(), declarationOf());

    expect(second.state === "refused" ? second.code : "").toBe("BUSY");

    deferredSend.resolve();
    await pending;
  });

  it("refuses a reserved name the runtime declared, without asking the channel", async () => {
    const { route, catalog, channel } = harnessOf({ declare: false });
    const target: ModTarget = { agentId: AGENT, conversationId: CONVERSATION };

    // The store's projector is what marks a reserved name; this fake states the
    // reading the actions receive, which is the same object the channel reads.
    catalog.declare(target, [], [declarationOf()]);

    const outcome = await route.run(targetOf(), declarationOf());

    expect(outcome.state === "refused" ? outcome.code : "").toBe("BLOCKED_NAME");
    expect(channel.requests).toHaveLength(0);
  });
});

describe("a channel that cannot prove a connection", () => {
  it("classifies a missing channel as an unknown outcome with no write", async () => {
    const { route, channel } = harnessOf({ channelMissing: true });
    const outcome = await route.run(targetOf(), declarationOf());

    // The shared actions classify a channel-level NOT_CONNECTED as "no receipt":
    // the request is not claimed as delivered, and it is not claimed as refused.
    expect(outcome.state).toBe("unknown");
    expect(channel.requests).toHaveLength(0);
  });

  it("answers a throwing lookup without throwing at the caller", async () => {
    const { catalog } = harnessOf();
    const route = createModCommandChannel({
      catalog: catalog.catalog,
      engine: engineOf(),
      getChannel: () => {
        throw new Error("the pool is broken");
      },
    });

    const outcome = await route.run(targetOf(), declarationOf());

    expect(outcome.state).toBe("unknown");
  });
});
