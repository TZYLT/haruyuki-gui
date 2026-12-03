/**
 * The desktop's draft key mapping, and the invariant the mapping rests on.
 *
 * Within one engine home a named conversation id is unique across agents, so
 * the mapping copies it verbatim and only the implicit `default` conversation --
 * the one per-agent alias -- carries its owner in the key.
 */

import { describe, expect, it } from "vitest";

import { scopedDefaultDraftOwner, workspaceDraftKey } from "../workspace-draft-key.js";

describe("workspaceDraftKey", () => {
  it("scopes the implicit default conversation by its agent, encoded", () => {
    expect(workspaceDraftKey({ agentId: "agent-ana", conversationId: "default" })).toBe(
      "desktop:agent-default:agent-ana",
    );

    // The owner is a foreign string, so the key carries an encoded copy of it
    // rather than a spelling that a separator or a colon could split.
    const owner = "agent:with:colons";

    expect(workspaceDraftKey({ agentId: owner, conversationId: "default" })).toBe(
      `desktop:agent-default:${encodeURIComponent(owner)}`,
    );
  });

  it("keeps a named conversation id verbatim, whoever the agent is", () => {
    for (const agentId of ["agent-ana", "agent-bo", null]) {
      expect(workspaceDraftKey({ agentId, conversationId: "conv-7" })).toBe("conv-7");
    }
  });

  it("keeps an unknown or empty id and an unnamed default verbatim", () => {
    expect(workspaceDraftKey({ agentId: "agent-ana", conversationId: "" })).toBe("");
    expect(workspaceDraftKey({ agentId: "agent-ana", conversationId: "not-the-default" })).toBe(
      "not-the-default",
    );
    expect(workspaceDraftKey({ agentId: null, conversationId: "default" })).toBe("default");
    expect(workspaceDraftKey({ agentId: "", conversationId: "default" })).toBe("default");
  });

  it("matches the default draft key -- the conversation id -- for every named conversation", () => {
    // The page's default `draftKeyOf` is the identity mapping; the desktop adds
    // a scope only for the implicit default conversation, never for a named one.
    for (const conversationId of ["conv-1", "not-the-default", "", "conversation:with:colons"]) {
      expect(workspaceDraftKey({ agentId: "agent-ana", conversationId })).toBe(conversationId);
    }
  });
});

describe("scopedDefaultDraftOwner", () => {
  it("recovers the agent a scoped default key was written for", () => {
    for (const owner of ["agent-ana", "agent:with:colons", "agent with spaces"]) {
      expect(
        scopedDefaultDraftOwner(workspaceDraftKey({ agentId: owner, conversationId: "default" })),
      ).toBe(owner);
    }
  });

  it("refuses a key that is not a scoped default", () => {
    expect(scopedDefaultDraftOwner("default")).toBeNull();
    expect(scopedDefaultDraftOwner("conv-1")).toBeNull();
    expect(scopedDefaultDraftOwner("desktop:agent-default:")).toBeNull();
  });

  it("refuses a scoped key whose encoding does not round-trip", () => {
    // A malformed escape cannot be decoded at all.
    expect(scopedDefaultDraftOwner("desktop:agent-default:%E0%A4%A")).toBeNull();

    // A hand-written escape that the writer would not produce is not the same
    // key: the encoding is part of the key's spelling, not a suggestion.
    expect(scopedDefaultDraftOwner("desktop:agent-default:a%2fb")).toBeNull();
  });
});
