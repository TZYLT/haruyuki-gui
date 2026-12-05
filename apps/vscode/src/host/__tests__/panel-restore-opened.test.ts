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

import { editor, HOME, makePanel } from "./support/panel-panels.js";

vi.mock("vscode", async () => {
  const double = await import("./support/panel-panels.js");

  return double.createVscodeDouble();
});

import { decodePanelRestoreState } from "../../shared/panel-restore-state.js";
import { createRestoreIdentityStore, restoreContextOf } from "../../webview/restore-state.js";
import { openedIdentity } from "../panel-recovery-view.js";
import { createPanelRestore } from "../panel-restore.js";
import { createHost } from "./support/panel-host.js";

/** The domain pages whose identity is the page alone, as the registry spells them. */
const PAGE_ONLY_DOMAIN_PAGES = ["search", "schedule", "memory", "topics", "dream"] as const;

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

  it("confirms the page alone for the pages drawn from the build", () => {
    // The domain pages have no engine home and no conversation, so their
    // identity is the page and the instance that keeps the tab's place across a
    // reload -- the shape the settings page saves.
    for (const pageId of PAGE_ONLY_DOMAIN_PAGES) {
      expect(
        openedIdentity({
          pageId,
          params: {},
          home: null,
          instanceKey: null,
          mintedInstanceId: "minted",
        }),
      ).toEqual({ version: 1, pageId, home: null, target: null, instanceId: "minted" });
    }
  });

  it("never lets a pair a caller handed claim a binding for those pages", () => {
    // An open of these pages names no target of its own. Even a caller that
    // passes a pair must not make the saved identity claim one, or a restore
    // would bind a conversation the page never showed.
    expect(
      openedIdentity({
        pageId: "schedule",
        params: { agentId: "agent-a", conversationId: "conv-a" },
        home: HOME,
        instanceKey: null,
        mintedInstanceId: "minted",
      }),
    ).toEqual({ version: 1, pageId: "schedule", home: null, target: null, instanceId: "minted" });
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

describe("the reload after the first open", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("writes the identity an open confirms and restores the same page from it", async () => {
    for (const pageId of PAGE_ONLY_DOMAIN_PAGES) {
      editor.reset();

      const { host } = createHost();

      host.open(pageId, {});

      const opened = editor.created[0];
      const identity = opened?.posts.find((message) => message["kind"] === "panel.restoreIdentity");

      if (opened === undefined || identity === undefined) {
        throw new Error("the open should have told the document which page it is");
      }

      // 1. The open saves a page-only identity: the page, no home, no binding.
      const saved = decodePanelRestoreState(identity["state"]);

      expect(saved).toMatchObject({ version: 1, pageId, home: null, target: null });

      if (saved === null) throw new Error("the open should have saved a readable identity");

      // 2. The document writes exactly that value, as the page-side persistence
      //    does when the host's identity arrives after the reload's `ready`.
      const written: unknown[] = [];
      const store = createRestoreIdentityStore({
        context: restoreContextOf(pageId, {}, "minted"),
        saved: undefined,
        persist: (state) => {
          written.push(state);

          return true;
        },
      });

      expect(store.receive({ kind: "panel.restoreIdentity", state: saved })).toBe(true);
      expect(store.getSnapshot().plan).toMatchObject({ restored: true, pageId });
      expect(written).toEqual([saved]);

      // 3. The next window hands the editor's saved value back: it decodes to
      //    the same page and the tab is drawn as the page it was left on, while
      //    the document is told the same instance so the place survives.
      //
      //    The reload is a new host with none of the previous window's panels,
      //    which is what the editor's own reload does.
      editor.reset();

      const reloaded = createHost();
      const restore = createPanelRestore({
        host: reloaded.host,
        currentHome: async () => HOME,
        verifyTarget: async () => ({ kind: "ok" }),
      });
      const restored = makePanel();

      await restore.serializer.deserializeWebviewPanel(
        restored as never,
        JSON.parse(JSON.stringify(written[0])),
      );

      expect(restored.webview.html).toContain(`data-page-id="${pageId}"`);
      expect(restored.disposed).toBe(false);
      expect(
        restored.posts.filter((message) => message["kind"] === "panel.restoreIdentity"),
      ).toEqual([{ kind: "panel.restoreIdentity", state: saved }]);

      // 4. A later open of the page reveals the tab it just restored instead of
      //    building a second document of a page that may exist once.
      reloaded.host.open(pageId, {});

      expect(editor.created).toHaveLength(0);
      expect(restored.revealed).toBe(1);
    }
  });
});
