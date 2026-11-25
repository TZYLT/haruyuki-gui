/**
 * The layout document the shell hands the frame.
 *
 * The conversation page reads its instance identity and its live subscription
 * from its own params, and the desktop owns one conversation per window. Filling
 * that pair into the saved document is therefore the only way the page ever sees
 * it; these cases pin the three rules the fill must keep: the window's pair is
 * written only where the opener named none, an explicit id is never overwritten,
 * and the input document is not mutated.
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

import { fillConversationParams } from "../stores.js";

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
      root: { tabs: [{ props: { conversationId: "conv-a", agentId: "agent-a" } }] },
    });
  });

  it("keeps an explicit conversation, because the opener's id wins", () => {
    const explicit = layout([tab("conversation", { conversationId: "conv-b" })]);
    const filled = fillConversationParams(explicit, PAIR);

    expect(filled).toBe(explicit);
    expect(filled).toMatchObject({ root: { tabs: [{ props: { conversationId: "conv-b" } }] } });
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
    const doc = layout([tab("tree")]);

    expect(fillConversationParams(doc, PAIR)).toBe(doc);
  });

  it("does not mutate the document it was handed", () => {
    const original = layout([tab("conversation")]);

    fillConversationParams(original, PAIR);

    expect(original).toEqual(layout([tab("conversation")]));
  });

  it("reaches a conversation tab inside a nested split", () => {
    const treePanel = { type: "panel" as const, id: "right", tabs: [tab("tree")] };
    const doc: LayoutDoc = {
      version: 1,
      root: {
        type: "split",
        orientation: "horizontal",
        sizes: [0.5, 0.5],
        children: [{ type: "panel", id: "left", tabs: [tab("conversation")] }, treePanel],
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
    expect(root.children[1]).toBe(treePanel);
  });
});
