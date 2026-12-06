/**
 * The desktop search scope: which agents a search may cover, and what a reader
 * has to confirm before a chosen set applies.
 *
 * The policy is driven as values throughout: the listing, the connection facts
 * and the reader's answer are ports, so every refusal is reachable without an
 * engine, a dialog or a window. The listing read is exercised over a fake command
 * path, which is where the home and generation fences live.
 */

import type { CommandReply } from "@haruyuki/core";
import { describe, expect, it, vi } from "vitest";

import {
  checkSearchHitOpening,
  createHostAgentLister,
  createSearchScopeControl,
  decideChosenScope,
  readSearchHitTarget,
  sameSearchScope,
  searchScopeCovers,
  type EngineFacts,
  type HostAgentListing,
  type SearchPair,
  type SearchScope,
  type SettledSearchFacts,
} from "../search-scope.js";

/** The pane pair every scope in this file belongs to. */
const PAIR: SearchPair = { agentId: "agent-a", conversationId: "conv-1" };

/** One home and generation. */
const FACTS: EngineFacts = { home: "/home/a", generation: 3 };

/** A listing of two agents, in the engine's order. */
const LISTING: HostAgentListing = {
  ok: true,
  agents: [
    { id: "agent-a", name: "Alpha" },
    { id: "agent-b", name: "Beta" },
  ],
};

/** An answered agent listing, as the shared agent verb decodes it. */
function answeredAgents(
  agents: readonly { readonly id: string; readonly name?: string }[],
): CommandReply {
  return {
    ok: true,
    completion: "answered",
    data: { agents: agents.map((agent) => ({ id: agent.id, name: agent.name ?? agent.id })) },
  };
}

/** What one control is built from, with the defaults a case does not vary. */
function controlOf(
  options: {
    readonly facts?: () => EngineFacts | null;
    readonly listAgents?: () => Promise<HostAgentListing>;
    readonly confirm?: (text: string) => Promise<boolean>;
  } = {},
) {
  const listAgents = vi.fn(options.listAgents ?? (async () => LISTING));
  const confirm = vi.fn(options.confirm ?? (async () => true));
  const control = createSearchScopeControl({
    facts: options.facts ?? (() => FACTS),
    listAgents,
    confirm,
  });

  return { control, listAgents, confirm };
}

describe("the applied scope", () => {
  it("starts on the one agent the pane's claim names", () => {
    const { control } = controlOf();

    expect(control.snapshot(PAIR)).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("names every chosen agent in the confirmation and applies only a yes", async () => {
    const { control, confirm } = controlOf();

    const outcome = await control.widen(PAIR, ["agent-a", "agent-b"]);

    expect(confirm).toHaveBeenCalledTimes(1);
    const text = confirm.mock.calls[0]?.[0] ?? "";

    expect(text).toContain("agent agent-a");
    expect(text).toContain("agent agent-b");
    expect(outcome).toMatchObject({ status: "widened", selected: ["agent-a", "agent-b"] });
    expect(control.snapshot(PAIR)).toEqual({
      kind: "restricted",
      agentIds: ["agent-a", "agent-b"],
    });
  });

  it("normalizes the chosen order to the host listing's order", async () => {
    const { control } = controlOf();

    const outcome = await control.widen(PAIR, ["agent-b", "agent-a"]);

    expect(outcome).toMatchObject({ status: "widened", selected: ["agent-a", "agent-b"] });
  });

  it("says the confirmed scope is the list as it stands now", async () => {
    const { control, confirm } = controlOf();

    await control.widen(PAIR, ["agent-a"]);

    const text = confirm.mock.calls[0]?.[0] ?? "";

    expect(text).toContain("as this home lists them now");
    expect(text).toContain("an agent created afterwards is not included");
  });

  it("records the confirmed list, not the list the home holds later", async () => {
    let listing: HostAgentListing = LISTING;
    const { control } = controlOf({ listAgents: async () => listing });

    const outcome = await control.widen(PAIR, ["agent-a", "agent-b"]);

    expect(outcome).toMatchObject({ status: "widened" });
    expect(control.snapshot(PAIR)).toEqual({
      kind: "restricted",
      agentIds: ["agent-a", "agent-b"],
    });

    // The home grows after the reader confirmed. The recorded scope is still the
    // list the confirmation named: a later agent is not silently implied.
    listing = {
      ok: true,
      agents: [
        { id: "agent-a", name: "Alpha" },
        { id: "agent-b", name: "Beta" },
        { id: "agent-c", name: "Gamma" },
      ],
    };

    expect(control.snapshot(PAIR)).toEqual({
      kind: "restricted",
      agentIds: ["agent-a", "agent-b"],
    });
  });

  it("states that unlisted agents were left out of the confirmed set", async () => {
    const { control, confirm } = controlOf();

    const outcome = await control.widen(PAIR, ["agent-b", "agent-x"]);

    expect(outcome).toMatchObject({ status: "widened", selected: ["agent-b"] });
    expect(confirm.mock.calls[0]?.[0]).toContain("agent agent-x");
  });

  it("changes nothing when the reader declines", async () => {
    const { control } = controlOf({ confirm: async () => false });

    const outcome = await control.widen(PAIR, ["agent-b"]);

    expect(outcome).toMatchObject({ status: "unchanged", reason: "declined" });
    expect(control.snapshot(PAIR)).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("does not ask again for a set that is already applied", async () => {
    const { control, confirm } = controlOf();

    await control.widen(PAIR, ["agent-a", "agent-b"]);
    const again = await control.widen(PAIR, ["agent-b", "agent-a"]);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(again).toMatchObject({ status: "unchanged", reason: "already" });
  });

  it("refuses a selection that names no agent", async () => {
    const { control, listAgents } = controlOf();

    const outcome = await control.widen(PAIR, ["  ", ""]);

    expect(outcome).toMatchObject({ status: "refused", reason: "empty-selection" });
    expect(listAgents).not.toHaveBeenCalled();
  });

  it("refuses when none of the chosen agents is listed in this home", async () => {
    const { control } = controlOf();

    const outcome = await control.widen(PAIR, ["agent-z"]);

    expect(outcome).toMatchObject({ status: "refused", reason: "no-visible-agent" });
  });

  it("refuses without asking when the host cannot name the connection", async () => {
    const { control, listAgents, confirm } = controlOf({ facts: () => null });

    const outcome = await control.widen(PAIR, ["agent-b"]);

    expect(outcome).toMatchObject({ status: "refused", reason: "no-binding" });
    expect(listAgents).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses with the listing's own detail when the agents cannot be read", async () => {
    const { control, confirm } = controlOf({
      listAgents: async () => ({
        ok: false,
        reason: "refused",
        detail: "the engine refused the listing",
      }),
    });

    const outcome = await control.widen(PAIR, ["agent-b"]);

    expect(outcome).toMatchObject({ status: "refused", reason: "agent-list-unavailable" });
    expect(outcome.status === "refused" ? outcome.message : "").toContain(
      "the engine refused the listing",
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses rather than narrows when the home in force moves under a confirmed set", async () => {
    let facts = FACTS;
    const { control } = controlOf({ facts: () => facts });

    await control.widen(PAIR, ["agent-b"]);
    facts = { home: "/home/b", generation: 4 };

    // The reader's set is not a fact about the engine serving the pane now, and
    // falling back to the pane's own agent would paint narrow results under the
    // agents the page still states.
    expect(control.snapshot(PAIR)).toEqual({ kind: "unstable" });
  });

  it("drops the confirmed grant when the pane moved to another pair", async () => {
    const { control } = controlOf();

    await control.widen(PAIR, ["agent-b"]);

    expect(control.snapshot({ agentId: "agent-z", conversationId: "conv-2" })).toEqual({
      kind: "single",
      agentId: "agent-z",
    });
  });

  it("refuses when the connection moves while the listing is read", async () => {
    let facts = FACTS;
    const { control, confirm } = controlOf({
      facts: () => facts,
      listAgents: async () => {
        facts = { home: "/home/b", generation: 4 };

        return LISTING;
      },
    });

    const outcome = await control.widen(PAIR, ["agent-b"]);

    expect(outcome).toMatchObject({ status: "refused", reason: "stale" });
    expect(confirm).not.toHaveBeenCalled();
    expect(control.snapshot(PAIR)).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("refuses when the connection moves while the confirmation is open", async () => {
    let facts = FACTS;
    const { control } = controlOf({
      facts: () => facts,
      confirm: async () => {
        facts = { home: "/home/b", generation: 4 };

        return true;
      },
    });

    const outcome = await control.widen(PAIR, ["agent-b"]);

    expect(outcome).toMatchObject({ status: "refused", reason: "stale" });
    expect(control.snapshot(PAIR)).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("forgets a confirmed grant on request", async () => {
    const { control } = controlOf();

    await control.widen(PAIR, ["agent-b"]);
    control.reset();

    expect(control.snapshot(PAIR)).toEqual({ kind: "single", agentId: PAIR.agentId });
  });

  it("refuses rather than narrows when a widened pair lost its connection", async () => {
    let facts: EngineFacts | null = FACTS;
    const { control } = controlOf({ facts: () => facts });

    await control.widen(PAIR, ["agent-b"]);
    facts = null;

    expect(control.snapshot(PAIR)).toEqual({ kind: "unstable" });
  });
});

describe("decideChosenScope", () => {
  it("deduplicates chosen ids and keeps the listing's order", () => {
    const decision = decideChosenScope({
      agentIds: ["agent-b", "agent-b", "agent-a"],
      previous: { kind: "single", agentId: "agent-a" },
      listing: LISTING,
    });

    expect(decision.status).toBe("propose");
    expect(decision.status === "propose" ? decision.proposal.scope : null).toEqual({
      kind: "restricted",
      agentIds: ["agent-a", "agent-b"],
    });
  });
});

describe("scope comparison", () => {
  it("compares restricted sets without regard to order", () => {
    expect(
      sameSearchScope(
        { kind: "restricted", agentIds: ["agent-a", "agent-b"] },
        { kind: "restricted", agentIds: ["agent-b", "agent-a"] },
      ),
    ).toBe(true);
    expect(
      sameSearchScope(
        { kind: "restricted", agentIds: ["agent-a"] },
        { kind: "single", agentId: "agent-a" },
      ),
    ).toBe(false);
  });

  it("answers whether one scope covers one agent", () => {
    const scope: SearchScope = { kind: "restricted", agentIds: ["agent-b"] };

    expect(searchScopeCovers(scope, "agent-b")).toBe(true);
    expect(searchScopeCovers(scope, "agent-a")).toBe(false);
  });
});

describe("createHostAgentLister", () => {
  it("reads the agents the home in force lists and verifies both ends", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> =>
      answeredAgents([{ id: "agent-a", name: "Alpha" }]),
    );
    const list = createHostAgentLister({ invoke, facts: () => FACTS });

    expect(await list()).toEqual({
      ok: true,
      agents: [{ id: "agent-a", name: "Alpha" }],
    });
    expect(invoke).toHaveBeenCalledWith({ capability: "agent.list", body: {} });
  });

  it("answers home-unknown before asking the engine when no home is in force", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => answeredAgents([]));
    const list = createHostAgentLister({ invoke, facts: () => null });

    expect(await list()).toMatchObject({ ok: false, reason: "home-unknown" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("answers stale when the connection moved while the listing was read", async () => {
    let facts = FACTS;
    const invoke = vi.fn(async (): Promise<CommandReply> => {
      facts = { home: "/home/b", generation: 4 };

      return answeredAgents([{ id: "agent-a" }]);
    });
    const list = createHostAgentLister({ invoke, facts: () => facts });

    expect(await list()).toMatchObject({ ok: false, reason: "stale" });
  });

  it("answers refused with the engine's own sentence", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => ({
      ok: false,
      code: "REJECTED",
      detail: "denied",
      engineText: "the engine refused the listing",
    }));
    const list = createHostAgentLister({ invoke, facts: () => FACTS });

    expect(await list()).toEqual({
      ok: false,
      reason: "refused",
      detail: "the engine refused the listing",
    });
  });

  it("answers request-failed when the command path threw", async () => {
    const invoke = vi.fn(async (): Promise<CommandReply> => {
      throw new Error("the command path is broken");
    });
    const list = createHostAgentLister({ invoke, facts: () => FACTS });

    expect(await list()).toMatchObject({ ok: false, reason: "request-failed" });
  });
});

describe("checkSearchHitOpening", () => {
  const SETTLED: SettledSearchFacts = {
    scope: { kind: "restricted", agentIds: ["agent-a", "agent-b"] },
    home: FACTS.home,
    generation: FACTS.generation,
  };

  const HIT = { agentId: "agent-b", conversationId: "conv-1", messageId: "m-1" };

  it("opens a row the settled scope still covers", () => {
    expect(
      checkSearchHitOpening(HIT, SETTLED, FACTS, {
        kind: "restricted",
        agentIds: ["agent-a", "agent-b"],
      }),
    ).toEqual({ ok: true, target: HIT });
  });

  it("refuses a row whose agent the scope does not cover", () => {
    const verdict = checkSearchHitOpening({ ...HIT, agentId: "agent-z" }, SETTLED, FACTS, {
      kind: "restricted",
      agentIds: ["agent-a", "agent-b"],
    });

    expect(verdict).toMatchObject({ ok: false, reason: "out-of-scope" });
    expect(verdict.ok ? "" : verdict.message).toContain("does not cover");
  });

  it("refuses a row produced under another generation", () => {
    expect(
      checkSearchHitOpening(
        HIT,
        SETTLED,
        { home: FACTS.home, generation: FACTS.generation + 1 },
        { kind: "restricted", agentIds: ["agent-a", "agent-b"] },
      ),
    ).toMatchObject({ ok: false, reason: "stale" });
  });

  it("refuses a row whose search is not on screen", () => {
    expect(
      checkSearchHitOpening(HIT, null, FACTS, { kind: "single", agentId: "agent-a" }),
    ).toMatchObject({ ok: false, reason: "unsettled" });
  });

  it("refuses a row whose triple this build cannot read", () => {
    expect(
      checkSearchHitOpening({ agentId: "agent-a", conversationId: "" }, SETTLED, FACTS, {
        kind: "single",
        agentId: "agent-a",
      }),
    ).toMatchObject({ ok: false, reason: "unreadable" });
  });

  it("refuses when the applied scope cannot be determined", () => {
    expect(checkSearchHitOpening(HIT, SETTLED, FACTS, null)).toMatchObject({
      ok: false,
      reason: "stale",
    });
  });

  it("reads a triple strictly", () => {
    expect(readSearchHitTarget(HIT)).toEqual(HIT);
    expect(readSearchHitTarget({ ...HIT, messageId: "  " })).toBeNull();
    expect(readSearchHitTarget(null)).toBeNull();
  });
});
