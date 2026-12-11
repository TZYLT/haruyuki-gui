/**
 * The desktop's search wiring: one line in the composition root, proven here.
 *
 * What is pinned
 *   - the route is registered on the one channel and removed by its disposer;
 *   - a decoded search reaches the command layer as the search capability, with
 *     the body the shared action built and the runtime the pane's claim verified
 *     -- the page never states a scope;
 *   - the widening is absent unless it was asked for, and refused when the host
 *     has no policy for it;
 *   - a failure the command layer classified reaches the page as the route's own
 *     code, with the engine's sentence kept verbatim.
 *
 * The action is driven through the actually registered handler over a fake
 * `ipcMain`, a fake claim registry and a fake command invoker, so the whole seam
 * this module exists for runs without Electron, an engine or a window.
 */

import { MESSAGE_SEARCH_CAPABILITY } from "@haruyuki/core";
import type { CommandReply } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import { MESSAGE_SEARCH_IPC_CHANNEL, type MessageSearchIpcReply } from "../message-search-ipc.js";
import { registerMessageSearchWiring } from "../message-search-wiring.js";
import type { EngineFacts, HostAgentListing } from "../search-scope.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** The claim the page presents. */
const CLAIM = { token: "claim-1", ...PANE } as const;

/** One whole-message result, in the shape the engine sends. */
const RESULT = {
  message_id: "message-1",
  created_at: "2026-12-01T10:00:00.000Z",
  agent_id: PANE.agentId,
  conversation_id: PANE.conversationId,
  message_type: "user_message",
  content: "needle in the transcript",
} as const;

/** One answered command carrying a search response. */
function answered(results: readonly unknown[] = [RESULT]): CommandReply {
  return { ok: true, completion: "answered", data: { success: true, results } };
}

/** What one harness holds. */
interface Harness {
  readonly calls: ReadonlyArray<Record<string, unknown>>;
  readonly handlers: Map<string, (event: unknown, raw?: unknown) => unknown>;
  readonly dispose: () => void;
  send(payload: unknown): Promise<MessageSearchIpcReply>;
  sendRaw(payload: unknown): Promise<unknown>;
}

/** What the harness lets a case vary; the defaults are the happy path. */
interface HarnessOptions {
  readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
  /** What the command invoker answers; a function sees every call. */
  readonly reply?: CommandReply | ((call: Record<string, unknown>) => CommandReply);
  readonly allAgentsAllowed?: () => boolean;
  /** The connection facts the restricted composition reads. */
  readonly facts?: () => EngineFacts | null;
  /** The listing the restricted composition reads. */
  readonly listAgents?: () => Promise<HostAgentListing>;
  /** The reader's confirmation; the default declines. */
  readonly confirm?: (text: string) => Promise<boolean>;
  /** The reader's cross-agent open confirmation; the default declines. */
  readonly confirmOpen?: (text: string) => Promise<boolean>;
}

/**
 * Build the wiring over fakes.
 *
 * `binding` is the pair the claim registry answers with; `reply` is what the
 * command invoker answers; the scope member is where a case states the host
 * facts a widening reads. The defaults are the happy path, and the default
 * confirmation declines so a case that installs nothing widens nothing.
 */
function harnessOf(options: HarnessOptions = {}): Harness {
  const calls: Array<Record<string, unknown>> = [];
  const handlers = new Map<string, (event: unknown, raw?: unknown) => unknown>();
  const binding =
    options.binding === undefined
      ? { agentId: PANE.agentId, conversationId: PANE.conversationId }
      : options.binding;

  const scope = {
    facts: options.facts ?? ((): EngineFacts => ({ home: "home-a", generation: 1 })),
    listAgents:
      options.listAgents ?? (async (): Promise<HostAgentListing> => ({ ok: true, agents: [] })),
    confirm: options.confirm ?? (async (): Promise<boolean> => false),
    confirmOpen: options.confirmOpen ?? (async (): Promise<boolean> => false),
  };

  const dispose = registerMessageSearchWiring(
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
        const record = call as Record<string, unknown>;

        calls.push(record);

        if (options.reply === undefined) return answered();

        return typeof options.reply === "function" ? options.reply(record) : options.reply;
      },
    },
    { resolve: () => binding },
    { keyOf: () => "win-1", generationOf: () => 1 },
    {
      ...(options.allAgentsAllowed === undefined
        ? {}
        : { allAgentsAllowed: options.allAgentsAllowed }),
      scope,
    },
  );

  /**
   * Send one frame through the actually registered handler.
   *
   * @param payload the frame @returns the raw answer
   */
  async function sendRaw(payload: unknown): Promise<unknown> {
    const handler = handlers.get(MESSAGE_SEARCH_IPC_CHANNEL);

    if (handler === undefined) throw new Error("the search channel was not registered");

    return handler({ sender: {} }, payload);
  }

  return {
    calls,
    handlers,
    dispose,
    async send(payload) {
      return (await sendRaw(payload)) as MessageSearchIpcReply;
    },
    sendRaw,
  };
}

describe("registerMessageSearchWiring", () => {
  it("registers the route on the shared channel and removes it on dispose", () => {
    const harness = harnessOf();

    expect(harness.handlers.has(MESSAGE_SEARCH_IPC_CHANNEL)).toBe(true);

    harness.dispose();

    expect(harness.handlers.has(MESSAGE_SEARCH_IPC_CHANNEL)).toBe(false);
  });

  it("sends the action's request as the search capability with the verified runtime", async () => {
    const harness = harnessOf();

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(true);
    expect(harness.calls).toHaveLength(1);
    expect(harness.calls[0]).toEqual({
      capability: MESSAGE_SEARCH_CAPABILITY,
      body: { query: "needle", search_mode: "fts", limit: 10 },
      runtime: { agent_id: PANE.agentId, conversation_id: PANE.conversationId },
    });
  });

  it("never adds the widening to a request that did not ask for it", async () => {
    const harness = harnessOf();

    await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(harness.calls[0]?.["body"]).not.toHaveProperty("all_agents");
  });

  it("answers with the reading the shared action decoded", async () => {
    const harness = harnessOf();

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply).toEqual({
      ok: true,
      reading: {
        hits: [
          {
            triple: {
              agentId: PANE.agentId,
              conversationId: PANE.conversationId,
              messageId: "message-1",
            },
            createdAt: "2026-12-01T10:00:00.000Z",
            messageType: "user_message",
            // The route projects the whole message into the text a row draws; the
            // hit's identity fields above are untouched.
            raw: { text: "needle in the transcript", truncated: false, reason: null },
          },
        ],
        empty: false,
        hidden: 0,
        unattributed: 0,
      },
    });
  });
});

describe("the classified answer", () => {
  it("keeps the engine's own sentence when it refused", async () => {
    const harness = harnessOf({
      reply: { ok: false, code: "REJECTED", detail: "denied", engineText: "no such conversation" },
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the command",
      engineText: "no such conversation",
    });
  });

  it("maps a command-layer channel failure to the disconnected code", async () => {
    const harness = harnessOf({
      reply: { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" },
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(false);
    expect(reply.ok ? null : reply.code).toBe("disconnected");
  });

  it("passes the engine's timeout through as a timeout", async () => {
    const harness = harnessOf({
      reply: { ok: false, code: "TIMEOUT", detail: "timeout after 10000 ms" },
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("timeout");
  });

  it("refuses a claim the pane's ledger no longer knows", async () => {
    const harness = harnessOf({ binding: null });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("not-claimed");
    expect(harness.calls).toHaveLength(0);
  });

  it("refuses a claim that resolves to another pair", async () => {
    const harness = harnessOf({ binding: { agentId: "agent-b", conversationId: "conv-9" } });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("claim-mismatch");
    expect(harness.calls).toHaveLength(0);
  });

  it("does not widen without a host policy", async () => {
    const harness = harnessOf();

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("all-agents-not-authorized");
    expect(harness.calls).toHaveLength(0);
  });

  it("refuses a granted widening that names no agent connection", async () => {
    const harness = harnessOf({ allAgentsAllowed: () => true });

    const reply = await harness.send({ query: "needle", all_agents: true, claim: { ...CLAIM } });

    // The action builds the widened request without an agent; the command layer
    // addresses its connection by agent, so the sender refuses before any send.
    expect(reply.ok ? null : reply.code).toBe("refused");
    expect(harness.calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* The restricted-set family                                                 */
/* ------------------------------------------------------------------------- */

/** Two agents this home lists; the rows a selector may offer. */
const LISTING: HostAgentListing = {
  ok: true,
  agents: [
    { id: "agent-a", name: "Alpha" },
    { id: "agent-b", name: "Beta" },
  ],
};

/** One search result for the agent that was asked. */
function resultFor(call: Record<string, unknown>): CommandReply {
  const runtime = call["runtime"] as {
    readonly agent_id: string;
    readonly conversation_id: string;
  };

  return answered([
    {
      message_id: `m-${runtime.agent_id}`,
      created_at: "2026-12-01T10:00:00.000Z",
      agent_id: runtime.agent_id,
      conversation_id: runtime.conversation_id,
      message_type: "user_message",
      content: "needle in the transcript",
    },
  ]);
}

/* ------------------------------------------------------------------------- */
/* The visibility re-check                                                   */
/* ------------------------------------------------------------------------- */

/** One whole-message result for an agent that was not the one asked. */
const FOREIGN_RESULT = {
  message_id: "message-foreign",
  created_at: "2026-12-01T10:00:00.000Z",
  agent_id: "agent-b",
  conversation_id: "conv-b",
  message_type: "user_message",
  content: "another agent's words",
} as const;

/** @param hit one reading row, as the route forwards it @returns its triple */
function readTriple(hit: unknown): { readonly agentId: string } {
  return (hit as { readonly triple: { readonly agentId: string } }).triple;
}

describe("the visibility re-check", () => {
  it("drops a row one agent's answer attributed to another agent", async () => {
    const harness = harnessOf({ reply: answered([RESULT, FOREIGN_RESULT]) });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    if (!reply.ok) throw new Error(reply.detail);

    expect(reply.reading.hits.map((hit) => readTriple(hit).agentId)).toEqual([PANE.agentId]);
    // The dropped row is counted, not silently removed: a search that hid a row
    // and said nothing would read as a search that matched less.
    expect(reply.reading.hidden).toBe(1);
  });

  it("re-checks each agent's answer in a restricted run", async () => {
    const harness = harnessOf({
      listAgents: async () => LISTING,
      confirm: async () => true,
      reply: (call) => {
        const runtime = call["runtime"] as {
          readonly agent_id: string;
          readonly conversation_id: string;
        };
        const otherAgent = runtime.agent_id === "agent-a" ? "agent-b" : "agent-a";

        // Each answer carries one row for the agent asked and one row for the
        // other agent: only the first is this call's to show.
        return answered([
          {
            message_id: `m-${runtime.agent_id}`,
            created_at: "2026-12-01T10:00:00.000Z",
            agent_id: runtime.agent_id,
            conversation_id: runtime.conversation_id,
            message_type: "user_message",
            content: "needle in the transcript",
          },
          {
            ...FOREIGN_RESULT,
            message_id: `foreign-for-${runtime.agent_id}`,
            agent_id: otherAgent,
          },
        ]);
      },
    });

    await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-a", "agent-b"],
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    if (!reply.ok) throw new Error(reply.detail);

    expect(reply.reading.hits.map((hit) => readTriple(hit).agentId).sort()).toEqual([
      "agent-a",
      "agent-b",
    ]);
    expect(reply.reading.hidden).toBe(2);
  });
});

describe("the restricted-set family", () => {
  it("answers a listing with exactly the agents the host proved", async () => {
    const harness = harnessOf({ listAgents: async () => LISTING });

    const reply = await harness.sendRaw({ kind: "scope.list", claim: { ...CLAIM } });

    expect(reply).toEqual({ ok: true, agents: LISTING.agents, selected: [] });
  });

  it("answers a listing the host could not read with its sentence", async () => {
    const harness = harnessOf({
      listAgents: async () => ({
        ok: false,
        reason: "home-unknown",
        detail: "no engine home is in force",
      }),
    });

    const reply = (await harness.sendRaw({
      kind: "scope.list",
      claim: { ...CLAIM },
    })) as { readonly ok: boolean; readonly code: string; readonly message: string };

    expect(reply.ok).toBe(false);
    expect(reply.code).toBe("refused");
    expect(reply.message).toContain("no engine home is in force");
  });

  it("requires a readable pane claim for every scope frame", async () => {
    const harness = harnessOf({ listAgents: async () => LISTING });

    expect(await harness.sendRaw({ kind: "scope.list" })).toEqual({
      ok: false,
      code: "invalid-request",
      message: "The scope request could not be read.",
    });
  });

  it("changes nothing when the reader did not confirm", async () => {
    const harness = harnessOf({ listAgents: async () => LISTING });
    const choose = await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-b"],
    });

    expect(choose).toMatchObject({ ok: true, changed: false, selected: [] });

    await harness.send({ query: "needle", claim: { ...CLAIM } });

    const searches = harness.calls.filter(
      (call) => call["capability"] === MESSAGE_SEARCH_CAPABILITY,
    );

    expect(searches).toHaveLength(1);
    expect((searches[0]?.["runtime"] as { readonly agent_id: string }).agent_id).toBe(PANE.agentId);
  });

  it("names every agent in the confirmation, then searches once per agent", async () => {
    const confirm = vi.fn(async (_text: string) => true);
    const harness = harnessOf({
      listAgents: async () => LISTING,
      confirm,
      reply: (call) => resultFor(call),
    });

    const choose = await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-a", "agent-b"],
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toContain("agent agent-a");
    expect(confirm.mock.calls[0]?.[0]).toContain("agent agent-b");
    expect(choose).toMatchObject({ ok: true, changed: true, selected: ["agent-a", "agent-b"] });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    if (!reply.ok) throw new Error(reply.detail);

    const searches = harness.calls.filter(
      (call) => call["capability"] === MESSAGE_SEARCH_CAPABILITY,
    );

    expect(
      searches.map((call) => (call["runtime"] as { readonly agent_id: string }).agent_id),
    ).toEqual(["agent-a", "agent-b"]);
    // One row per (conversation, message): each agent answered its own message.
    expect(reply.reading.hits).toHaveLength(2);
    expect(reply.reading.coverage).toEqual({
      requested: ["agent-a", "agent-b"],
      answered: ["agent-a", "agent-b"],
      failed: [],
    });
  });

  it("opens a row only while the applied set still covers it", async () => {
    const harness = harnessOf({
      listAgents: async () => LISTING,
      confirm: async () => true,
      reply: (call) => resultFor(call),
    });

    await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-a", "agent-b"],
    });
    await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(
      await harness.sendRaw({
        kind: "scope.open",
        claim: { ...CLAIM },
        agentId: "agent-a",
        conversationId: PANE.conversationId,
        messageId: "m-agent-a",
      }),
    ).toEqual({ ok: true });

    const refused = (await harness.sendRaw({
      kind: "scope.open",
      claim: { ...CLAIM },
      agentId: "agent-z",
      conversationId: "conv-z",
      messageId: "m-z",
    })) as { readonly ok: boolean; readonly code: string; readonly message: string };

    expect(refused.ok).toBe(false);
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("does not cover this result's agent");
  });

  it("does not ask before opening a row from this pane's own agent", async () => {
    const confirmOpen = vi.fn(async (_text: string) => true);
    const harness = harnessOf({
      listAgents: async () => LISTING,
      confirm: async () => true,
      confirmOpen,
      reply: (call) => resultFor(call),
    });

    await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-a", "agent-b"],
    });
    await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(
      await harness.sendRaw({
        kind: "scope.open",
        claim: { ...CLAIM },
        agentId: "agent-a",
        conversationId: PANE.conversationId,
        messageId: "m-agent-a",
      }),
    ).toEqual({ ok: true });
    expect(confirmOpen).not.toHaveBeenCalled();
  });

  it("asks before opening another agent's row and obeys a decline", async () => {
    const confirmOpen = vi.fn(async (_text: string) => false);
    const harness = harnessOf({
      listAgents: async () => LISTING,
      confirm: async () => true,
      confirmOpen,
      reply: (call) => resultFor(call),
    });

    await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-a", "agent-b"],
    });
    await harness.send({ query: "needle", claim: { ...CLAIM } });

    const reply = (await harness.sendRaw({
      kind: "scope.open",
      claim: { ...CLAIM },
      agentId: "agent-b",
      conversationId: "conv-agent-b",
      messageId: "m-agent-b",
    })) as { readonly ok: boolean; readonly code: string; readonly message: string };

    expect(confirmOpen).toHaveBeenCalledTimes(1);

    const sentence = confirmOpen.mock.calls[0]?.[0] ?? "";

    // The question names both agents, so a reader can decline without
    // remembering which row was pressed.
    expect(sentence).toContain("agent agent-b");
    expect(sentence).toContain("agent agent-a");
    expect(reply.ok).toBe(false);
    expect(reply.code).toBe("refused");
    expect(reply.message).toContain("cancelled");
  });

  it("opens another agent's row once the reader confirms", async () => {
    const confirmOpen = vi.fn(async (_text: string) => true);
    const harness = harnessOf({
      listAgents: async () => LISTING,
      confirm: async () => true,
      confirmOpen,
      reply: (call) => resultFor(call),
    });

    await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-a", "agent-b"],
    });
    await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(
      await harness.sendRaw({
        kind: "scope.open",
        claim: { ...CLAIM },
        agentId: "agent-b",
        conversationId: "conv-agent-b",
        messageId: "m-agent-b",
      }),
    ).toEqual({ ok: true });
    expect(confirmOpen).toHaveBeenCalledTimes(1);
  });

  it("does not ask when the applied scope already refuses the row", async () => {
    const confirmOpen = vi.fn(async (_text: string) => true);
    const harness = harnessOf({ confirmOpen });

    await harness.send({ query: "needle", claim: { ...CLAIM } });

    const reply = (await harness.sendRaw({
      kind: "scope.open",
      claim: { ...CLAIM },
      agentId: "agent-b",
      conversationId: "conv-b",
      messageId: "m-b",
    })) as { readonly ok: boolean; readonly code: string };

    expect(confirmOpen).not.toHaveBeenCalled();
    expect(reply.ok).toBe(false);
    expect(reply.code).toBe("refused");
  });

  it("refuses the whole answer when the engine moved during the run", async () => {
    let facts: EngineFacts = { home: "home-a", generation: 1 };
    const harness = harnessOf({
      listAgents: async () => LISTING,
      confirm: async () => true,
      facts: () => facts,
      reply: (call) => {
        const reply = resultFor(call);

        // The child restarts after the first agent's search: the second call
        // would describe another engine.
        facts = { home: "home-b", generation: 2 };

        return reply;
      },
    });

    await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-a", "agent-b"],
    });

    const reply = (await harness.send({ query: "needle", claim: { ...CLAIM } })) as {
      readonly ok: boolean;
      readonly code: string;
      readonly engineText: string | null;
    };

    expect(reply.ok).toBe(false);
    expect(reply.code).toBe("invalid-scope");
    expect(reply.engineText).toContain("changed while the search ran");
  });

  it("refuses a chosen set whose agents this home does not list", async () => {
    const confirm = vi.fn(async (_text: string) => true);
    const harness = harnessOf({ listAgents: async () => LISTING, confirm });

    const reply = (await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: ["agent-z"],
    })) as { readonly ok: boolean; readonly code: string; readonly message: string };

    expect(confirm).not.toHaveBeenCalled();
    expect(reply.ok).toBe(false);
    expect(reply.code).toBe("refused");
    expect(reply.message).toContain("None of the chosen agents is listed");
  });

  it("refuses a selection that names no agent instead of searching everything", async () => {
    const confirm = vi.fn(async (_text: string) => true);
    const harness = harnessOf({ listAgents: async () => LISTING, confirm });

    const reply = (await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: [],
    })) as { readonly ok: boolean; readonly code: string; readonly message: string };

    expect(reply.ok).toBe(false);
    expect(reply.code).toBe("invalid-request");
    expect(reply.message).toContain("No agent was named");
    expect(confirm).not.toHaveBeenCalled();

    // Nothing ran: an empty choice is not a query of everything.
    await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(harness.calls).toHaveLength(1);
    expect((harness.calls[0]?.["runtime"] as { readonly agent_id: string }).agent_id).toBe(
      PANE.agentId,
    );
  });

  it("accepts a whole listing longer than sixty-four agents and searches each of them", async () => {
    const agents = Array.from({ length: 70 }, (_unused, index) => ({
      id: `agent-${String(index).padStart(2, "0")}`,
      name: `Agent ${String(index)}`,
    }));
    const confirm = vi.fn(async (_text: string) => true);
    const harness = harnessOf({
      listAgents: async () => ({ ok: true, agents }),
      confirm,
      reply: (call) => resultFor(call),
    });

    const choose = (await harness.sendRaw({
      kind: "scope.choose",
      claim: { ...CLAIM },
      agentIds: agents.map((agent) => agent.id),
    })) as {
      readonly ok: boolean;
      readonly changed: boolean;
      readonly selected: readonly string[];
    };

    expect(choose.ok).toBe(true);
    expect(choose.changed).toBe(true);
    expect(choose.selected).toHaveLength(70);
    expect(confirm).toHaveBeenCalledTimes(1);
    // The sentence names the list as it stands now, not a promise about agents
    // that may appear later.
    expect(confirm.mock.calls[0]?.[0]).toContain("70 agents");
    expect(confirm.mock.calls[0]?.[0]).toContain("an agent created afterwards is not included");

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    if (!reply.ok) throw new Error(reply.detail);

    const searches = harness.calls.filter(
      (call) => call["capability"] === MESSAGE_SEARCH_CAPABILITY,
    );

    expect(searches).toHaveLength(70);
    expect(new Set(searches.map((call) => JSON.stringify(call["runtime"]))).size).toBe(70);
    // Every agent is accounted for in the coverage the page draws.
    expect(reply.reading.coverage?.requested).toHaveLength(70);
    expect(reply.reading.coverage?.answered).toHaveLength(70);
  });
});
