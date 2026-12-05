/**
 * The host's all-agents rule, at each seam it owns.
 *
 * Five facts are pinned here, in the order the rule is applied:
 *
 * - a widening is granted only when the reader stated it and the permission port
 *   for the current home confirms that every agent there is readable;
 * - a missing declaration, a missing home, a missing port or a port that refuses
 *   or throws is a refusal, and the result names which key was missing;
 * - without a granted widening the search stays in the one agent the pane's claim
 *   verified, which is the only restricted form the shared action supports;
 * - a returned hit that cannot prove agent, conversation and message is dropped
 *   and counted, never kept under a guessed owner;
 * - the composed wiring consults the same rule at both of its gates.
 *
 * The route and the wiring run over fakes, so no Electron process, engine,
 * window or renderer is involved; the pure decision and the reading filter are
 * exercised directly because they are the part another host reuses.
 */

import { MESSAGE_SEARCH_CAPABILITY } from "@haruyuki/core";
import type { CommandReply } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import {
  MESSAGE_SEARCH_IPC_CHANNEL,
  createMessageSearchRoute,
  type MessageSearchActionOutcome,
  type MessageSearchActionRequest,
  type MessageSearchIpcReply,
} from "../message-search-ipc.js";
import { registerMessageSearchWiring } from "../message-search-wiring.js";
import {
  createSearchAllAgentsPolicy,
  decideSearchAllAgents,
  readSearchHitTriple,
  searchReadingWithAttributableHits,
  type SearchAllAgentsPermissionPort,
  type SearchAllAgentsPolicyPorts,
} from "../search-all-agents-policy.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** The claim the page presents. */
const CLAIM = { token: "claim-1", ...PANE } as const;

/** The home the permission port is asked about. */
const HOME = "C:/homes/alpha";

/** One decoded hit, in the shape the shared action produces. */
const HIT = {
  triple: { agentId: PANE.agentId, conversationId: PANE.conversationId, messageId: "message-1" },
  createdAt: "2026-12-01T10:00:00.000Z",
  messageType: "user_message",
  raw: { message_id: "message-1" },
} as const;

/** One whole-message result, in the shape the engine sends. */
const RESULT = {
  message_id: "message-1",
  created_at: "2026-12-01T10:00:00.000Z",
  agent_id: PANE.agentId,
  conversation_id: PANE.conversationId,
  message_type: "user_message",
  content: "needle in the transcript",
} as const;

/**
 * @param readable what the port answers
 * @returns a permission port
 */
function permissionsOf(readable: boolean): SearchAllAgentsPermissionPort {
  return { isAllAgentsReadable: () => readable };
}

/* ------------------------------------------------------------------------- */
/* The decision                                                              */
/* ------------------------------------------------------------------------- */

describe("decideSearchAllAgents", () => {
  it("grants a stated widening the home confirms", () => {
    const port = vi.fn(() => true);

    expect(
      decideSearchAllAgents({
        declared: true,
        home: HOME,
        permissions: { isAllAgentsReadable: port },
      }),
    ).toEqual({ allowed: true });
    expect(port).toHaveBeenCalledWith(HOME);
  });

  it("refuses a widening the reader never stated, whatever the host allows", () => {
    const port = vi.fn(() => true);

    expect(
      decideSearchAllAgents({
        declared: false,
        home: HOME,
        permissions: { isAllAgentsReadable: port },
      }),
    ).toEqual({ allowed: false, denial: "not-selected" });
    // The reader's missing choice is checked first: no permission was consulted.
    expect(port).not.toHaveBeenCalled();
  });

  it("refuses a stated widening when the host knows no home", () => {
    expect(
      decideSearchAllAgents({
        declared: true,
        home: null,
        permissions: permissionsOf(true),
      }),
    ).toEqual({ allowed: false, denial: "home-unknown" });
  });

  it("treats a blank home as unknown rather than as a wildcard", () => {
    expect(
      decideSearchAllAgents({
        declared: true,
        home: "   ",
        permissions: permissionsOf(true),
      }),
    ).toEqual({ allowed: false, denial: "home-unknown" });
  });

  it("refuses when no permission port is wired", () => {
    expect(decideSearchAllAgents({ declared: true, home: HOME, permissions: null })).toEqual({
      allowed: false,
      denial: "permission-port-absent",
    });
  });

  it("refuses when the permission port answers that the home is not readable", () => {
    expect(
      decideSearchAllAgents({
        declared: true,
        home: HOME,
        permissions: permissionsOf(false),
      }),
    ).toEqual({ allowed: false, denial: "permission-refused" });
  });

  it("treats a throwing permission port as a refusal, never a grant", () => {
    const permissions: SearchAllAgentsPermissionPort = {
      isAllAgentsReadable: () => {
        throw new Error("the policy store is unreadable");
      },
    };

    expect(decideSearchAllAgents({ declared: true, home: HOME, permissions })).toEqual({
      allowed: false,
      denial: "permission-failed",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The injectable grant                                                      */
/* ------------------------------------------------------------------------- */

describe("createSearchAllAgentsPolicy", () => {
  it("answers the route's grant question from the decision", () => {
    const policy = createSearchAllAgentsPolicy({
      home: () => HOME,
      permissions: permissionsOf(true),
    });

    expect(policy()).toBe(true);
  });

  it("re-reads the home on every call instead of keeping the composed one", () => {
    let home: string | null = null;
    const port = vi.fn(() => true);
    const policy = createSearchAllAgentsPolicy({
      home: () => home,
      permissions: { isAllAgentsReadable: port },
    });

    expect(policy()).toBe(false);
    expect(port).not.toHaveBeenCalled();

    home = HOME;

    expect(policy()).toBe(true);
    expect(port).toHaveBeenCalledWith(HOME);
  });

  it("refuses when the home getter throws", () => {
    const policy = createSearchAllAgentsPolicy({
      home: () => {
        throw new Error("no runtime yet");
      },
      permissions: permissionsOf(true),
    });

    expect(policy()).toBe(false);
  });

  it("refuses when the host wired no permission port", () => {
    const policy = createSearchAllAgentsPolicy({ home: () => HOME, permissions: null });

    expect(policy()).toBe(false);
  });

  it("refuses when the permission port refuses the home", () => {
    const policy = createSearchAllAgentsPolicy({
      home: () => HOME,
      permissions: permissionsOf(false),
    });

    expect(policy()).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* The returned hit                                                          */
/* ------------------------------------------------------------------------- */

describe("readSearchHitTriple", () => {
  it("reads the three ids a hit proves", () => {
    expect(readSearchHitTriple(HIT)).toEqual(HIT.triple);
  });

  it("answers absent for a hit that is not a record", () => {
    expect(readSearchHitTriple(null)).toBeNull();
    expect(readSearchHitTriple("message-1")).toBeNull();
    expect(readSearchHitTriple([HIT])).toBeNull();
  });

  it("answers absent for a hit without a readable triple", () => {
    expect(readSearchHitTriple({ messageId: "message-1" })).toBeNull();
    expect(readSearchHitTriple({ triple: "message-1" })).toBeNull();
    expect(readSearchHitTriple({ triple: [PANE] })).toBeNull();
  });

  it("answers absent when any id is missing or blank", () => {
    const { triple } = HIT;

    expect(readSearchHitTriple({ triple: { ...triple, messageId: undefined } })).toBeNull();
    expect(readSearchHitTriple({ triple: { ...triple, agentId: "" } })).toBeNull();
    expect(readSearchHitTriple({ triple: { ...triple, conversationId: "  " } })).toBeNull();
  });

  it("does not read a raw engine result as a triple", () => {
    // The raw result names the ids in wire spelling; guessing the triple from it
    // would be a second decode with its own rules, so it is not accepted here.
    expect(readSearchHitTriple(RESULT)).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The reading filter                                                        */
/* ------------------------------------------------------------------------- */

describe("searchReadingWithAttributableHits", () => {
  it("keeps the hits that prove a triple and counts the rest", () => {
    const unattributable = { triple: { agentId: PANE.agentId } };

    const reading = searchReadingWithAttributableHits({
      hits: [HIT, unattributable, RESULT],
      empty: false,
      hidden: 2,
      unattributed: 1,
    });

    expect(reading.hits).toEqual([HIT]);
    expect(reading.hits[0]).toBe(HIT);
    expect(reading.empty).toBe(false);
    expect(reading.hidden).toBe(2);
    expect(reading.unattributed).toBe(3);
  });

  it("recomputes empty when no hit remains", () => {
    const reading = searchReadingWithAttributableHits({
      hits: [{ raw: { message_id: "message-1" } }],
      empty: false,
      hidden: 0,
      unattributed: 0,
    });

    expect(reading).toEqual({ hits: [], empty: true, hidden: 0, unattributed: 1 });
  });

  it("leaves an already empty reading empty", () => {
    expect(
      searchReadingWithAttributableHits({ hits: [], empty: true, hidden: 0, unattributed: 0 }),
    ).toEqual({ hits: [], empty: true, hidden: 0, unattributed: 0 });
  });
});

/* ------------------------------------------------------------------------- */
/* The route under the host rule                                             */
/* ------------------------------------------------------------------------- */

/** What one route harness holds. */
interface RouteHarness {
  readonly calls: readonly MessageSearchActionRequest[];
  send(payload: unknown): Promise<MessageSearchIpcReply>;
}

/**
 * Build the route over a fake action.
 *
 * @param options the granted policy, when a test wants one
 * @returns the route and the requests its action received
 */
function routeHarnessOf(options: { readonly allAgentsAllowed?: () => boolean } = {}): RouteHarness {
  const calls: MessageSearchActionRequest[] = [];
  const search = vi.fn(
    async (request: MessageSearchActionRequest): Promise<MessageSearchActionOutcome> => {
      calls.push(request);

      return {
        ok: true,
        reading: { hits: [HIT], empty: false, hidden: 0, unattributed: 0 },
      };
    },
  );

  const route = createMessageSearchRoute({
    ipc: { handle: () => undefined, removeHandler: () => undefined },
    bindings: { resolve: () => ({ agentId: PANE.agentId, conversationId: PANE.conversationId }) },
    ledger: { keyOf: () => "win-1", generationOf: () => 1 },
    search,
    ...(options.allAgentsAllowed === undefined
      ? {}
      : { allAgentsAllowed: options.allAgentsAllowed }),
  });

  return {
    calls,
    send: async (payload) => (await route({ sender: {} }, payload)) as MessageSearchIpcReply,
  };
}

describe("the route under the host rule", () => {
  it("passes a granted widening to the action without an agent scope", async () => {
    const harness = routeHarnessOf({
      allAgentsAllowed: createSearchAllAgentsPolicy({
        home: () => HOME,
        permissions: permissionsOf(true),
      }),
    });

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    expect(reply.ok).toBe(true);
    expect(harness.calls[0]).toEqual({
      query: "needle",
      allAgents: true,
      runtime: { conversationId: PANE.conversationId },
    });
    expect(harness.calls[0]?.runtime).not.toHaveProperty("agentId");
  });

  it("refuses a stated widening when the permission port refuses the home", async () => {
    const harness = routeHarnessOf({
      allAgentsAllowed: createSearchAllAgentsPolicy({
        home: () => HOME,
        permissions: permissionsOf(false),
      }),
    });

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    expect(reply).toEqual({
      ok: false,
      code: "all-agents-not-authorized",
      detail: "searching every agent is not authorized on this surface",
      engineText: null,
    });
    expect(harness.calls).toHaveLength(0);
  });

  it("refuses a stated widening when the host knows no home", async () => {
    const harness = routeHarnessOf({
      allAgentsAllowed: createSearchAllAgentsPolicy({
        home: () => null,
        permissions: permissionsOf(true),
      }),
    });

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("all-agents-not-authorized");
    expect(harness.calls).toHaveLength(0);
  });

  it("stays in the one verified agent when the reader did not widen", async () => {
    const harness = routeHarnessOf({
      allAgentsAllowed: createSearchAllAgentsPolicy({
        home: () => HOME,
        permissions: permissionsOf(true),
      }),
    });

    await harness.send({ query: "needle", claim: { ...CLAIM } });

    // A grant on the host side does not widen a request that never asked for it.
    expect(harness.calls[0]).toEqual({
      query: "needle",
      runtime: { agentId: PANE.agentId, conversationId: PANE.conversationId },
    });
    expect(harness.calls[0]).not.toHaveProperty("allAgents");
  });

  it("keeps the restricted query in one agent when the host has no permission port", async () => {
    const harness = routeHarnessOf();

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(true);
    expect(harness.calls[0]?.runtime).toEqual({
      agentId: PANE.agentId,
      conversationId: PANE.conversationId,
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The composed wiring                                                       */
/* ------------------------------------------------------------------------- */

/** One answered command carrying a search response. */
function answered(results: readonly unknown[] = [RESULT]): CommandReply {
  return { ok: true, completion: "answered", data: { success: true, results } };
}

/** What one wiring harness holds. */
interface WiringHarness {
  readonly calls: ReadonlyArray<Record<string, unknown>>;
  readonly handlers: Map<string, (event: unknown, raw?: unknown) => unknown>;
  send(payload: unknown): Promise<MessageSearchIpcReply>;
}

/**
 * Build the wiring over fakes.
 *
 * @param options the host policy the composition hands over, when a test wants one
 * @returns the channel's handler and the command calls it made
 */
function wiringHarnessOf(
  options: { readonly allAgentsPolicy?: SearchAllAgentsPolicyPorts } = {},
): WiringHarness {
  const calls: Array<Record<string, unknown>> = [];
  const handlers = new Map<string, (event: unknown, raw?: unknown) => unknown>();

  registerMessageSearchWiring(
    {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    {
      async invoke(call) {
        calls.push(call as Record<string, unknown>);

        return answered();
      },
    },
    { resolve: () => ({ agentId: PANE.agentId, conversationId: PANE.conversationId }) },
    { keyOf: () => "win-1", generationOf: () => 1 },
    options.allAgentsPolicy === undefined ? {} : { allAgentsPolicy: options.allAgentsPolicy },
  );

  return {
    calls,
    handlers,
    async send(payload) {
      const handler = handlers.get(MESSAGE_SEARCH_IPC_CHANNEL);

      if (handler === undefined) throw new Error("the search channel was not registered");

      return (await handler({ sender: {} }, payload)) as MessageSearchIpcReply;
    },
  };
}

describe("the composed wiring", () => {
  it("consults the composed policy before the action may widen", async () => {
    const harness = wiringHarnessOf({
      allAgentsPolicy: { home: () => HOME, permissions: permissionsOf(true) },
    });

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    // The policy gate passed: the refusal is the sender's, not the authorization's.
    expect(reply.ok ? null : reply.code).toBe("refused");
    expect(reply.ok ? null : reply.engineText).toBe(
      "a search that names no agent has no pane connection to run on",
    );
    // No command left the process: a widened search has no agent connection.
    expect(harness.calls).toHaveLength(0);
  });

  it("refuses a widening the composed policy does not grant", async () => {
    const harness = wiringHarnessOf({
      allAgentsPolicy: { home: () => HOME, permissions: permissionsOf(false) },
    });

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("all-agents-not-authorized");
    expect(harness.calls).toHaveLength(0);
  });

  it("queries the one verified agent when no widening was asked for", async () => {
    const harness = wiringHarnessOf({
      allAgentsPolicy: { home: () => HOME, permissions: permissionsOf(true) },
    });

    await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(harness.calls[0]).toEqual({
      capability: MESSAGE_SEARCH_CAPABILITY,
      body: { query: "needle", search_mode: "fts", limit: 10 },
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
    });
  });

  it("returns the attributable hits and their triple", async () => {
    const harness = wiringHarnessOf();

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(true);
    expect(reply.ok ? reply.reading : null).toMatchObject({
      hits: [{ triple: HIT.triple, createdAt: HIT.createdAt, messageType: HIT.messageType }],
      empty: false,
      hidden: 0,
      unattributed: 0,
    });
    expect(reply.ok ? readSearchHitTriple(reply.reading.hits[0]) : null).toEqual(HIT.triple);
  });
});
