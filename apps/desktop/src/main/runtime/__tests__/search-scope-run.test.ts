/**
 * The restricted search: one engine call per chosen agent, merged and stated.
 *
 * The action is a fake, so the loop's own rules are the only thing under test:
 * how many calls one run makes, how duplicate rows are kept once, what a single
 * agent's refusal does to the others, and what a moved scope or connection does
 * to the whole answer. No engine, no command layer and no renderer is involved.
 */

import type { MessageSearchHit, MessageSearchSettled, MessageSearchRequest } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import type { EngineFacts, SearchScope } from "../search-scope.js";
import { runRestrictedSearch, type RestrictedSearchPorts } from "../search-scope-run.js";

/** The connection the run is captured under. */
const FACTS: EngineFacts = { home: "/home/a", generation: 3 };

/** The scope a run is started with, unless a case says otherwise. */
const SCOPE: SearchScope = { kind: "restricted", agentIds: ["agent-a", "agent-b"] };

/** One decoded hit, as the shared action produces it. */
function hit(agentId: string, messageId: string, conversationId = "conv-1"): MessageSearchHit {
  return {
    triple: { agentId, conversationId, messageId },
    createdAt: "2026-12-01T10:00:00.000Z",
    messageType: "user_message",
    raw: { message_id: messageId },
  };
}

/** One successful answer with the given rows and loss counters. */
function reading(
  hits: readonly MessageSearchHit[],
  counters: { readonly hidden?: number; readonly unattributed?: number } = {},
): MessageSearchSettled {
  return {
    ok: true,
    reading: {
      hits,
      empty: hits.length === 0,
      hidden: counters.hidden ?? 0,
      unattributed: counters.unattributed ?? 0,
    },
  };
}

/** One failure with the code and sentence the engine client uses. */
function refused(message = "the engine refused the search"): MessageSearchSettled {
  return { ok: false, failure: { code: "refused", message } };
}

/** What one run is built from, with the defaults a case does not vary. */
function portsOf(overrides: Partial<RestrictedSearchPorts> = {}): RestrictedSearchPorts {
  return {
    search: async () => reading([]),
    requestOf: (agentId: string, conversationId: string): MessageSearchRequest => ({
      query: "needle",
      runtime: { agentId, conversationId },
    }),
    conversationId: "conv-1",
    scope: SCOPE.kind === "restricted" ? SCOPE : { kind: "restricted", agentIds: [] },
    home: FACTS.home,
    generation: FACTS.generation,
    facts: () => FACTS,
    current: () => SCOPE,
    ...overrides,
  };
}

describe("runRestrictedSearch", () => {
  it("asks once per chosen agent, in the scope's order, with the pane's conversation", async () => {
    const requests: MessageSearchRequest[] = [];
    const ports = portsOf({
      search: async (request) => {
        requests.push(request);

        return reading([]);
      },
    });

    await runRestrictedSearch(ports);

    expect(requests.map((request) => request.runtime).map((runtime) => runtime?.agentId)).toEqual([
      "agent-a",
      "agent-b",
    ]);
    expect(requests.every((request) => request.runtime?.conversationId === "conv-1")).toBe(true);
  });

  it("keeps both agents' rows when they share a conversation and message name", async () => {
    // The engine calls its built-in conversation `default` for every agent, so a
    // conversation and message pair is not unique across agents: both of these
    // rows are real matches and both agents answered. A key that omits the agent
    // keeps one row and silently reports one match where there were two.
    const ports = portsOf({
      search: async (request) =>
        reading([
          {
            triple: {
              agentId: request.runtime?.agentId ?? "",
              conversationId: "default",
              messageId: "message-1",
            },
            createdAt: "2026-12-01T10:00:00.000Z",
            messageType: "user_message",
            raw: { message_id: "message-1" },
          },
        ]),
    });

    const outcome = await runRestrictedSearch(ports);

    if (!outcome.ok) throw new Error(outcome.failure.message);

    expect(outcome.reading.hits).toHaveLength(2);
    expect(outcome.reading.hits.map((entry) => entry.triple.agentId)).toEqual([
      "agent-a",
      "agent-b",
    ]);
    expect(outcome.reading.coverage).toEqual({
      requested: ["agent-a", "agent-b"],
      answered: ["agent-a", "agent-b"],
      failed: [],
    });
  });

  it("keeps one row when the same agent reports the same conversation and message", async () => {
    const ports = portsOf({
      search: async (request) =>
        reading([hit("agent-a", "m-1"), hit("agent-a", "m-2")], {
          hidden: 1,
          unattributed: 2,
        }),
    });

    const outcome = await runRestrictedSearch(ports);

    if (!outcome.ok) throw new Error(outcome.failure.message);

    // Both agents answered the same two messages: four rows become two.
    expect(outcome.reading.hits).toHaveLength(2);
    expect(outcome.reading.hidden).toBe(2);
    expect(outcome.reading.unattributed).toBe(4);
    expect(outcome.reading.coverage).toEqual({
      requested: ["agent-a", "agent-b"],
      answered: ["agent-a", "agent-b"],
      failed: [],
    });
  });

  it("shows the agents that answered and states each one that did not", async () => {
    const ports = portsOf({
      search: async (request) =>
        request.runtime?.agentId === "agent-a"
          ? reading([hit("agent-a", "m-1")])
          : refused("the engine is busy"),
    });

    const outcome = await runRestrictedSearch(ports);

    if (!outcome.ok) throw new Error(outcome.failure.message);

    expect(outcome.reading.hits).toHaveLength(1);
    expect(outcome.reading.coverage).toEqual({
      requested: ["agent-a", "agent-b"],
      answered: ["agent-a"],
      failed: [{ agentId: "agent-b", message: "the engine is busy" }],
    });
  });

  it("answers a failure naming every agent when none of them answered", async () => {
    const ports = portsOf({
      search: async (request) =>
        request.runtime?.agentId === "agent-b"
          ? { ok: false, failure: { code: "TIMEOUT", message: "no answer in 10000 ms" } }
          : refused(),
    });

    const outcome = await runRestrictedSearch(ports);

    expect(outcome.ok).toBe(false);

    if (outcome.ok) return;

    // The heading is the first failure that is not the engine's own refusal.
    expect(outcome.failure.code).toBe("TIMEOUT");
    expect(outcome.failure.message).toContain("agent agent-a");
    expect(outcome.failure.message).toContain("agent agent-b");
    expect(outcome.failure.message).toContain("no answer in 10000 ms");
  });

  it("refuses the whole run when the connection moved after a call", async () => {
    let facts = FACTS;
    let calls = 0;
    const ports = portsOf({
      facts: () => facts,
      search: async () => {
        calls += 1;
        facts = { home: "/home/b", generation: 4 };

        return reading([hit("agent-a", "m-1")]);
      },
    });

    const outcome = await runRestrictedSearch(ports);

    expect(calls).toBe(1);
    expect(outcome).toMatchObject({ ok: false, failure: { code: "invalid-scope" } });
    expect(outcome.ok ? "" : outcome.failure.message).toContain("changed while the search ran");
  });

  it("refuses the whole run when the applied scope changed under it", async () => {
    let current: SearchScope = SCOPE;
    const ports = portsOf({
      current: () => current,
      search: async () => {
        current = { kind: "single", agentId: "agent-a" };

        return reading([]);
      },
    });

    const outcome = await runRestrictedSearch(ports);

    expect(outcome).toMatchObject({ ok: false, failure: { code: "invalid-scope" } });
  });

  it("drops a row whose agent the applied scope does not cover", async () => {
    const ports = portsOf({
      search: async () => reading([hit("agent-z", "m-1"), hit("agent-a", "m-2")]),
    });

    const outcome = await runRestrictedSearch(ports);

    if (!outcome.ok) throw new Error(outcome.failure.message);

    expect(outcome.reading.hits.map((row) => row.triple.agentId)).toEqual(["agent-a"]);
    expect(outcome.reading.hidden).toBe(1);
  });

  it("counts a row that cannot prove its triple as unattributed", async () => {
    const broken = { triple: { agentId: "agent-a" } } as unknown as MessageSearchHit;
    const ports = portsOf({ search: async () => reading([broken]) });

    const outcome = await runRestrictedSearch(ports);

    if (!outcome.ok) throw new Error(outcome.failure.message);

    expect(outcome.reading.hits).toHaveLength(0);
    expect(outcome.reading.unattributed).toBe(1);
    expect(outcome.reading.empty).toBe(true);
  });

  it("does not ask the engine for a scope it cannot name", async () => {
    const search = vi.fn(async () => reading([]));
    const ports = portsOf({
      facts: () => null,
      search,
    });

    const outcome = await runRestrictedSearch(ports);

    expect(outcome).toMatchObject({ ok: false, failure: { code: "invalid-scope" } });
    expect(search).not.toHaveBeenCalled();
  });
});
