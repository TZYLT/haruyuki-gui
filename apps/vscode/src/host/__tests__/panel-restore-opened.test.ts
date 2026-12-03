/**
 * The identity a fresh open saves, and the host facts the restore path shares.
 *
 * These cases do not restore a panel: they open one, and they check what an open
 * claims about itself -- the identity a conversation or context tab writes, the
 * scope the window reports for it, and what invalidating a conversation leaves
 * on screen. They live beside their own editor double so the restore suite stays
 * about the restore sequence; both suites share that double, because two answers
 * to "what does an editor do" would make one of them wrong.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { editor, HOME } from "./support/panel-panels.js";

vi.mock("vscode", async () => {
  const double = await import("./support/panel-panels.js");

  return double.createVscodeDouble();
});

import { openedIdentity } from "../panel-recovery-view.js";
import { createHost } from "./support/panel-host.js";

describe("the identity an open confirms", () => {
  it("confirms a context page opened on the front conversation's pair", () => {
    // A context tab opened from a conversation carries the same confirmed home
    // and pair, so it saves the v1 identity like the conversation tab does.
    expect(
      openedIdentity({
        pageId: "context",
        params: { agentId: "agent-a", conversationId: "conv-a" },
        home: HOME,
        instanceKey: "context:agent-a:conv-a",
        mintedInstanceId: "minted",
      }),
    ).toEqual({
      version: 1,
      pageId: "context",
      home: HOME,
      target: { agentId: "agent-a", conversationId: "conv-a" },
      instanceId: "context:agent-a:conv-a",
    });
  });

  it("leaves a context page without a confirmed pair unclaimed", () => {
    // No pair, no home or no instance key means nothing was confirmed, and a
    // context tab that follows the window must not save a binding it invented.
    expect(
      openedIdentity({
        pageId: "context",
        params: { conversationId: "conv-a" },
        home: HOME,
        instanceKey: "context",
        mintedInstanceId: "minted",
      }),
    ).toBeNull();
    expect(
      openedIdentity({
        pageId: "context",
        params: { agentId: "agent-a", conversationId: "conv-a" },
        home: null,
        instanceKey: "context",
        mintedInstanceId: "minted",
      }),
    ).toBeNull();
  });

  it("confirms no binding for a page this shell does not open against a home", () => {
    expect(
      openedIdentity({
        pageId: "patterns",
        params: { agentId: "agent-a", conversationId: "conv-a" },
        home: HOME,
        instanceKey: "patterns",
        mintedInstanceId: "minted",
      }),
    ).toBeNull();
  });
});

describe("the confirmed conversation scope", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("answers the scope of an explicitly opened conversation", () => {
    const { host } = createHost();

    host.open("conversation", { agentId: "agent-a", conversationId: "conv-a" }, undefined, HOME);

    // Only a confirmed pair with its home is a fact about the window; this one
    // names both, so a reader can tell it from a same-named conversation in
    // another home.
    expect(host.activeConversationScope?.()).toEqual({
      home: HOME,
      agentId: "agent-a",
      conversationId: "conv-a",
    });
  });

  it("answers null for a panel that only follows the window", () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" }, undefined, HOME);

    // The pair beside the id was never confirmed, and the window's binding is
    // not this panel's own claim.
    expect(host.activeConversationScope?.()).toBeNull();
  });
});

describe("invalidating a conversation that is gone", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("releases the scope's subscriptions and draws the recovery notice", () => {
    const { host, lines } = createHost(true);

    host.open("conversation", { agentId: "agent-a", conversationId: "conv-a" }, undefined, HOME);

    const panel = editor.created[0];

    expect(panel?.messageListeners).toBe(1);

    host.invalidateConversation?.(
      { home: HOME, agentId: "agent-a", conversationId: "conv-a" },
      "conversation is gone",
    );

    // The retained tab only receives recovery messages after its link is released.
    expect(panel?.disposed).toBe(false);
    expect(panel?.messageListeners).toBe(1);
    expect(panel?.posts.at(-1)).toEqual({
      kind: "panel.restoreRefused",
      reason: "missing",
      actions: ["newConversation"],
    });
    expect(host.activeConversationScope?.()).toBeNull();
    panel?.fireMessage({ kind: "ready" });
    expect(panel?.posts.filter(({ kind }) => kind === "panel.restoreRefused")).toHaveLength(2);
    expect(lines).toContain("PANEL_CONVERSATION_INVALIDATED");
  });

  it("leaves panels of the same pair in another home alone", () => {
    const { host } = createHost(true);

    host.open("conversation", { agentId: "agent-a", conversationId: "conv-a" }, undefined, HOME);

    const panel = editor.created[0];

    host.invalidateConversation?.(
      { home: `${HOME}/other-home`, agentId: "agent-a", conversationId: "conv-a" },
      "another home's conversation",
    );

    // A home switch leaves a same-named conversation in the old home's tab; the
    // other engine's id must not reach it.
    expect(panel?.messageListeners).toBe(1);
    expect(panel?.disposed).toBe(false);
  });
});

describe("the ordinary open path still creates and reveals", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("creates one panel and reveals it on a second open of the same instance", () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" });
    host.open("conversation", { conversationId: "conv-a" });

    expect(editor.created).toHaveLength(1);
    expect(editor.created[0]?.revealed).toBe(1);
  });

  it("still creates a panel for an open, with the retained context", () => {
    const { host } = createHost();

    host.open("conversation", { conversationId: "conv-a" });

    expect(editor.created).toHaveLength(1);
  });
});
