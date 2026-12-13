/**
 * The layout document the shell hands the frame.
 *
 * The conversation page reads its instance identity and its live subscription
 * from its own params, and the desktop owns one conversation per window. Filling
 * that pair into the saved document is therefore the only way the page ever sees
 * it; these cases pin the rules the fill must keep: the window's pair is written
 * only where the opener named none, an explicit id is never overwritten, the filled
 * tab is marked as following the window, and the input document is not mutated. The
 * other half -- what may reach the file -- is the strip: derived props go, and an
 * opener's own props stay.
 */

import { describe, expect, it, vi } from "vitest";

import type { LayoutDoc, LayoutTab } from "@haruyuki/protocol";

// `stores.ts` reads the preload surface through `boot.ts`, which touches the DOM;
// this case is about the pure document mapping, so the window is stubbed out.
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

import { createWorkspaceLayoutWriter } from "../workspace-layout-writer.js";
import {
  fillConversationParams,
  stripDerivedConversationParams,
  installLayoutReceiver,
  receiveLayout,
  publishLayout,
  layoutView,
  subscribeLayout,
} from "../stores.js";

/** The pair a ready runtime resolves. */
const PAIR = { agentId: "agent-a", conversationId: "conv-a" };

/**
 * Wrap one panel's tabs in a one-panel document.
 *
 * @param tabs the panel's tabs
 * @returns the layout document
 */
function layout(tabs: LayoutTab[]): LayoutDoc {
  return { version: 1, root: { type: "panel", id: "main", tabs } };
}

/** @param pageId the page a tab shows @returns a plain tab for it */
function tab(pageId: string, props?: Record<string, unknown>): LayoutTab {
  return { tabId: `${pageId}-1`, pageId, ...(props === undefined ? {} : { props }) };
}

describe("fillConversationParams", () => {
  it("writes the window's pair on a conversation tab that names none", () => {
    const filled = fillConversationParams(layout([tab("conversation")]), PAIR);

    expect(filled).toMatchObject({
      root: {
        tabs: [{ props: { conversationId: "conv-a", agentId: "agent-a", followsWindow: true } }],
      },
    });
  });

  it("marks the tab it filled as following the window", () => {
    const filled = fillConversationParams(layout([tab("conversation")]), PAIR);

    // The pair is a cached value, not the tab's identity: without the marker, the
    // page would key this tab on a concrete conversation and a picker click with no
    // params would open a duplicate of it.
    const props = filled.root.type === "panel" ? filled.root.tabs[0]?.props : undefined;

    expect(props?.["followsWindow"]).toBe(true);
  });

  it("keeps an explicit conversation, because the opener's id wins", () => {
    const explicit = layout([tab("conversation", { conversationId: "conv-b" })]);
    const filled = fillConversationParams(explicit, PAIR);

    expect(filled).toBe(explicit);
    expect(filled).toMatchObject({ root: { tabs: [{ props: { conversationId: "conv-b" } }] } });

    // A pinned tab is not marked: the mark means "the window filled this in".
    const props = filled.root.type === "panel" ? filled.root.tabs[0]?.props : undefined;

    expect(props?.["followsWindow"]).toBeUndefined();
  });

  it("keeps the other props the opener stored", () => {
    const filled = fillConversationParams(
      layout([tab("conversation", { split: true, splitOf: "right" })]),
      PAIR,
    );

    expect(filled).toMatchObject({
      root: { tabs: [{ props: { conversationId: "conv-a", split: true, splitOf: "right" } }] },
    });
  });

  it("leaves the document alone when there is no pair yet", () => {
    const doc = layout([tab("conversation")]);

    expect(fillConversationParams(doc, null)).toBe(doc);
  });

  it("leaves pages other than the conversation alone", () => {
    const doc = layout([tab("settings")]);

    expect(fillConversationParams(doc, PAIR)).toBe(doc);
  });

  it("does not mutate the document it was handed", () => {
    const original = layout([tab("conversation")]);

    fillConversationParams(original, PAIR);

    expect(original).toEqual(layout([tab("conversation")]));
  });

  it("reaches a conversation tab inside a nested split", () => {
    const otherPanel = { type: "panel" as const, id: "right", tabs: [tab("settings")] };
    const doc: LayoutDoc = {
      version: 1,
      root: {
        type: "split",
        orientation: "horizontal",
        sizes: [0.5, 0.5],
        children: [{ type: "panel", id: "left", tabs: [tab("conversation")] }, otherPanel],
      },
    };

    const filled = fillConversationParams(doc, PAIR);

    expect(filled).not.toBe(doc);
    expect(filled.root).toMatchObject({
      type: "split",
      children: [{ tabs: [{ props: { conversationId: "conv-a", agentId: "agent-a" } }] }, {}],
    });

    const root = filled.root;

    if (root.type !== "split") throw new Error("the fixture is a split");

    // Only the branch that changed is rebuilt; the untouched one keeps its identity.
    expect(root.children[1]).toBe(otherPanel);
  });
});

describe("stripDerivedConversationParams", () => {
  it("drops the window's pair before the document is saved", () => {
    const saved = stripDerivedConversationParams(
      fillConversationParams(layout([tab("conversation")]), PAIR),
    );

    // What the frame draws carries the pair; what reaches the file does not, because
    // the next window resolves its own.
    expect(saved.root).toMatchObject({ tabs: [{ pageId: "conversation" }] });
    expect(saved.root.type === "panel" ? saved.root.tabs[0]?.props : undefined).toBeUndefined();
  });

  it("drops the window's marker before the document is saved", () => {
    const persisted = layout([tab("conversation", { followsWindow: true })]);

    // The marker says "the window filled this in", which is true of the window that
    // wrote it and of no later one.
    expect(stripDerivedConversationParams(persisted).root).toMatchObject({
      tabs: [{ pageId: "conversation" }],
    });
  });

  it("keeps the props the opener chose, because they cannot be derived", () => {
    const opened = layout([tab("conversation", { split: true, splitOf: "right" })]);

    const saved = stripDerivedConversationParams(fillConversationParams(opened, PAIR));

    // A split pane that comes back as a plain tab is the regression this guards.
    expect(saved.root).toMatchObject({
      tabs: [{ props: { split: true, splitOf: "right" } }],
    });
  });

  it("drops a compaction request before the document is saved", () => {
    const opened = layout([
      tab("conversation", {
        conversationId: "conv-a",
        agentId: "agent-a",
        followsWindow: true,
        compaction: "preview",
      }),
      {
        tabId: "conversation-2",
        pageId: "conversation",
        props: {
          conversationId: "conv-b",
          agentId: "agent-b",
          followsWindow: false,
          compaction: "preview",
        },
      },
    ]);

    // A request is spent when it is answered, so neither the window's tab nor a
    // pinned one may carry it into the next window: a restored tab replaying it
    // would ask the engine for a preview nobody requested.
    expect(stripDerivedConversationParams(opened).root).toMatchObject({
      tabs: [
        { pageId: "conversation" },
        {
          pageId: "conversation",
          props: { conversationId: "conv-b", agentId: "agent-b", followsWindow: false },
        },
      ],
    });
  });

  it("preserves a selected conversation when another primary conversation settles", () => {
    const selected = layout([
      tab("conversation", {
        agentId: "agent-picked",
        conversationId: "conv-picked",
        followsWindow: false,
      }),
    ]);

    expect(fillConversationParams(stripDerivedConversationParams(selected), PAIR)).toBe(selected);
  });

  it("ignores a pair a previous window left in the file", () => {
    const persisted = layout([
      tab("conversation", { conversationId: "conv-old", agentId: "agent-old" }),
    ]);

    // The read path strips first, so the document is filled with this window's pair
    // rather than pinning the tab to the conversation the last window knew.
    const restored = fillConversationParams(stripDerivedConversationParams(persisted), PAIR);

    expect(restored.root).toMatchObject({
      tabs: [{ props: { conversationId: "conv-a", agentId: "agent-a" } }],
    });
  });

  it("leaves the document alone when nothing is derived", () => {
    const doc = layout([tab("conversation"), tab("settings")]);

    expect(stripDerivedConversationParams(doc)).toBe(doc);
  });

  it("leaves another page's own conversation prop alone", () => {
    const doc = layout([tab("settings", { conversationId: "conv-settings" })]);

    // Only the conversation page's pair is the window's; another page that names a
    // conversation named it itself.
    expect(stripDerivedConversationParams(doc)).toBe(doc);
  });

  it("reaches a conversation tab inside a nested split", () => {
    const otherPanel = { type: "panel" as const, id: "right", tabs: [tab("settings")] };
    const doc: LayoutDoc = {
      version: 1,
      root: {
        type: "split",
        orientation: "horizontal",
        sizes: [0.5, 0.5],
        children: [
          { type: "panel", id: "left", tabs: [tab("conversation", { conversationId: "conv-a" })] },
          otherPanel,
        ],
      },
    };

    const stripped = stripDerivedConversationParams(doc);

    expect(stripped).not.toBe(doc);
    expect(stripped.root).toMatchObject({
      type: "split",
      children: [{ tabs: [{ pageId: "conversation" }] }, {}],
    });

    const root = stripped.root;

    if (root.type !== "split") throw new Error("the fixture is a split");

    expect(root.children[1]).toBe(otherPanel);
  });
});

it("never paints a closed tab from an earlier save echo during rapid closes", async () => {
  const first = layout([tab("settings"), tab("memory")]);
  const last = layout([tab("settings")]);
  const writer = createWorkspaceLayoutWriter(layoutView, {
    save: async (_doc, base) => ({ ok: true, revision: base + 1 }),
    show: publishLayout,
    onFailure: vi.fn(),
  });
  const remove = installLayoutReceiver(writer);
  const seen: LayoutDoc[] = [];
  const off = subscribeLayout(() => seen.push(layoutView.doc));
  try {
    const a = writer.save(first);
    const b = writer.save(last);
    seen.length = 0;
    receiveLayout(first, 1);
    await Promise.all([a, b]);
    expect(seen).not.toContainEqual(first);
    expect(layoutView.doc).toEqual(last);
    expect(layoutView.revision).toBe(2);
  } finally {
    off();
    remove();
  }
});
