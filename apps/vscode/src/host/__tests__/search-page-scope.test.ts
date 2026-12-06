/**
 * The search page's restricted-set control and the search it widens.
 *
 * The page asks two things here and nothing else: which agents may be covered,
 * and whether a chosen set applies. The cases pin the host's half of both --
 * only a host-verified listing reaches the page, the committed policy names every
 * selected agent in its confirmation and changes nothing when the reader declines
 * -- and then the run itself: one engine call per chosen agent, merged with a
 * stated coverage, refused whole when the engine or the applied scope moves.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { SearchHitOpenOutcome } from "../search-hit-open.js";
import type { SearchScopeHitTarget } from "../search-scope-hits.js";
import type { SearchScopeAgentSource } from "../search-scope-agents.js";
import { createSearchScopeWiring, type SearchScopeWiring } from "../search-scope-wiring.js";
import { createSearchPageLink, type SearchPageLink } from "../search-page-link.js";

/** The panel's trusted pair. */
const PAIR = { agentId: "agent-a", conversationId: "default" };

/** The home every read is made in. */
const HOME = "J:/engine-home";

/** One answered reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The agent listing the fake engine answers. */
function agentListing(): unknown {
  return {
    success: true,
    agents: [
      { id: "agent-a", name: "Alpha" },
      { id: "agent-b", name: "Beta" },
    ],
  };
}

/** One engine answer with the rows a case supplies. */
function engineRows(
  rows: ReadonlyArray<{
    readonly agentId: string;
    readonly conversationId: string;
    readonly messageId: string;
  }>,
): unknown {
  return {
    success: true,
    results: rows.map((row) => ({
      message_id: row.messageId,
      created_at: "2026-01-01T00:00:00.000Z",
      agent_id: row.agentId,
      conversation_id: row.conversationId,
      message_type: "user_message",
      content: "the needle",
    })),
  };
}

/** The harness one case drives. */
interface Harness {
  readonly link: SearchPageLink;
  readonly scope: SearchScopeWiring;
  readonly posted: Record<string, unknown>[];
  readonly calls: CommandCall[];
  readonly questions: string[];
  readonly opened: ReturnType<typeof vi.fn>;
  readonly connection: { home: string; generation: number };
  /** Replace the trusted pair the link and the policy read on the next call. */
  bind(pair: typeof PAIR | null): void;
}

/**
 * Build one link over a recording panel, a movable engine and a movable pair.
 *
 * @param options the confirmation answer and the message.search reply a case sets
 * @returns the link and everything it is handed
 */
function harness(
  options: {
    readonly confirm?: boolean;
    readonly reply?: (call: CommandCall) => CommandReply;
  } = {},
): Harness {
  const posted: Record<string, unknown>[] = [];
  const calls: CommandCall[] = [];
  const questions: string[] = [];
  const connection = { home: HOME, generation: 1 };
  let pair: typeof PAIR | null = PAIR;
  const opened = vi.fn(async (_target: SearchScopeHitTarget): Promise<SearchHitOpenOutcome> => ({
    status: "opened",
  }));

  const source: SearchScopeAgentSource = {
    connection: () => ({ ...connection, phase: "connected" }),
    invoke: async () => answered(agentListing()),
  };

  const scope = createSearchScopeWiring({
    source,
    binding: () => pair,
    permissions: null,
    confirm: async (text) => {
      questions.push(text);

      return options.confirm ?? true;
    },
    open: opened,
    log: () => undefined,
  });

  const link = createSearchPageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke: async (call) => {
      calls.push(call);

      return options.reply?.(call) ?? answered(engineRows([]));
    },
    binding: () => pair,
    scope,
    log: () => undefined,
  });

  return {
    link,
    scope,
    posted,
    calls,
    questions,
    opened,
    connection,
    bind(next): void {
      pair = next;
    },
  };
}

/** One search request as the panel posts it. */
function searchRequest(): Record<string, unknown> {
  return { kind: "search.page.request", requestId: "search-1", query: "needle", allAgents: false };
}

/** One result open as the panel posts it. */
function openRequest(agentId: string): Record<string, unknown> {
  return {
    kind: "search.page.open",
    requestId: "open-1",
    agentId,
    conversationId: "conversation-1",
    messageId: "message-1",
  };
}

/** Widen the harness's window to the two listed agents. */
async function widen(test: Harness): Promise<void> {
  const outcome = await test.scope.policy.widen({
    kind: "choose",
    agentIds: ["agent-a", "agent-b"],
  });

  if (outcome.status !== "widened") throw new Error("the test failed to widen the scope");
}

describe("the restricted-set control", () => {
  it("answers a listing request with exactly the agents the home verified", async () => {
    const test = harness();

    test.link.receive({ kind: "search.page.scope.list", requestId: "scope-1" });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "search.page.scope.listed",
      requestId: "scope-1",
      agents: [
        { id: "agent-a", name: "Alpha" },
        { id: "agent-b", name: "Beta" },
      ],
      selected: [],
    });
  });

  it("refuses a listing read across a connection move, naming the reason", async () => {
    const { posted, connection } = harness();
    const source: SearchScopeAgentSource = {
      connection: () => ({ ...connection, phase: "connected" }),
      invoke: async () => {
        connection.generation += 1;

        return answered(agentListing());
      },
    };
    const scope = createSearchScopeWiring({
      source,
      binding: () => PAIR,
      permissions: null,
      confirm: async () => true,
      open: async () => ({ status: "opened" }),
      log: () => undefined,
    });
    const moved = createSearchPageLink({
      post: (message) => {
        posted.push(message as Record<string, unknown>);
      },
      invoke: async () => answered(engineRows([])),
      binding: () => PAIR,
      scope,
      log: () => undefined,
    });

    moved.receive({ kind: "search.page.scope.list", requestId: "scope-1" });

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });

    expect(posted[0]).toMatchObject({ kind: "search.page.scope.failed", requestId: "scope-1" });
    expect(String(posted[0]?.["message"])).toContain("stale");
  });

  it("names every selected agent in its confirmation and applies the set", async () => {
    const test = harness();

    test.link.receive({
      kind: "search.page.scope.choose",
      requestId: "scope-2",
      agentIds: ["agent-a", "agent-b"],
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The confirmation sentence is the host's, and it names every agent the
    // applied scope would cover.
    expect(test.questions).toHaveLength(1);
    expect(test.questions[0]).toContain("agent agent-a");
    expect(test.questions[0]).toContain("agent agent-b");

    expect(test.posted[0]).toEqual({
      kind: "search.page.scope.chosen",
      requestId: "scope-2",
      status: "widened",
      selected: ["agent-a", "agent-b"],
      message: null,
    });
    expect(test.scope.policy.current()).toEqual({
      kind: "restricted",
      agentIds: ["agent-a", "agent-b"],
    });
  });

  it("changes nothing when the reader declines the confirmation", async () => {
    const test = harness({ confirm: false });

    test.link.receive({
      kind: "search.page.scope.choose",
      requestId: "scope-2",
      agentIds: ["agent-a", "agent-b"],
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "search.page.scope.chosen",
      requestId: "scope-2",
      status: "unchanged",
      selected: [],
      message: null,
    });
    expect(test.scope.policy.current()).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("refuses a selection this host cannot read without reading any agent", async () => {
    const test = harness();

    test.link.receive({
      kind: "search.page.scope.choose",
      requestId: "scope-2",
      agentIds: ["agent-a", ""],
    });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toEqual({
      kind: "search.page.scope.failed",
      requestId: "scope-2",
      message: "The scope request could not be read.",
    });
    expect(test.scope.policy.current()).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("accepts a whole listing longer than sixty-four agents in one frame", async () => {
    const test = harness();
    const agentIds = [
      "agent-a",
      "agent-b",
      ...Array.from({ length: 68 }, (_unused, index) => `agent-${String(index)}`),
    ];

    test.link.receive({ kind: "search.page.scope.choose", requestId: "scope-2", agentIds });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The frame was read, confirmed and applied; only the agents this home lists
    // survive the intersection. A length ceiling would have refused the whole
    // list as unreadable.
    expect(test.posted[0]).toMatchObject({
      kind: "search.page.scope.chosen",
      requestId: "scope-2",
      status: "widened",
    });
    expect(test.questions).toHaveLength(1);
    expect(test.scope.policy.current()).toEqual({
      kind: "restricted",
      agentIds: ["agent-a", "agent-b"],
    });
  });

  it("refuses an empty selection instead of searching everything", async () => {
    const test = harness();

    test.link.receive({ kind: "search.page.scope.choose", requestId: "scope-2", agentIds: [] });

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    const answer = test.posted[0] as { readonly status: string; readonly message: string };

    expect(answer.status).toBe("refused");
    expect(answer.message).toContain("No agent was named");
    expect(test.scope.policy.current()).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("leaves another family's frame to the forwarder", async () => {
    const test = harness();

    test.link.receive({ kind: "topic.read.request", requestId: "topic-1" });

    await Promise.resolve();

    expect(test.posted).toHaveLength(0);
  });
});

describe("a search over a restricted set", () => {
  it("queries message.search once per agent, each under that agent's runtime scope", async () => {
    const test = harness({
      reply: (call) =>
        answered(
          engineRows([
            {
              agentId: call.runtime?.agent_id ?? "",
              conversationId: `conversation-${call.runtime?.agent_id ?? ""}`,
              messageId: "message-1",
            },
          ]),
        ),
    });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.calls).toEqual([
      {
        capability: "message.search",
        body: { query: "needle", search_mode: "fts", limit: 10 },
        runtime: { agent_id: "agent-a", conversation_id: PAIR.conversationId },
      },
      {
        capability: "message.search",
        body: { query: "needle", search_mode: "fts", limit: 10 },
        runtime: { agent_id: "agent-b", conversation_id: PAIR.conversationId },
      },
    ]);

    expect(test.posted[0]).toMatchObject({
      kind: "search.page.result",
      reading: {
        hits: [
          { agentId: "agent-a", conversationId: "conversation-agent-a", messageId: "message-1" },
          { agentId: "agent-b", conversationId: "conversation-agent-b", messageId: "message-1" },
        ],
        coverage: {
          requested: ["agent-a", "agent-b"],
          answered: ["agent-a", "agent-b"],
          failed: [],
        },
      },
    });
  });

  it("keeps both agents' rows when they share a conversation and message name", async () => {
    // The engine calls its built-in conversation `default` for every agent, so a
    // conversation and message pair is not unique across agents. Both agents
    // answered with a real match and both must survive the merge.
    const test = harness({
      reply: (call) =>
        answered(
          engineRows([
            {
              agentId: call.runtime?.agent_id ?? "",
              conversationId: "default",
              messageId: "message-1",
            },
          ]),
        ),
    });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    const reading = test.posted[0]?.["reading"] as { hits: { agentId: string }[] };

    expect(reading.hits).toHaveLength(2);
    expect(reading.hits.map((entry) => entry.agentId)).toEqual(["agent-a", "agent-b"]);
  });

  it("keeps one row when the same agent reports the same conversation and message", async () => {
    const row = { agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" };
    const test = harness({ reply: () => answered(engineRows([row])) });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    const reading = test.posted[0]?.["reading"] as { hits: unknown[]; coverage: unknown };

    expect(reading.hits).toHaveLength(1);
    expect(reading.coverage).toMatchObject({ answered: ["agent-a", "agent-b"] });
  });

  it("shows the rows that answered and states the agent that did not", async () => {
    const test = harness({
      reply: (call) =>
        call.runtime?.agent_id === "agent-b"
          ? answered({ success: false, error: "the engine refused the search for this agent" })
          : answered(
              engineRows([
                { agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" },
              ]),
            ),
    });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // A refusal for one agent does not abort the others, and it is not hidden:
    // the reading says which agents answered and which did not.
    expect(test.posted[0]).toMatchObject({
      kind: "search.page.result",
      reading: {
        hits: [{ agentId: "agent-a", messageId: "message-1" }],
        coverage: {
          requested: ["agent-a", "agent-b"],
          answered: ["agent-a"],
          failed: [{ agentId: "agent-b", message: "the engine refused the search for this agent" }],
        },
      },
    });
  });

  it("answers a run no agent answered as a failure naming each of them", async () => {
    const test = harness({
      reply: () => answered({ success: false, error: "the engine refused the search" }),
    });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.posted[0]).toMatchObject({ kind: "search.page.failed", reason: "refused" });
    expect(String(test.posted[0]?.["message"])).toContain("agent agent-a");
    expect(String(test.posted[0]?.["message"])).toContain("agent agent-b");
    expect(test.posted[0]?.["reading"]).toBeUndefined();
  });

  it("refuses the whole answer when the activation moves during the run", async () => {
    const test = harness({
      reply: (call) => {
        if (call.runtime?.agent_id === "agent-a") {
          // The child restarts after the first agent answered.
          test.connection.generation += 1;

          return answered(
            engineRows([
              { agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" },
            ]),
          );
        }

        return answered(engineRows([]));
      },
    });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    // The second query never runs, and no part of the answer is drawn: a reading
    // from two activations describes neither of them.
    expect(test.calls).toHaveLength(1);
    expect(test.posted[0]).toMatchObject({ kind: "search.page.failed", reason: "refused" });
    expect(String(test.posted[0]?.["message"])).toContain("changed while the search ran");
  });

  it("refuses the whole answer when the applied scope moves during the run", async () => {
    let halted = false;
    const test = harness({
      reply: (call) => {
        if (call.runtime?.agent_id === "agent-a") {
          // The panel's pair moves after the first agent answered, which drops the
          // confirmed widening and leaves the default single-agent scope in force.
          test.bind({ agentId: "agent-b", conversationId: "another" });
          halted = true;

          return answered(
            engineRows([
              { agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" },
            ]),
          );
        }

        return answered(engineRows([]));
      },
    });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(halted).toBe(true);
    // The second query never runs, and the partial rows are not drawn as a result.
    expect(test.calls).toHaveLength(1);
    expect(test.posted[0]).toMatchObject({ kind: "search.page.failed", reason: "refused" });
    expect(String(test.posted[0]?.["message"])).toContain("changed while the search ran");
  });

  it("refuses a row outside the applied set before calling the opener", async () => {
    const test = harness({ reply: () => answered(engineRows([])) });

    await widen(test);
    test.link.receive(searchRequest());

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    test.posted.length = 0;
    test.link.receive(openRequest("agent-c"));

    await vi.waitFor(() => {
      expect(test.posted).toHaveLength(1);
    });

    expect(test.opened).not.toHaveBeenCalled();
    expect(test.posted[0]).toMatchObject({ kind: "search.page.failed", requestId: "open-1" });
  });
});
