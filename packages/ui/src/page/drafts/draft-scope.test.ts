/**
 * The draft's scope: which slot a page reads, and which slot it may move text from.
 *
 * The cases here are the rules that keep a sentence with the draft its reader
 * typed it into. Each one has a mutation that turns it red: dropping the owner
 * from a scoped key merges two agents, dropping the carry loses text typed
 * before an identity arrived, carrying between two named agents hands one
 * agent's sentence to the other, and a carry under a mapping that does not move
 * the slot would rewrite text that is already read.
 */

import { describe, expect, it } from "vitest";

import {
  adoptDraft,
  conversationDraftKey,
  draftCarryKey,
  draftSlotKey,
  UNCONNECTED_DRAFT_KEY,
  type DraftKeyOf,
} from "./draft-scope.js";
import { createDraftShare } from "./draft-share.js";

/** A host whose keys scope an implicit `default` conversation by its owner. */
const scopedDraftKey: DraftKeyOf = (pair) => `${pair.agentId ?? "unowned"}#${pair.conversationId}`;

describe("draftSlotKey", () => {
  it("is the host's key for a conversation", () => {
    expect(
      draftSlotKey({ agentId: "agent-a", conversationId: "conv-1" }, conversationDraftKey),
    ).toBe("conv-1");
    expect(draftSlotKey({ agentId: "agent-a", conversationId: "conv-1" }, scopedDraftKey)).toBe(
      "agent-a#conv-1",
    );
  });

  it("keeps two agents' implicit default conversations in two slots under a scoped mapping", () => {
    const ana = draftSlotKey({ agentId: "agent-a", conversationId: "default" }, scopedDraftKey);
    const bo = draftSlotKey({ agentId: "agent-b", conversationId: "default" }, scopedDraftKey);

    expect(ana).toBe("agent-a#default");
    expect(bo).toBe("agent-b#default");
    expect(ana).not.toBe(bo);
    // Neither is the bare conversation key, so neither can collide with a page
    // a host has not taught to scope its implicit conversation.
    expect(ana).not.toBe("default");
    expect(bo).not.toBe("default");
  });

  it("keeps one slot when the host maps by the conversation id alone", () => {
    expect(
      draftSlotKey({ agentId: "agent-a", conversationId: "default" }, conversationDraftKey),
    ).toBe("default");
    expect(
      draftSlotKey({ agentId: "agent-b", conversationId: "default" }, conversationDraftKey),
    ).toBe("default");
    expect(draftSlotKey({ agentId: null, conversationId: "default" }, conversationDraftKey)).toBe(
      "default",
    );
  });

  it("uses the one unconnected sentinel when no conversation exists", () => {
    expect(draftSlotKey({ agentId: null, conversationId: null }, scopedDraftKey)).toBe(
      UNCONNECTED_DRAFT_KEY,
    );
    expect(draftSlotKey({ agentId: undefined, conversationId: null }, scopedDraftKey)).toBe(
      UNCONNECTED_DRAFT_KEY,
    );
    expect(draftSlotKey({ agentId: "agent-a", conversationId: null }, scopedDraftKey)).toBe(
      `agent-a\u0000${UNCONNECTED_DRAFT_KEY}`,
    );
  });

  it("hands the host one spelling of no owner", () => {
    const pairs: Array<{ agentId: string | null; conversationId: string }> = [];
    const record: DraftKeyOf = (pair) => {
      pairs.push({ ...pair });

      return pair.conversationId;
    };

    draftSlotKey({ agentId: undefined, conversationId: "conv-1" }, record);
    draftSlotKey({ agentId: null, conversationId: "conv-1" }, record);

    expect(pairs).toEqual([
      { agentId: null, conversationId: "conv-1" },
      { agentId: null, conversationId: "conv-1" },
    ]);
  });
});

describe("draftCarryKey", () => {
  it("carries text typed before the conversation existed", () => {
    expect(
      draftCarryKey(
        { agentId: undefined, conversationId: null },
        { agentId: undefined, conversationId: "conv-1" },
      ),
    ).toBe(UNCONNECTED_DRAFT_KEY);

    expect(
      draftCarryKey(
        { agentId: "agent-a", conversationId: null },
        { agentId: "agent-a", conversationId: "conv-1" },
        scopedDraftKey,
      ),
    ).toBe(`agent-a\u0000${UNCONNECTED_DRAFT_KEY}`);
  });

  it("carries text typed while the owner was not established", () => {
    expect(
      draftCarryKey(
        { agentId: null, conversationId: "default" },
        { agentId: "agent-a", conversationId: "default" },
        scopedDraftKey,
      ),
    ).toBe("unowned#default");

    // Both halves arrive at once: the unconnected slot the reader typed into
    // becomes this agent's scoped one.
    expect(
      draftCarryKey(
        { agentId: null, conversationId: null },
        { agentId: "agent-a", conversationId: "default" },
        scopedDraftKey,
      ),
    ).toBe(UNCONNECTED_DRAFT_KEY);
  });

  it("leaves the text in place when the host maps both owners to one slot", () => {
    // The editor's path: the owner never enters the key, so an owner arriving
    // changes no slot and there is nothing to move.
    expect(
      draftCarryKey(
        { agentId: "agent-a", conversationId: "default" },
        { agentId: "agent-b", conversationId: "default" },
        conversationDraftKey,
      ),
    ).toBeNull();
  });

  it("never carries from one named agent to another", () => {
    expect(
      draftCarryKey(
        { agentId: "agent-a", conversationId: "default" },
        { agentId: "agent-b", conversationId: "default" },
        scopedDraftKey,
      ),
    ).toBeNull();
  });

  it("never carries between two conversations", () => {
    expect(
      draftCarryKey(
        { agentId: "agent-a", conversationId: "conv-a" },
        { agentId: "agent-a", conversationId: "conv-b" },
        scopedDraftKey,
      ),
    ).toBeNull();
  });

  it("does not hand a named owner's text back to the unnamed key", () => {
    expect(
      draftCarryKey(
        { agentId: "agent-a", conversationId: "default" },
        { agentId: null, conversationId: "default" },
        scopedDraftKey,
      ),
    ).toBeNull();
  });

  it("carries nothing when the scope did not move", () => {
    expect(
      draftCarryKey(
        { agentId: "agent-a", conversationId: "default" },
        { agentId: "agent-a", conversationId: "default" },
        scopedDraftKey,
      ),
    ).toBeNull();
  });
});

describe("adoptDraft", () => {
  it("moves the reader's text into an unread slot and empties the old one", () => {
    const share = createDraftShare();

    share.set("default", "half typed");

    expect(adoptDraft(share, "default", "agent-a\u0000default")).toBe(true);
    expect(share.get("agent-a\u0000default")).toBe("half typed");
    expect(share.get("default")).toBe("");
  });

  it("never overwrites a slot that has been read", () => {
    const share = createDraftShare();

    share.set("default", "typed before the owner arrived");
    share.hydrate("agent-a\u0000default", "stored for this agent");

    expect(adoptDraft(share, "default", "agent-a\u0000default")).toBe(false);
    expect(share.get("agent-a\u0000default")).toBe("stored for this agent");
    // The text stays where it was: a completed read is a fact, and dropping the
    // only copy would lose the reader's sentence.
    expect(share.get("default")).toBe("typed before the owner arrived");
  });

  it("moves nothing when the old slot is empty or unread", () => {
    const share = createDraftShare();

    expect(adoptDraft(share, "default", "target")).toBe(false);

    share.hydrate("default", null);
    expect(adoptDraft(share, "default", "target")).toBe(false);

    share.clear("default");
    expect(adoptDraft(share, "default", "target")).toBe(false);

    expect(share.get("target")).toBeUndefined();
  });

  it("is a no-op when both names are the same slot", () => {
    const share = createDraftShare();

    share.set("default", "text");

    expect(adoptDraft(share, "default", "default")).toBe(false);
    expect(share.get("default")).toBe("text");
  });
});
