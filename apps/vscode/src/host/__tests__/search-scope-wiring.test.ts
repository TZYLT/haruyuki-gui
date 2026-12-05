/**
 * The one object a window builds for a search that can cover other agents.
 *
 * The cases pin the wiring's two jobs:
 *
 * 1. **It answers the two questions a search surface asks.** The current scope
 *    and the all-agents grant come from the policy over the trusted pair and the
 *    home in force, so a page link does not need a second idea of either.
 * 2. **It re-checks what comes back.** A context captured before the query is
 *    refused when the binding, home or activation moved, and a row outside the
 *    applied scope never reaches the committed opener.
 *
 * The listing is read through the injected runtime, never from a frame: the case
 * that widens checks the engine call and the sentence the reader confirmed.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { SearchHitOpenOutcome } from "../search-hit-open.js";
import { createSearchScopeWiring, type SearchScopePair } from "../search-scope-wiring.js";
import type { SearchScopeHitTarget } from "../search-scope-hits.js";

/** The home every read is made in. */
const HOME = "J:/engine-home";

/** One answered reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** A fake runtime whose connection one case can move. */
interface FakeRuntime {
  readonly calls: CommandCall[];
  home: string;
  generation: number;
  readonly source: {
    connection(): { readonly home: string; readonly generation: number; readonly phase: string };
    invoke(home: string, call: CommandCall): Promise<CommandReply>;
  };
}

/**
 * Build the runtime the wiring reads the listing through.
 *
 * @returns the runtime and the calls it recorded
 */
function runtimeOf(): FakeRuntime {
  const calls: CommandCall[] = [];
  const runtime: FakeRuntime = {
    calls,
    home: HOME,
    generation: 3,
    source: {
      connection: () => ({ home: runtime.home, generation: runtime.generation, phase: "ready" }),
      invoke: async (_home, call) => {
        calls.push(call);

        return answered({
          agents: [
            { id: "agent-a", name: "Alpha" },
            { id: "agent-b", name: "Beta" },
          ],
        });
      },
    },
  };

  return runtime;
}

/** One committed opener that reports an open without touching a panel. */
function opener(): ReturnType<typeof vi.fn> {
  return vi.fn(async (_target: SearchScopeHitTarget): Promise<SearchHitOpenOutcome> => ({
    status: "opened",
  }));
}

describe("the wiring", () => {
  /** @param overrides the pair, permission and opener a case replaces */
  function wiringOf(
    overrides: {
      readonly pair?: SearchScopePair | null;
      readonly permission?: boolean;
      readonly open?: ReturnType<typeof vi.fn>;
    } = {},
  ) {
    const runtime = runtimeOf();
    const questions: string[] = [];
    const pair: SearchScopePair | null =
      overrides.pair === undefined
        ? { agentId: "agent-a", conversationId: "conversation-default" }
        : overrides.pair;
    const wiring = createSearchScopeWiring({
      source: runtime.source,
      binding: () => pair,
      permissions: { isAllAgentsReadable: () => overrides.permission ?? true },
      confirm: async (text) => {
        questions.push(text);

        return true;
      },
      open: (overrides.open ?? opener()) as (
        target: SearchScopeHitTarget,
      ) => Promise<SearchHitOpenOutcome>,
    });

    return { runtime, wiring, questions };
  }

  it("answers the current scope and the default is one agent", () => {
    const { wiring } = wiringOf();

    expect(wiring.policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
    expect(wiring.allowsAllAgents()).toBe(false);
  });

  it("captures the context a query is sent under", () => {
    const { wiring } = wiringOf();

    expect(wiring.capture()).toEqual({
      scope: { kind: "single", agentId: "agent-a" },
      home: HOME,
      generation: 3,
    });
  });

  it("captures nothing when the activation moves while the context is read", () => {
    let calls = 0;
    const wiring = createSearchScopeWiring({
      source: {
        connection: () => {
          calls += 1;

          return { home: HOME, generation: calls >= 2 ? 4 : 3, phase: "ready" };
        },
        invoke: async () => answered({ agents: [{ id: "agent-a" }, { id: "agent-b" }] }),
      },
      binding: () => ({ agentId: "agent-a", conversationId: "conversation-default" }),
      permissions: { isAllAgentsReadable: () => true },
      confirm: async () => true,
      open: async () => ({ status: "opened" }),
    });

    expect(wiring.capture()).toBeNull();
  });

  it("captures nothing when the panel has no binding", () => {
    const { wiring } = wiringOf({ pair: null });

    expect(wiring.capture()).toBeNull();
    expect(wiring.policy.current()).toBeNull();
  });

  it("widens to every agent through the host listing and the reader's yes", async () => {
    const { wiring, questions, runtime } = wiringOf();

    const outcome = await wiring.policy.widen({ kind: "every-agent" });

    expect(outcome).toMatchObject({ status: "widened", scope: { kind: "all" } });
    expect(runtime.calls).toHaveLength(1);
    expect(questions[0]).toContain("agent agent-a");
    expect(questions[0]).toContain("agent agent-b");
    expect(wiring.allowsAllAgents()).toBe(true);
    expect(wiring.capture()?.scope).toEqual({ kind: "all" });
  });

  it("stops granting a widening when the binding moves", async () => {
    const runtime = runtimeOf();
    let pair: SearchScopePair | null = {
      agentId: "agent-a",
      conversationId: "conversation-default",
    };
    const wiring = createSearchScopeWiring({
      source: runtime.source,
      binding: () => pair,
      permissions: { isAllAgentsReadable: () => true },
      confirm: async () => true,
      open: async () => ({ status: "opened" }),
    });

    await wiring.policy.widen({ kind: "every-agent" });
    expect(wiring.allowsAllAgents()).toBe(true);

    pair = { agentId: "agent-b", conversationId: "conversation-7" };

    expect(wiring.policy.current()).toEqual({ kind: "single", agentId: "agent-b" });
    expect(wiring.allowsAllAgents()).toBe(false);
  });

  it("drops a row outside the applied scope and keeps the ones inside it", async () => {
    const { wiring } = wiringOf();
    const context = wiring.capture();

    if (context === null) throw new Error("expected a context");

    const filtered = wiring.filter(
      {
        hits: [
          {
            triple: {
              agentId: "agent-a",
              conversationId: "conversation-1",
              messageId: "message-1",
            },
          },
          {
            triple: {
              agentId: "agent-b",
              conversationId: "conversation-2",
              messageId: "message-2",
            },
          },
        ],
        hidden: 0,
        unattributed: 0,
      },
      context,
    );

    if (filtered.status !== "kept") throw new Error("expected a kept reading");

    expect(filtered.reading.hits).toHaveLength(1);
    expect(filtered.reading.hidden).toBe(1);
  });

  it("refuses a reading from an activation the window has left", async () => {
    const { wiring, runtime } = wiringOf();
    const context = wiring.capture();

    if (context === null) throw new Error("expected a context");

    runtime.generation += 1;

    expect(wiring.filter({ hits: [], hidden: 0, unattributed: 0 }, context)).toMatchObject({
      status: "refused",
      reason: "stale",
    });
  });

  it("opens a covered row and refuses an out-of-scope one", async () => {
    const open = opener();
    const { wiring } = wiringOf({ open });
    const context = wiring.capture();

    if (context === null) throw new Error("expected a context");

    const refused = await wiring.openHit(
      { agentId: "agent-b", conversationId: "conversation-2", messageId: "message-2" },
      context,
    );

    expect(refused).toMatchObject({ status: "refused" });
    expect(open).not.toHaveBeenCalled();

    const widened = await wiring.policy.widen({ kind: "choose", agentIds: ["agent-a", "agent-b"] });
    expect(widened).toMatchObject({ status: "widened" });

    const next = wiring.capture();

    if (next === null) throw new Error("expected a context");

    const opened = await wiring.openHit(
      { agentId: "agent-b", conversationId: "conversation-2", messageId: "message-2" },
      next,
    );

    expect(opened).toEqual({ status: "opened" });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("refuses a row from a stale generation without opening it", async () => {
    const open = opener();
    const { wiring, runtime } = wiringOf({ open });
    const context = wiring.capture();

    if (context === null) throw new Error("expected a context");

    runtime.generation += 1;

    const opened = await wiring.openHit(
      { agentId: "agent-a", conversationId: "conversation-1", messageId: "message-1" },
      context,
    );

    expect(opened).toMatchObject({ status: "refused" });
    expect(open).not.toHaveBeenCalled();
  });

  it("offers the agents its home listed, pinned to the connection that read them", async () => {
    const { wiring, runtime } = wiringOf();

    const listing = await wiring.visibleAgents();

    expect(listing).toEqual({
      ok: true,
      home: HOME,
      generation: 3,
      agents: [
        { id: "agent-a", name: "Alpha" },
        { id: "agent-b", name: "Beta" },
      ],
    });
    expect(runtime.calls).toEqual([{ capability: "agent.list", body: {} }]);
  });

  it("refuses a listing read across a connection move instead of filtering it", async () => {
    let generation = 3;
    const wiring = createSearchScopeWiring({
      source: {
        connection: () => ({ home: HOME, generation, phase: "ready" }),
        invoke: async () => {
          // The child restarts while the listing is in flight.
          generation += 1;

          return answered({ agents: [{ id: "agent-a", name: "Alpha" }] });
        },
      },
      binding: () => ({ agentId: "agent-a", conversationId: "conversation-default" }),
      permissions: { isAllAgentsReadable: () => true },
      confirm: async () => true,
      open: async () => ({ status: "opened" }),
    });

    const listing = await wiring.visibleAgents();

    expect(listing).toMatchObject({ ok: false, reason: "stale" });
    expect(listing.ok ? listing.agents : []).toHaveLength(0);
  });

  it("refuses an unreadable listing rather than offering an empty home", async () => {
    const wiring = createSearchScopeWiring({
      source: {
        connection: () => ({ home: HOME, generation: 3, phase: "ready" }),
        invoke: async () => answered({ agents: [{ name: "no id at all" }] }),
      },
      binding: () => ({ agentId: "agent-a", conversationId: "conversation-default" }),
      permissions: { isAllAgentsReadable: () => true },
      confirm: async () => true,
      open: async () => ({ status: "opened" }),
    });

    expect(await wiring.visibleAgents()).toMatchObject({ ok: false, reason: "malformed" });
  });
});
