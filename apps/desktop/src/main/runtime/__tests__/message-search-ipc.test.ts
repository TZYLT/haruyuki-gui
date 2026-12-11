/**
 * The main process's renderer route over the shared message search.
 *
 * Three layers are pinned here, each at the seam it owns: an untrusted payload
 * becomes a request or a refusal; a presented claim is re-resolved to the pair
 * the pane was verified for (or refused); and a settled search becomes a reading,
 * one classified failure, or `stale` when the answer outlived its pane. The
 * action is a fake, so no Electron process, no engine and no command layer is
 * involved.
 *
 * The runtime the action receives is asserted field by field: it is the one fact
 * this route exists to own, and it is the one thing a reader of the code cannot
 * check by eye -- the page states a query, never a scope.
 */

import { describe, expect, it, vi } from "vitest";

import {
  MESSAGE_SEARCH_IPC_CHANNEL,
  createMessageSearchRoute,
  readMessageSearchIpcRequest,
  registerMessageSearchIpc,
  resolveAppliedScope,
  type MessageSearchActionOutcome,
  type MessageSearchActionRequest,
  type MessageSearchIpcDeps,
  type MessageSearchIpcMain,
  type MessageSearchIpcReply,
  type MessageSearchReadingView,
  type MessageSearchScopePort,
} from "../message-search-ipc.js";

/** The pair every claim in this file was verified for. */
const PANE = { agentId: "agent-a", conversationId: "conv-1" } as const;

/** One claim a pane presents. */
const CLAIM = {
  token: "claim-1",
  agentId: PANE.agentId,
  conversationId: PANE.conversationId,
} as const;

/** One whole-message hit, in the shape the shared action decodes it to. */
const HIT = {
  triple: { agentId: "agent-a", conversationId: "conv-1", messageId: "message-1" },
  createdAt: "2026-11-24T10:00:00.000Z",
  messageType: "user",
  raw: { message_id: "message-1" },
} as const;

/**
 * The hit as the route sends it: the action's reading projected into the visible
 * text a result row draws. `HIT` is the whole message the action decoded; a raw
 * record with no readable message type becomes a withheld snippet.
 */
const PROJECTED_HIT = {
  ...HIT,
  raw: { text: "", truncated: false, reason: "unknown-message" },
};

/** One successful reading with a hit in it. */
const READING: MessageSearchReadingView = {
  hits: [HIT],
  empty: false,
  hidden: 0,
  unattributed: 0,
};

/** The reading the route answers with: the same hits, each one projected. */
const PROJECTED_READING: MessageSearchReadingView = { ...READING, hits: [PROJECTED_HIT] };

/** One successful reading with nothing in it; not a failure. */
const EMPTY_READING: MessageSearchReadingView = {
  hits: [],
  empty: true,
  hidden: 0,
  unattributed: 0,
};

/** @param reading the reading @returns one successful outcome */
function answered(reading: MessageSearchReadingView): MessageSearchActionOutcome {
  return { ok: true, reading };
}

/** @param code the failure code @param message its sentence @returns one failed outcome */
function failed(code: string, message: string): MessageSearchActionOutcome {
  return { ok: false, failure: { code, message } };
}

/** One page payload, with the fields a test wants changed. */
function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { query: "needle", claim: { ...CLAIM }, ...overrides };
}

/** What one harness holds. */
interface Harness {
  readonly calls: readonly MessageSearchActionRequest[];
  readonly search: ReturnType<typeof vi.fn>;
  send(body: unknown, event?: unknown): Promise<MessageSearchIpcReply>;
  sendRaw(body: unknown, event?: unknown): Promise<unknown>;
}

/**
 * Build the route over fakes.
 *
 * `binding` is the pair the claim registry answers with; `duringSearch` replaces
 * it while the fake action is running, which is how a pane move is staged without
 * a timer.
 */
function harnessOf(
  options: {
    readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly outcome?: MessageSearchActionOutcome;
    readonly duringSearch?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly senderKey?: string | null;
    readonly allAgentsAllowed?: () => boolean;
    readonly throwOnSearch?: boolean;
    readonly scope?: MessageSearchScopePort;
  } = {},
): Harness {
  const calls: MessageSearchActionRequest[] = [];
  let binding: { readonly agentId: string; readonly conversationId: string } | null =
    options.binding === undefined ? PANE : options.binding;

  const search = vi.fn(async (request: MessageSearchActionRequest) => {
    calls.push(request);

    if (options.duringSearch !== undefined) binding = options.duringSearch;

    if (options.throwOnSearch === true) throw new Error("the action is broken");

    return options.outcome ?? answered(READING);
  });

  const deps: MessageSearchIpcDeps = {
    ipc: { handle: () => undefined, removeHandler: () => undefined },
    bindings: { resolve: () => binding },
    ledger: {
      keyOf: () => (options.senderKey === undefined ? "win-1" : options.senderKey),
      generationOf: () => 1,
    },
    search,
    ...(options.allAgentsAllowed === undefined
      ? {}
      : { allAgentsAllowed: options.allAgentsAllowed }),
    ...(options.scope === undefined ? {} : { scope: options.scope }),
  };

  const route = createMessageSearchRoute(deps);

  return {
    calls,
    search,
    send: async (body, event = { sender: {} }) =>
      (await route(event, body)) as MessageSearchIpcReply,
    sendRaw: (body, event = { sender: {} }) => route(event, body),
  };
}

describe("readMessageSearchIpcRequest", () => {
  it("accepts a full request and keeps every field the capability documents", () => {
    const request = readMessageSearchIpcRequest(
      payload({
        search_mode: "fts",
        limit: 25,
        start_date: "2026-01-01T00:00:00.000Z",
        end_date: "2026-02-01T00:00:00.000Z",
        all_agents: false,
      }),
    );

    expect(request).toEqual({
      query: "needle",
      searchMode: "fts",
      limit: 25,
      startDate: "2026-01-01T00:00:00.000Z",
      endDate: "2026-02-01T00:00:00.000Z",
      allAgents: false,
      claim: CLAIM,
    });
  });

  it("accepts the minimal request and leaves the omitted fields to the action", () => {
    expect(readMessageSearchIpcRequest(payload())).toEqual({
      query: "needle",
      allAgents: false,
      claim: CLAIM,
    });
  });

  it("ignores a member it does not read, so a page can grow one", () => {
    const request = readMessageSearchIpcRequest(payload({ conversation_id: "conv-9" }));

    expect(request).not.toBeNull();
    expect(request).not.toHaveProperty("conversationId");
  });

  it("refuses a query that is not usable free text", () => {
    expect(readMessageSearchIpcRequest(payload({ query: "" }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ query: "   " }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ query: 7 }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ query: "x".repeat(4097) }))).toBeNull();
  });

  it("refuses a mode outside the capability's vocabulary", () => {
    expect(readMessageSearchIpcRequest(payload({ search_mode: "fuzzy" }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ search_mode: 1 }))).toBeNull();
  });

  it("refuses a limit that is not a finite number", () => {
    expect(readMessageSearchIpcRequest(payload({ limit: "10" }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ limit: Number.NaN }))).toBeNull();
  });

  it("refuses a date that is not a bounded string", () => {
    expect(readMessageSearchIpcRequest(payload({ start_date: 2026 }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ end_date: "x".repeat(65) }))).toBeNull();
  });

  it("refuses an all-agents value that is not a literal boolean", () => {
    // Coercing "yes" would widen a search on a typo; the flag is read strictly.
    expect(readMessageSearchIpcRequest(payload({ all_agents: "yes" }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ all_agents: 1 }))).toBeNull();
  });

  it("refuses a payload with no readable claim", () => {
    expect(readMessageSearchIpcRequest(payload({ claim: undefined }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ claim: { ...CLAIM, token: "" } }))).toBeNull();
    expect(readMessageSearchIpcRequest(payload({ claim: { token: "claim-1" } }))).toBeNull();
    expect(readMessageSearchIpcRequest(null)).toBeNull();
    expect(readMessageSearchIpcRequest([])).toBeNull();
  });
});

describe("the search route", () => {
  it("answers a normal search with the reading and the claim's runtime", async () => {
    const harness = harnessOf();

    const reply = await harness.send(
      payload({
        search_mode: "fts",
        limit: 25,
        start_date: "2026-01-01T00:00:00.000Z",
        end_date: "2026-02-01T00:00:00.000Z",
      }),
    );

    expect(reply).toEqual({ ok: true, reading: PROJECTED_READING });
    expect(harness.search).toHaveBeenCalledTimes(1);

    // The scope is the verified claim, not a field the page stated.
    expect(harness.calls[0]).toEqual({
      query: "needle",
      searchMode: "fts",
      limit: 25,
      startDate: "2026-01-01T00:00:00.000Z",
      endDate: "2026-02-01T00:00:00.000Z",
      runtime: { agentId: PANE.agentId, conversationId: PANE.conversationId },
    });
  });

  it("reports an empty answer as a reading, not as a refusal", async () => {
    const harness = harnessOf({ outcome: answered(EMPTY_READING) });

    const reply = await harness.send(payload());

    expect(reply).toEqual({ ok: true, reading: EMPTY_READING });
  });

  it("keeps the engine's own sentence when it refused the request's scope", async () => {
    const sentence = "invalid_scope: message.search requires runtime.agent_id or all_agents";
    const harness = harnessOf({ outcome: failed("invalid-scope", sentence) });

    const reply = await harness.send(payload());

    expect(reply).toEqual({
      ok: false,
      code: "invalid-scope",
      detail: "the engine refused the search scope",
      engineText: sentence,
    });
  });

  it("keeps the engine's sentence for another refusal", async () => {
    const harness = harnessOf({ outcome: failed("refused", "the backend refuses vector mode") });

    const reply = await harness.send(payload());

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the search",
      engineText: "the backend refuses vector mode",
    });

    // The command layer's own refusal code reaches the same branch.
    const rejected = harnessOf({ outcome: failed("REJECTED", "the engine said no") });

    await expect(rejected.send(payload())).resolves.toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the command",
      engineText: "the engine said no",
    });
  });

  it("classifies a timeout as its own outcome", async () => {
    const harness = harnessOf({
      outcome: failed("TIMEOUT", "timeout after 10000 ms waiting for message.search"),
    });

    const reply = await harness.send(payload());

    expect(reply).toEqual({
      ok: false,
      code: "timeout",
      detail: "timeout after 10000 ms waiting for message.search",
      engineText: null,
    });
  });

  it("classifies a closed link as disconnected", async () => {
    for (const code of ["NOT_CONNECTED", "SEND_FAILED"]) {
      const harness = harnessOf({ outcome: failed(code, "the link is closed") });

      await expect(harness.send(payload())).resolves.toEqual({
        ok: false,
        code: "disconnected",
        detail: "the link is closed",
        engineText: null,
      });
    }
  });

  it("classifies an answer it cannot read as unreadable", async () => {
    const harness = harnessOf({
      outcome: failed("unreadable-answer", "the answer was not a payload"),
    });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "unreadable-answer",
      detail: "the answer was not a payload",
      engineText: null,
    });
  });

  it("is a transport failure, never a throw, when the action throws", async () => {
    const harness = harnessOf({ throwOnSearch: true });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "transport-failed",
      detail: "the search action failed before it could answer",
      engineText: null,
    });
  });

  it("refuses a payload that is not a search before the action is touched", async () => {
    const harness = harnessOf();

    await expect(harness.send({ query: "needle" })).resolves.toEqual({
      ok: false,
      code: "invalid-request",
      detail: "the request is not a search with a readable claim",
      engineText: null,
    });
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("refuses a claim the ledger does not know", async () => {
    const harness = harnessOf({ binding: null });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: "the search presents no current pane claim",
      engineText: null,
    });
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("refuses a request from a sender this process does not track", async () => {
    const harness = harnessOf({ senderKey: null });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "not-claimed",
      detail: "the search presents no current pane claim",
      engineText: null,
    });
  });

  it("refuses a claim that resolves to another pair", async () => {
    const harness = harnessOf({ binding: { agentId: "agent-b", conversationId: "conv-1" } });

    await expect(harness.send(payload())).resolves.toEqual({
      ok: false,
      code: "claim-mismatch",
      detail: "the claim does not name the conversation it was issued for",
      engineText: null,
    });

    // Another conversation of the same agent is the same refusal.
    const moved = harnessOf({ binding: { agentId: "agent-a", conversationId: "conv-2" } });

    await expect(moved.send(payload())).resolves.toMatchObject({ code: "claim-mismatch" });
    expect(moved.search).not.toHaveBeenCalled();
  });

  it("does not deliver an answer that arrived after the pane moved", async () => {
    // The action answers, but the claim now names another conversation: the
    // reading belongs to the pane that asked and must not reach the new one.
    const harness = harnessOf({
      duringSearch: { agentId: "agent-a", conversationId: "conv-2" },
    });

    const reply = await harness.send(payload());

    expect(reply).toEqual({
      ok: false,
      code: "stale",
      detail: "the conversation changed while the search was running",
      engineText: null,
    });
    expect(harness.search).toHaveBeenCalledTimes(1);
  });

  it("is stale when the claim disappeared while the search was out", async () => {
    const harness = harnessOf({ duringSearch: null });

    await expect(harness.send(payload())).resolves.toMatchObject({ code: "stale" });
  });

  it("refuses a widening the host policy did not grant", async () => {
    const harness = harnessOf();

    await expect(harness.send(payload({ all_agents: true }))).resolves.toEqual({
      ok: false,
      code: "all-agents-not-authorized",
      detail: "searching every agent is not authorized on this surface",
      engineText: null,
    });
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("treats a throwing policy as no grant", async () => {
    const harness = harnessOf({
      allAgentsAllowed: () => {
        throw new Error("the policy is broken");
      },
    });

    await expect(harness.send(payload({ all_agents: true }))).resolves.toMatchObject({
      code: "all-agents-not-authorized",
    });
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("passes a granted widening without an agent scope", async () => {
    const harness = harnessOf({ allAgentsAllowed: () => true });

    await harness.send(payload({ all_agents: true }));

    // The agent is left out: a scope beside the widening would contradict it.
    expect(harness.calls[0]).toEqual({
      query: "needle",
      allAgents: true,
      runtime: { conversationId: PANE.conversationId },
    });
    expect(harness.calls[0]?.runtime).not.toHaveProperty("agentId");
  });

  it("does not treat an omitted flag as a widening", async () => {
    const harness = harnessOf();

    await harness.send(payload({ all_agents: false }));

    expect(harness.calls[0]).toEqual({
      query: "needle",
      runtime: { agentId: PANE.agentId, conversationId: PANE.conversationId },
    });
    expect(harness.calls[0]).not.toHaveProperty("allAgents");
  });

  it("logs a refusal code and never the request body", async () => {
    const logged: (readonly [string, Record<string, unknown> | undefined])[] = [];
    const search = vi.fn(async () => answered(READING));
    const route = createMessageSearchRoute({
      ipc: { handle: () => undefined, removeHandler: () => undefined },
      bindings: { resolve: () => null },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
      search,
      log: (code, detail) => logged.push([code, detail]),
    });

    await route({ sender: {} }, payload());

    expect(logged).toEqual([["message.search.claim-refused", undefined]]);
    expect(search).not.toHaveBeenCalled();
  });
});

describe("the applied scope of one search", () => {
  /** The ports the scope decision reads, with no search ever run. */
  function depsOf(scope?: MessageSearchScopePort): MessageSearchIpcDeps {
    return {
      ipc: { handle: () => undefined, removeHandler: () => undefined },
      bindings: { resolve: () => null },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
      search: async () => answered(READING),
      ...(scope === undefined ? {} : { scope }),
    };
  }

  it("names a granted widening as covering every agent, not this pane's", () => {
    const scope: MessageSearchScopePort = {
      applied: () => ({ kind: "single", agentId: PANE.agentId }),
      runRestricted: vi.fn(),
      noteSettled: vi.fn(),
      handle: vi.fn(),
    };

    // The scope control is not consulted: a widened answer covers every agent,
    // and the pane's own agent would be a narrower answer than was asked for.
    expect(resolveAppliedScope({ allAgents: true }, PANE, depsOf(scope))).toEqual({ kind: "all" });
  });

  it("asks the scope control only when the request did not widen", () => {
    const restricted = {
      kind: "restricted" as const,
      agentIds: ["agent-a", "agent-b"],
      home: "home-a",
      generation: 1,
    };

    expect(
      resolveAppliedScope(
        { allAgents: false },
        PANE,
        depsOf({
          applied: () => restricted,
          runRestricted: vi.fn(),
          noteSettled: vi.fn(),
          handle: vi.fn(),
        }),
      ),
    ).toEqual(restricted);
  });

  it("falls back to the one verified agent when the build has no scope control", () => {
    expect(resolveAppliedScope({ allAgents: false }, PANE, depsOf())).toEqual({
      kind: "single",
      agentId: PANE.agentId,
    });
  });
});

describe("what a settled answer records", () => {
  it("records a single-agent answer for the open re-check", async () => {
    const noteSettled = vi.fn();
    const harness = harnessOf({
      scope: {
        applied: () => ({ kind: "single", agentId: PANE.agentId }),
        runRestricted: vi.fn(),
        noteSettled,
        handle: vi.fn(),
      },
    });

    await expect(harness.send(payload())).resolves.toMatchObject({ ok: true });
    expect(noteSettled).toHaveBeenCalledTimes(1);
  });

  it("never records a widened answer as the pane's own scope", async () => {
    const noteSettled = vi.fn();
    const harness = harnessOf({
      allAgentsAllowed: () => true,
      scope: {
        applied: () => ({ kind: "single", agentId: PANE.agentId }),
        runRestricted: vi.fn(),
        noteSettled,
        handle: vi.fn(),
      },
    });

    await expect(harness.send(payload({ all_agents: true }))).resolves.toMatchObject({ ok: true });

    // The scope control cannot name "every agent", so nothing is recorded rather
    // than this pane's agent: a later open then says the row is not settled
    // instead of claiming the search covered less than it did.
    expect(noteSettled).not.toHaveBeenCalled();
  });
});

describe("registerMessageSearchIpc", () => {
  it("registers the one channel and removes exactly that handler", async () => {
    const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
    const ipc: MessageSearchIpcMain = {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    };
    const search = vi.fn(async () => answered(READING));

    const dispose = registerMessageSearchIpc({
      ipc,
      bindings: { resolve: () => PANE },
      ledger: { keyOf: () => "win-1", generationOf: () => 1 },
      search,
    });

    // The name is the one the preload allowlist and the renderer must also use;
    // pinning it here is what keeps those three from drifting silently.
    expect(MESSAGE_SEARCH_IPC_CHANNEL).toBe("bridge:control.message-search.run");

    const listener = handlers.get(MESSAGE_SEARCH_IPC_CHANNEL);

    expect(listener).toBeDefined();
    await expect(listener?.({ sender: {} }, payload())).resolves.toEqual({
      ok: true,
      reading: PROJECTED_READING,
    });

    dispose();
    dispose();

    expect(handlers.has(MESSAGE_SEARCH_IPC_CHANNEL)).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* The restricted-scope family                                               */
/* ------------------------------------------------------------------------- */

/** A scope port whose every method is a spy; a case overrides what it needs. */
function scopePort(overrides: Partial<MessageSearchScopePort> = {}): MessageSearchScopePort {
  return {
    applied: () => ({ kind: "single", agentId: PANE.agentId }),
    runRestricted: vi.fn(async () => answered(READING)),
    noteSettled: vi.fn(),
    handle: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
}

describe("the restricted-scope frames", () => {
  it("ignores a page-supplied agent list: the applied scope is the host's", async () => {
    const harness = harnessOf();

    const reply = await harness.send({
      query: "needle",
      claim: { ...CLAIM },
      agent_ids: ["agent-b"],
      agents: ["agent-b"],
      scope: "restricted",
    });

    expect(reply.ok).toBe(true);
    // The action request names only the verified pane agent: a payload cannot
    // smuggle a scope the host never applied.
    expect(harness.calls[0]).toEqual({
      query: "needle",
      runtime: { agentId: PANE.agentId, conversationId: PANE.conversationId },
    });
  });

  it("answers scope-unavailable when this build wired no scope", async () => {
    const harness = harnessOf();

    expect(await harness.sendRaw({ kind: "scope.list", claim: { ...CLAIM } })).toEqual({
      ok: false,
      code: "scope-unavailable",
      message: "This window cannot widen the search scope.",
    });
  });

  it("refuses a scope frame whose claim did not resolve", async () => {
    const harness = harnessOf({ binding: null, scope: scopePort() });

    expect(await harness.sendRaw({ kind: "scope.list", claim: { ...CLAIM } })).toEqual({
      ok: false,
      code: "not-claimed",
      message: "the search presents no current pane claim",
    });
  });

  it("refuses a scope frame that carries no readable claim", async () => {
    const harness = harnessOf({ scope: scopePort() });

    expect(await harness.sendRaw({ kind: "scope.choose", agentIds: ["agent-b"] })).toEqual({
      ok: false,
      code: "invalid-request",
      message: "The scope request could not be read.",
    });
  });

  it("hands the verified pair to the scope port", async () => {
    const handle = vi.fn(async () => ({ ok: true, agents: [], selected: [] }));
    const harness = harnessOf({ scope: scopePort({ handle }) });

    const frame = { kind: "scope.list", claim: { ...CLAIM } };

    await harness.sendRaw(frame);

    expect(handle).toHaveBeenCalledWith("scope.list", frame, PANE);
  });

  it("answers a scope frame whose handler broke with its own refusal", async () => {
    const harness = harnessOf({
      scope: scopePort({
        handle: vi.fn(async () => {
          throw new Error("the port broke");
        }),
      }),
    });

    expect(await harness.sendRaw({ kind: "scope.list", claim: { ...CLAIM } })).toEqual({
      ok: false,
      code: "transport-failed",
      message: "The scope request could not be completed.",
    });
  });

  it("runs a confirmed set through the restricted port instead of one action", async () => {
    const restricted = {
      ok: true as const,
      reading: {
        hits: [HIT],
        empty: false,
        hidden: 0,
        unattributed: 0,
        coverage: {
          requested: ["agent-a", "agent-b"],
          answered: ["agent-a"],
          failed: [{ agentId: "agent-b", message: "the engine refused the search" }],
        },
      },
    };
    const runRestricted = vi.fn(async () => restricted);
    const harness = harnessOf({
      scope: scopePort({
        applied: () => ({
          kind: "restricted",
          agentIds: ["agent-a", "agent-b"],
          home: "home-a",
          generation: 7,
        }),
        runRestricted,
      }),
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(harness.search).not.toHaveBeenCalled();
    expect(runRestricted).toHaveBeenCalledWith(
      PANE,
      { agentIds: ["agent-a", "agent-b"], home: "home-a", generation: 7 },
      { query: "needle" },
    );
    expect(reply.ok).toBe(true);
    expect(reply.ok ? reply.reading.coverage : null).toEqual(restricted.reading.coverage);
  });

  it("refuses the search when the applied scope cannot be verified", async () => {
    const harness = harnessOf({
      scope: scopePort({ applied: () => ({ kind: "unstable" }) }),
    });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(false);
    expect(reply.ok ? null : reply.code).toBe("stale");
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("records a settled answer only after the pane is still the one in force", async () => {
    const noteSettled = vi.fn();
    const harness = harnessOf({ scope: scopePort({ noteSettled }) });

    const reply = await harness.send({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(true);
    expect(noteSettled).toHaveBeenCalledWith(PANE);
  });
});
