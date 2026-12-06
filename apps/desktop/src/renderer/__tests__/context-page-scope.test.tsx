// @vitest-environment jsdom
/**
 * The scope one context tab reads, and the instance it is.
 *
 * Two facts make a conversation id alone an insufficient scope: every agent has
 * an implicit conversation called `default`, so two agents' `default` are two
 * conversations sharing one id, while every other id is allocated once by the
 * engine home and is unique across agents. This file pins both halves:
 *
 * - a tab that carries `{agentId, conversationId}` reads that pair, so agent
 *   B's `default` tab asks about agent B even when the window shows agent A;
 * - the instance key tells two agents' `default` apart, while the same named
 *   conversation shown in two panes stays one tab (the identity the page
 *   already had);
 * - a tab that names a conversation but not its owner is not handed the
 *   window's agent: no name is better than a guess.
 */

import { describe, expect, it, vi } from "vitest";

/**
 * The boot module mounts React into `#root` and reads the preload at import
 * time. This file only reads the page's identity rule and its scope resolver,
 * so the module is stood in for rather than mounted.
 */
vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: undefined,
}));

import { desktopContextPage, contextScopeOf } from "../context-page-host.js";

/** The window's pair, when a case needs one. */
const WINDOW_PAIR = Object.freeze({ agentId: "agent-a", conversationId: "default" });

/** @returns the instance key the frame derives for one context tab */
function keyOf(params: Record<string, unknown>): string | null {
  return desktopContextPage.instanceKey?.(params) ?? null;
}

describe("the context page's instance key", () => {
  it("tells two agents' implicit conversations apart", () => {
    // `default` is the one id two agents share. Keyed by the id alone, the
    // second agent's chip would focus the first agent's tab and show its figures.
    expect(keyOf({ agentId: "agent-a", conversationId: "default" })).not.toBe(
      keyOf({ agentId: "agent-b", conversationId: "default" }),
    );
  });

  it("keeps one tab for the same named conversation in two panes", () => {
    const left = { agentId: "agent-a", conversationId: "conv-7" };
    const right = { agentId: "agent-a", conversationId: "conv-7" };

    // A named id is unique for the home, so the pair adds nothing and the two
    // panes keep sharing the identity the page always gave them.
    expect(keyOf(left)).toBe(keyOf(right));
    expect(keyOf(right)).toBe("conv-7");
  });

  it("keeps one tab for whatever the window shows", () => {
    expect(keyOf({})).toBe(keyOf({ section: "usage" }));
  });
});

describe("the scope a context tab reads", () => {
  it("reads the pair the tab names, not the window's agent", () => {
    const scope = contextScopeOf(WINDOW_PAIR, {
      agentId: "agent-b",
      conversationId: "default",
    });

    expect(scope).toEqual({ agentId: "agent-b", conversationId: "default" });
  });

  it("follows the window when the tab names no conversation", () => {
    expect(contextScopeOf(WINDOW_PAIR, {})).toEqual({
      agentId: "agent-a",
      conversationId: "default",
    });
  });

  it("keeps the window's agent for a named conversation the window shows", () => {
    // Not a guess: the window's pair proves which agent owns conv-7.
    expect(
      contextScopeOf(
        { agentId: "agent-a", conversationId: "conv-7" },
        { conversationId: "conv-7" },
      ),
    ).toEqual({ agentId: "agent-a", conversationId: "conv-7" });
  });

  it("names no agent for an implicit conversation whose owner the tab does not say", () => {
    // A tab written before the pair existed. `default` could belong to either
    // agent, so the window's agent is not this tab's answer.
    expect(contextScopeOf(WINDOW_PAIR, { conversationId: "default" })).toEqual({
      agentId: null,
      conversationId: "default",
    });
  });

  it("names no agent for a pinned conversation this window does not show", () => {
    expect(contextScopeOf(WINDOW_PAIR, { conversationId: "conv-9" })).toEqual({
      agentId: null,
      conversationId: "conv-9",
    });
  });

  it("reads the pair the tab names even before the window has one", () => {
    expect(contextScopeOf(null, { agentId: "agent-b", conversationId: "default" })).toEqual({
      agentId: "agent-b",
      conversationId: "default",
    });
    expect(contextScopeOf(null, {})).toEqual({ agentId: null, conversationId: null });
  });

  it("names no conversation for a tray tab the window can vouch for none of", () => {
    // The tray row that opens this page names no conversation of its own. With no
    // window pair there is nothing to read, and the page is handed the
    // conversation-less arm rather than a conversation nobody selected.
    expect(contextScopeOf(null, {}).conversationId).toBeNull();
  });
});
