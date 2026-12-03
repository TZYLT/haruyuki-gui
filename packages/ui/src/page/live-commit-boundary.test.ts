/**
 * Which conversation a retired set belongs to.
 *
 * The store is module state shared by every page in the process, so the only
 * thing that keeps one conversation's verdict out of another's is its key. These
 * cases pin the key and the store that reads it: two agents' implicit `default`
 * conversations are two conversations, the panes of one pair still share one
 * verdict, and a page whose host cannot name the owner keeps the key it had.
 */

import { describe, expect, it } from "vitest";

import {
  holdRetired,
  NO_BLOCK_IDS,
  pruneRetired,
  publishRetired,
  retiredFor,
  retiredScopeKey,
} from "./live-commit-boundary.js";

describe("the key one verdict lives under", () => {
  it("is the pair when the owner is named", () => {
    expect(retiredScopeKey({ agentId: "agent-a", conversationId: "default" })).toBe(
      JSON.stringify(["agent-a", "default"]),
    );
  });

  it("separates two agents' `default` conversations", () => {
    const first = retiredScopeKey({ agentId: "agent-a", conversationId: "default" });
    const second = retiredScopeKey({ agentId: "agent-b", conversationId: "default" });

    expect(first).not.toBe(second);
  });

  it("gives one pair one stable key", () => {
    expect(retiredScopeKey({ agentId: "agent-a", conversationId: "conv-1" })).toBe(
      retiredScopeKey({ agentId: "agent-a", conversationId: "conv-1" }),
    );
  });

  it("falls back to the conversation key while the owner is unknown", () => {
    expect(retiredScopeKey({ agentId: null, conversationId: "conv-1" })).toBe("conv-1");
    expect(retiredScopeKey({ agentId: undefined, conversationId: "conv-1" })).toBe("conv-1");
    // A caller that was never taught to pass an owner is the same case.
    expect(retiredScopeKey({ conversationId: "conv-1" })).toBe("conv-1");
  });

  it("has no key without a conversation", () => {
    expect(retiredScopeKey({ agentId: "agent-a", conversationId: null })).toBeNull();
    expect(retiredScopeKey({ conversationId: null })).toBeNull();
  });
});

describe("one verdict per agent and conversation", () => {
  it("keeps two agents' `default` verdicts apart", () => {
    const scope = { agentId: "agent-a", conversationId: "default" } as const;
    const other = { agentId: "agent-b", conversationId: "default" } as const;
    const release = holdRetired(scope);

    publishRetired(scope, new Set(["block-agent-a"]));

    expect([...retiredFor(scope)]).toEqual(["block-agent-a"]);
    expect(retiredFor(other)).toBe(NO_BLOCK_IDS);

    release();

    // The last page leaving drops the verdict with it.
    expect(retiredFor(scope)).toBe(NO_BLOCK_IDS);
  });

  it("shares one verdict between the panes of one pair", () => {
    const scope = { agentId: "agent-a", conversationId: "conv-pair" } as const;
    const first = holdRetired(scope);
    const second = holdRetired(scope);

    publishRetired(scope, new Set(["block-pair"]));

    // Both panes read the same store entry, which is what keeps them agreeing.
    expect([...retiredFor(scope)]).toEqual(["block-pair"]);

    first();

    // One pane leaving does not take the other pane's verdict with it.
    expect([...retiredFor(scope)]).toEqual(["block-pair"]);

    second();

    expect(retiredFor(scope)).toBe(NO_BLOCK_IDS);
  });

  it("keeps the conversation-wide verdict while no owner is named", () => {
    const legacy = { conversationId: "conv-legacy" } as const;
    const release = holdRetired(legacy);

    publishRetired(legacy, new Set(["block-legacy"]));

    // A page that was never taught to pass an owner finds the verdict under the
    // conversation key it always used.
    expect([...retiredFor(legacy)]).toEqual(["block-legacy"]);

    // A named pair on that same conversation id is a different scope: it must
    // not inherit a verdict published by an unnamed page.
    expect(retiredFor({ agentId: "agent-a", conversationId: "conv-legacy" })).toBe(NO_BLOCK_IDS);

    release();

    expect(retiredFor(legacy)).toBe(NO_BLOCK_IDS);
  });

  it("prunes only the pair the page is drawing", () => {
    const scope = { agentId: "agent-a", conversationId: "conv-prune" } as const;
    const release = holdRetired(scope);

    publishRetired(scope, new Set(["kept", "dropped"]));
    pruneRetired(scope, new Set(["kept"]));

    expect([...retiredFor(scope)]).toEqual(["kept"]);

    release();
  });

  it("does nothing without a conversation", () => {
    const empty = { conversationId: null } as const;
    const release = holdRetired(empty);

    publishRetired(empty, new Set(["block"]));

    expect(retiredFor(empty)).toBe(NO_BLOCK_IDS);

    release();
  });
});
