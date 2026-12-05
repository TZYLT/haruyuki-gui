/**
 * The agent listing the scope policy reads before it offers a widening.
 *
 * The cases pin that the listing is the engine's answer, read in the home in
 * force, and that every way the read can fail is a value the policy can name:
 *
 * - a readable listing carries every row the shared decoder accepted;
 * - a refusal, a receipt without an answer, a malformed answer and a failed call
 *   are four different failures, never an empty listing;
 * - a home or activation that moves while the answer is in flight is `stale`,
 *   so a scope is never confirmed against another engine's rows;
 * - the call names the listing capability and carries no scope of its own.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { AGENT_LIST } from "../conversation-commands.js";
import {
  createHostAgentLister,
  readHostAgentListing,
  type SearchScopeAgentSource,
} from "../search-scope-agents.js";

/** The home every read is made in. */
const HOME = "J:/engine-home";

/** One answered reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One refused reply. */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused the read", engineText };
}

/** One connection fact, as the runtime reports it. */
interface Connection {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
}

/**
 * Build a source whose one call a case scripts.
 *
 * @param answer what the command answers
 * @param connections the connection facts in order; the last one repeats
 * @returns the source and the calls it recorded
 */
function sourceOf(
  answer: (call: CommandCall) => CommandReply,
  connections: readonly Connection[] = [{ home: HOME, generation: 3, phase: "ready" }],
): { readonly source: SearchScopeAgentSource; readonly calls: CommandCall[] } {
  const calls: CommandCall[] = [];
  let index = 0;

  return {
    calls,
    source: {
      connection: () => {
        const next = connections[Math.min(index, connections.length - 1)] ?? connections[0];

        index += 1;

        if (next === undefined) throw new Error("this case supplied no connection");

        return next;
      },
      invoke: async (_home, call) => {
        calls.push(call);

        return answer(call);
      },
    },
  };
}

describe("reading an agent listing", () => {
  it("carries every agent the shared decoder accepts", () => {
    const listing = readHostAgentListing(
      answered({
        agents: [{ id: "agent-a", name: "Alpha", description: "the first one" }, { id: "agent-b" }],
      }),
    );

    expect(listing).toEqual({
      ok: true,
      agents: [
        { id: "agent-a", name: "Alpha", description: "the first one" },
        { id: "agent-b", name: "agent-b" },
      ],
    });
  });

  it("keeps the engine's own words on a refusal", () => {
    expect(readHostAgentListing(refused("no such home"))).toEqual({
      ok: false,
      reason: "refused",
      detail: "no such home",
    });
  });

  it("separates a receipt without an answer from a listing", () => {
    expect(readHostAgentListing({ ok: true, completion: "accepted" })).toMatchObject({
      ok: false,
      reason: "no-answer",
    });
  });

  it("refuses a listing with a row it cannot read instead of dropping that agent", () => {
    expect(readHostAgentListing(answered({ agents: [{ name: "no id" }] }))).toMatchObject({
      ok: false,
      reason: "malformed",
    });
    expect(readHostAgentListing(answered({ agents: "agent-a" }))).toMatchObject({
      ok: false,
      reason: "malformed",
    });
  });

  it("reports a request that returned no reply at all", () => {
    expect(readHostAgentListing(null)).toMatchObject({ ok: false, reason: "request-failed" });
  });
});

describe("the listing read", () => {
  it("asks the engine for the agents of the home in force", async () => {
    const { source, calls } = sourceOf(() =>
      answered({ agents: [{ id: "agent-a" }, { id: "agent-b" }] }),
    );
    const listing = await createHostAgentLister({ source })();

    expect(listing).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.capability).toBe(AGENT_LIST);
    expect(calls[0]?.body).toEqual({});
    expect(calls[0]?.runtime).toBeUndefined();

    if (!listing.ok) throw new Error("expected a listing");

    expect(listing.agents.map((agent) => agent.id)).toEqual(["agent-a", "agent-b"]);
  });

  it("refuses when no home is in force, without asking the engine", async () => {
    const { source, calls } = sourceOf(
      () => answered({ agents: [] }),
      [{ home: "   ", generation: 3, phase: "ready" }],
    );
    const listing = await createHostAgentLister({ source })();

    expect(listing).toMatchObject({ ok: false, reason: "home-unknown" });
    expect(calls).toHaveLength(0);
  });

  it("reports a thrown call as an unread listing", async () => {
    const source: SearchScopeAgentSource = {
      connection: () => ({ home: HOME, generation: 3, phase: "ready" }),
      invoke: async () => {
        throw new Error("the channel is gone");
      },
    };
    const listing = await createHostAgentLister({ source })();

    expect(listing).toEqual({ ok: false, reason: "request-failed", detail: "the channel is gone" });
  });

  it("reports a connection that could not be read", async () => {
    const source: SearchScopeAgentSource = {
      connection: () => {
        throw new Error("no child");
      },
      invoke: async () => answered({ agents: [] }),
    };
    const listing = await createHostAgentLister({ source })();

    expect(listing).toMatchObject({ ok: false, reason: "home-unknown" });
  });

  it("reports a listing read across an activation change as stale", async () => {
    const logs: string[] = [];
    const { source } = sourceOf(
      () => answered({ agents: [{ id: "agent-a" }] }),
      [
        { home: HOME, generation: 3, phase: "ready" },
        { home: HOME, generation: 4, phase: "ready" },
      ],
    );
    const listing = await createHostAgentLister({
      source,
      log: (code) => {
        logs.push(code);
      },
    })();

    expect(listing).toMatchObject({ ok: false, reason: "stale" });
    expect(logs).toEqual(["SEARCH_SCOPE_AGENTS_STALE"]);
  });

  it("reports a listing read across a home change as stale", async () => {
    const { source } = sourceOf(
      () => answered({ agents: [{ id: "agent-a" }] }),
      [
        { home: HOME, generation: 3, phase: "ready" },
        { home: "J:/another-home", generation: 3, phase: "ready" },
      ],
    );

    expect(await createHostAgentLister({ source })()).toMatchObject({
      ok: false,
      reason: "stale",
    });
  });
});
