/**
 * Who may widen a search past one agent, as the host decides it.
 *
 * The cases pin the three shapes a scope can take and the rules that guard the
 * widened ones:
 *
 * 1. **The default is one agent, and asking for nothing reads nothing.** A
 *    search with an untouched scope control neither lists agents nor opens a
 *    dialog.
 * 2. **A restricted set is intersected with the host's own listing.** Chosen
 *    ids the home does not list are left out, and the confirmation says which
 *    ones. The listing the policy reads is the host's; nothing here accepts a
 *    page-supplied list.
 * 3. **Every agent needs the whole-home permission and an explicit yes.** An
 *    absent or throwing permission port, a refusing one and a dismissal each
 *    leave the previous scope in force.
 * 4. **A decline changes nothing.** The scope in force after a cancel is the
 *    same value as before, and a binding change resets a confirmed widening.
 * 5. **An unreadable listing is a refusal, not an empty home.**
 *
 * The cancel and permission cases are the mutation check for the widened arms:
 * deleting the confirmation or the permission test in `decideSearchScope` makes
 * a widening apply without them, and the cases below go red.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createSearchScopePolicy,
  decideAllAgentsPermission,
  decideSearchScope,
  sameSearchScope,
  searchScopeCovers,
  type SearchScopeAsk,
  type SearchScopeBinding,
  type SearchScopePermissionPort,
  type SearchScopePolicy,
  type SearchScopePolicyOptions,
} from "../search-scope.js";
import type { HostAgentListing, HostAgentLister } from "../search-scope-agents.js";

/** The pair the panel's search runs under. */
const BINDING: SearchScopeBinding = {
  agentId: "agent-a",
  conversationId: "conversation-default",
  home: "J:/engine-home",
  generation: 7,
};

/** The three agents the fake home lists, in the engine's order. */
const LISTING: HostAgentListing = {
  ok: true,
  agents: [
    { id: "agent-a", name: "Alpha" },
    { id: "agent-b", name: "Beta" },
    { id: "agent-c", name: "Gamma" },
  ],
};

/** One dialog answer that always accepts, so a case opts into a refusal instead. */
const ACCEPT = async (): Promise<boolean> => true;

/**
 * Build a policy over one binding, listing, permission port and dialog.
 *
 * @param options the parts a case replaces
 * @returns the policy and the spies it reads
 */
function policyOf(
  options: {
    readonly binding?: () => SearchScopeBinding | null;
    readonly listAgents?: HostAgentLister;
    readonly permissions?: SearchScopePermissionPort | null;
    readonly confirm?: (text: string) => Promise<boolean>;
  } = {},
): SearchScopePolicy {
  const parts: SearchScopePolicyOptions = {
    binding: options.binding ?? (() => BINDING),
    listAgents: options.listAgents ?? (async () => LISTING),
    permissions: options.permissions ?? null,
    confirm: options.confirm ?? ACCEPT,
  };

  return createSearchScopePolicy(parts);
}

/** @param request one scope request @returns the request, typed for the policy */
function ask(request: SearchScopeAsk): SearchScopeAsk {
  return request;
}

describe("the default scope", () => {
  it("is the one agent the panel's binding names", () => {
    const policy = policyOf();

    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
    expect(policy.allowsAllAgents()).toBe(false);
  });

  it("answers nothing before a binding settles", () => {
    const policy = policyOf({ binding: () => null });

    expect(policy.current()).toBeNull();
  });

  it("keeps the scope and lists nothing when the reader asked for nothing", async () => {
    const listAgents = vi.fn(async () => LISTING);
    const confirm = vi.fn(ACCEPT);
    const policy = policyOf({ listAgents, confirm });

    const outcome = await policy.widen(ask({ kind: "keep" }));

    expect(outcome).toEqual({
      status: "unchanged",
      reason: "kept",
      scope: { kind: "single", agentId: "agent-a" },
      text: null,
    });
    expect(listAgents).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses a widening request when the panel has no binding", async () => {
    const policy = policyOf({ binding: () => null });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-b"] }));

    expect(outcome).toMatchObject({ status: "refused", reason: "no-binding", scope: null });

    if (outcome.status !== "refused") throw new Error("expected a refusal");

    expect(outcome.message).not.toBe("");
  });
});

describe("a restricted set", () => {
  it("applies the chosen agents the host lists, in the host's order", async () => {
    const questions: string[] = [];
    const policy = policyOf({
      confirm: async (text) => {
        questions.push(text);

        return true;
      },
    });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-c", "agent-b"] }));

    expect(outcome).toMatchObject({
      status: "widened",
      scope: { kind: "restricted", agentIds: ["agent-b", "agent-c"] },
    });

    if (outcome.status !== "widened") throw new Error("expected a widening");

    expect(outcome.agents.map((agent) => agent.id)).toEqual(["agent-b", "agent-c"]);
    expect(policy.current()).toEqual(outcome.scope);
  });

  it("names every agent it would cover in the confirmation", async () => {
    const questions: string[] = [];
    const policy = policyOf({
      confirm: async (text) => {
        questions.push(text);

        return true;
      },
    });

    await policy.widen(ask({ kind: "choose", agentIds: ["agent-b", "agent-c"] }));

    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain("agent agent-b");
    expect(questions[0]).toContain("agent agent-c");
    expect(questions[0]).toContain("instead of agent agent-a alone");
  });

  it("names the confirmed count and says the set is the list as it stands now", async () => {
    const questions: string[] = [];
    const policy = policyOf({
      confirm: async (text) => {
        questions.push(text);

        return true;
      },
    });

    await policy.widen(ask({ kind: "choose", agentIds: ["agent-b", "agent-c"] }));

    // The ids are a snapshot of the home's listing at the moment of the
    // confirmation, so the sentence has to say so: an agent the home gains
    // afterwards is not covered by the set the reader is confirming.
    expect(questions[0]).toContain("will cover 2 agents as this home lists them now");
    expect(questions[0]).toContain("an agent created afterwards is not included");
  });

  it("counts the agents it verified, not the ones the reader requested", async () => {
    const questions: string[] = [];
    const policy = policyOf({
      confirm: async (text) => {
        questions.push(text);

        return true;
      },
    });

    // Four ids asked for, one of them unlisted: the stored set is the three the
    // host verified, and that is the number the sentence must name.
    const outcome = await policy.widen(
      ask({ kind: "choose", agentIds: ["agent-a", "agent-b", "agent-c", "agent-z"] }),
    );

    expect(outcome).toMatchObject({
      status: "widened",
      scope: { kind: "restricted", agentIds: ["agent-a", "agent-b", "agent-c"] },
    });
    expect(questions[0]).toContain("will cover 3 agents as this home lists them now");
    expect(questions[0]).not.toContain("will cover 4 agents");
    expect(questions[0]).toContain("left out: agent agent-z");
  });

  it("intersects the chosen ids with the host's listing and names what it left out", async () => {
    const questions: string[] = [];
    const policy = policyOf({
      confirm: async (text) => {
        questions.push(text);

        return true;
      },
    });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-b", "agent-z"] }));

    expect(outcome).toMatchObject({
      status: "widened",
      scope: { kind: "single", agentId: "agent-b" },
    });

    if (outcome.status !== "widened") throw new Error("expected a widening");

    expect(outcome.agents.map((agent) => agent.id)).toEqual(["agent-b"]);
    expect(questions[0]).toContain("left out: agent agent-z");
  });

  it("refuses when none of the chosen agents is listed in this home", async () => {
    const confirm = vi.fn(ACCEPT);
    const policy = policyOf({ confirm });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-z"] }));

    expect(outcome).toMatchObject({ status: "refused", reason: "no-visible-agent" });
    expect(confirm).not.toHaveBeenCalled();
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
  });

  it("refuses an empty selection rather than searching the binding again", async () => {
    const policy = policyOf();

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["", "  "] }));

    expect(outcome).toMatchObject({ status: "refused", reason: "empty-selection" });
  });

  it("refuses when the host cannot read which agents its home lists", async () => {
    const policy = policyOf({
      listAgents: async () => ({
        ok: false,
        reason: "malformed",
        detail: "the engine sent an agent listing this host could not read",
      }),
    });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-b"] }));

    expect(outcome).toMatchObject({ status: "refused", reason: "agent-list-unavailable" });

    if (outcome.status !== "refused") throw new Error("expected a refusal");

    expect(outcome.message).toContain("could not be read");
  });

  it("never consults a page-supplied list: only the host listing exists", async () => {
    const listAgents = vi.fn(async (): Promise<HostAgentListing> => ({
      ok: true,
      agents: [{ id: "agent-b", name: "Beta" }],
    }));
    const policy = policyOf({ listAgents, confirm: async () => true });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-a", "agent-b"] }));

    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      status: "widened",
      scope: { kind: "single", agentId: "agent-b" },
    });
  });
});

describe("every agent", () => {
  it("refuses when the host has no permission port", async () => {
    const policy = policyOf({ permissions: null });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "refused", reason: "permission-unknown" });
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
  });

  it("refuses when the home cannot be named", async () => {
    const policy = policyOf({
      binding: () => ({ ...BINDING, home: null }),
      permissions: { isAllAgentsReadable: () => true },
    });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "refused", reason: "permission-unknown" });
  });

  it("refuses when the permission port says no", async () => {
    const confirm = vi.fn(ACCEPT);
    const policy = policyOf({ permissions: { isAllAgentsReadable: () => false }, confirm });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "refused", reason: "permission-refused" });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses when the permission port cannot answer", async () => {
    const policy = policyOf({
      permissions: {
        isAllAgentsReadable: () => {
          throw new Error("the policy store is unavailable");
        },
      },
    });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "refused", reason: "permission-failed" });
  });

  it("applies only after the reader confirms, naming every agent it covers", async () => {
    const questions: string[] = [];
    const policy = policyOf({
      permissions: { isAllAgentsReadable: () => true },
      confirm: async (text) => {
        questions.push(text);

        return true;
      },
    });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "widened", scope: { kind: "all" } });
    expect(questions[0]).toContain("agent agent-a");
    expect(questions[0]).toContain("agent agent-b");
    expect(questions[0]).toContain("agent agent-c");

    if (outcome.status !== "widened") throw new Error("expected a widening");

    expect(outcome.agents).toHaveLength(3);
    expect(policy.current()).toEqual({ kind: "all" });
    expect(policy.allowsAllAgents()).toBe(true);
  });

  it("stays on one agent when the reader declines the dialog", async () => {
    const policy = policyOf({
      permissions: { isAllAgentsReadable: () => true },
      confirm: async () => false,
    });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "unchanged", reason: "declined" });
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
    expect(policy.allowsAllAgents()).toBe(false);
  });

  it("re-reads the permission after the dialog and refuses when it was revoked", async () => {
    let calls = 0;
    const policy = policyOf({
      permissions: {
        isAllAgentsReadable: () => {
          calls += 1;

          return calls === 1;
        },
      },
      confirm: async () => true,
    });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "refused", reason: "permission-refused" });
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
  });

  it("refuses every agent when the home lists no agent", async () => {
    const policy = policyOf({
      listAgents: async () => ({ ok: true, agents: [] }),
      permissions: { isAllAgentsReadable: () => true },
    });

    const outcome = await policy.widen(ask({ kind: "every-agent" }));

    expect(outcome).toMatchObject({ status: "refused", reason: "no-visible-agent" });
  });
});

describe("a cancel and a binding change", () => {
  it("keeps the confirmed restricted scope exactly as it was", async () => {
    const policy = policyOf({
      permissions: { isAllAgentsReadable: () => true },
      confirm: async (text) => !text.includes("every agent"),
    });

    const widened = await policy.widen(ask({ kind: "choose", agentIds: ["agent-b"] }));

    if (widened.status !== "widened") throw new Error("expected a widening");

    const before = policy.current();
    const declined = await policy.widen(ask({ kind: "every-agent" }));

    expect(declined).toMatchObject({ status: "unchanged", reason: "declined" });
    expect(policy.current()).toBe(before);
    expect(policy.current()).toEqual(widened.scope);
  });

  it("forgets the widening when the panel's binding moves", async () => {
    let binding: SearchScopeBinding = BINDING;
    const policy = policyOf({
      binding: () => binding,
      confirm: async () => true,
    });

    await policy.widen(ask({ kind: "choose", agentIds: ["agent-b"] }));
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-b" });

    binding = { ...binding, agentId: "agent-c" };
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-c" });

    binding = BINDING;
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
  });

  it("forgets the widening when the child activation moves", async () => {
    let binding: SearchScopeBinding = BINDING;
    const policy = policyOf({ binding: () => binding, confirm: async () => true });

    await policy.widen(ask({ kind: "choose", agentIds: ["agent-b"] }));

    binding = { ...binding, generation: (BINDING.generation ?? 0) + 1 };

    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
  });

  it("refuses when the binding moves while the dialog is open", async () => {
    let binding: SearchScopeBinding = BINDING;
    const policy = policyOf({
      binding: () => binding,
      confirm: async () => {
        binding = { ...binding, agentId: "agent-b" };

        return true;
      },
    });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-c"] }));

    expect(outcome).toMatchObject({ status: "refused", reason: "stale" });
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-b" });
  });

  it("treats a dialog that throws as a dismissal", async () => {
    const policy = policyOf({
      confirm: async () => {
        throw new Error("the dialog is gone");
      },
    });

    const outcome = await policy.widen(ask({ kind: "choose", agentIds: ["agent-b"] }));

    expect(outcome).toMatchObject({ status: "unchanged", reason: "declined" });
    expect(policy.current()).toEqual({ kind: "single", agentId: "agent-a" });
  });
});

describe("the scope helpers", () => {
  it("compares scopes by the agents they cover", () => {
    expect(sameSearchScope({ kind: "all" }, { kind: "all" })).toBe(true);
    expect(
      sameSearchScope(
        { kind: "restricted", agentIds: ["agent-a", "agent-b"] },
        { kind: "restricted", agentIds: ["agent-b", "agent-a"] },
      ),
    ).toBe(true);
    expect(
      sameSearchScope(
        { kind: "restricted", agentIds: ["agent-a", "agent-b"] },
        { kind: "restricted", agentIds: ["agent-a"] },
      ),
    ).toBe(false);
    expect(sameSearchScope({ kind: "single", agentId: "agent-a" }, { kind: "all" })).toBe(false);
  });

  it("answers whether a scope covers one agent", () => {
    expect(searchScopeCovers({ kind: "single", agentId: "agent-a" }, "agent-a")).toBe(true);
    expect(searchScopeCovers({ kind: "single", agentId: "agent-a" }, "agent-b")).toBe(false);
    expect(
      searchScopeCovers({ kind: "restricted", agentIds: ["agent-a", "agent-b"] }, "agent-b"),
    ).toBe(true);
    expect(searchScopeCovers({ kind: "all" }, "agent-z")).toBe(true);
  });

  it("decides the permission arm on its own", () => {
    expect(decideAllAgentsPermission(BINDING, null)).toMatchObject({
      ok: false,
      reason: "permission-unknown",
    });
    expect(decideAllAgentsPermission(BINDING, { isAllAgentsReadable: () => true })).toEqual({
      ok: true,
    });
  });

  it("decides one request without a binding-shaped side effect", () => {
    const decision = decideSearchScope({
      ask: { kind: "choose", agentIds: ["agent-b"] },
      binding: BINDING,
      previous: { kind: "single", agentId: "agent-a" },
      listing: LISTING,
      permissions: null,
    });

    expect(decision).toMatchObject({
      status: "propose",
      proposal: { scope: { kind: "single", agentId: "agent-b" } },
    });
  });
});
