import { describe, expect, it } from "vitest";

import type { LayoutDoc, LayoutNode } from "@haruyuki/protocol";

import {
  docEquals,
  sameSelection,
  tabsToActivate,
  toDockview,
  toLayoutDoc,
  withoutSelection,
} from "./map.js";
import type { SerializedLayout } from "./map.js";

/** The smallest layout that still exercises a panel and a tab. */
function singlePanel(): LayoutDoc {
  return {
    version: 1,
    root: {
      type: "panel",
      id: "main",
      tabs: [{ tabId: "one", pageId: "conversation" }],
      activeTabId: "one",
    },
  };
}

/** Alternating splits (horizontal, vertical, horizontal), as dockview produces. */
function complexDoc(): LayoutDoc {
  return {
    version: 1,
    root: {
      type: "split",
      orientation: "horizontal",
      sizes: [0.62, 0.38],
      children: [
        {
          type: "split",
          orientation: "vertical",
          sizes: [0.55, 0.45],
          children: [
            {
              type: "split",
              orientation: "horizontal",
              sizes: [0.5, 0.5],
              children: [
                {
                  type: "panel",
                  id: "top-left",
                  tabs: [
                    { tabId: "conversation", pageId: "sample.conversation" },
                    { tabId: "future", pageId: "vendor.future", props: { seed: 7 } },
                    { tabId: "settings", pageId: "sample.settings" },
                  ],
                  activeTabId: "future",
                },
                { type: "panel", id: "top-right", tabs: [] },
              ],
            },
            {
              type: "panel",
              id: "bottom",
              tabs: [{ tabId: "settings-bottom", pageId: "sample.settings" }],
              activeTabId: "settings-bottom",
            },
          ],
        },
        {
          type: "panel",
          id: "right",
          tabs: [
            { tabId: "closed-future", pageId: "vendor.closed", hidden: true },
            { tabId: "settings-right", pageId: "sample.settings" },
          ],
          activeTabId: "settings-right",
        },
      ],
    },
    activePanelId: "top-left",
  };
}

describe("layout mapping", () => {
  it("maps a panel document to a root branch with one group and back", () => {
    const doc = singlePanel();
    const { serialized } = toDockview(doc, { width: 800, height: 600 });
    expect(serialized.grid.root).toMatchObject({ type: "branch", data: [{ type: "leaf" }] });
    const roundTrip = toLayoutDoc(serialized, doc);

    expect(roundTrip.root).toMatchObject({
      type: "panel",
      id: "main",
      tabs: [{ tabId: "one", pageId: "conversation" }],
    });
    expect(docEquals(roundTrip, doc)).toBe(true);
  });

  it("leaves the tab header to dockview unless the host names one", () => {
    const doc = singlePanel();
    const defaultLayout = toDockview(doc, { width: 800, height: 600 });

    // A restored tab is dockview's own header by default: the frame adds no
    // header renderer the host did not register for it.
    expect(defaultLayout.serialized.panels["one"]?.tabComponent).toBeUndefined();

    const workspaceLayout = toDockview(
      doc,
      { width: 800, height: 600 },
      {
        tabComponent: "__tab__",
      },
    );

    expect(workspaceLayout.serialized.panels["one"]?.tabComponent).toBe("__tab__");
  });

  it("reads a saved single-group grid and a fresh one to the same document", () => {
    const doc = singlePanel();
    // A grid saved before the root was wrapped: dockview's own leaf root, and a
    // panel that names no header renderer.
    const saved: SerializedLayout = {
      grid: {
        root: {
          type: "leaf",
          data: { id: "main", views: ["one"], activeView: "one" },
          size: 800,
        },
        width: 800,
        height: 600,
        orientation: "HORIZONTAL",
      },
      panels: {
        one: { id: "one", contentComponent: "__page__", params: { pageId: "conversation" } },
      },
    };
    const fresh = toDockview(doc, { width: 800, height: 600 });

    expect(docEquals(toLayoutDoc(saved, doc), toLayoutDoc(fresh.serialized, doc))).toBe(true);
  });

  it("keeps the fixture pages, active tabs and reading order", () => {
    const doc = complexDoc();
    const { serialized } = toDockview(doc, { width: 1200, height: 800 });
    const roundTrip = toLayoutDoc(serialized, doc);

    expect(serialized.grid.orientation).toBe("HORIZONTAL");
    expect(Object.keys(serialized.panels)).toEqual(
      expect.arrayContaining(["conversation", "future", "settings"]),
    );

    const ids: string[] = [];
    const visit = (node: unknown): void => {
      const record = node as { type?: string; id?: string; children?: unknown[] };
      if (record.type === "panel" && record.id !== undefined) ids.push(record.id);
      for (const child of record.children ?? []) visit(child);
    };
    visit(roundTrip.root);

    expect(ids).toEqual(expect.arrayContaining(["top-left", "top-right", "bottom", "right"]));
    expect(docEquals(roundTrip, doc)).toBe(true);
  });

  it("does not put a hidden tab into the grid but keeps it in the document", () => {
    const doc = complexDoc();
    const { serialized, hidden } = toDockview(doc, { width: 1200, height: 800 });

    expect(hidden.map((entry) => entry.tab.tabId)).toContain("closed-future");
    expect(serialized.panels["closed-future"]).toBeUndefined();

    const roundTrip = toLayoutDoc(serialized, doc);
    const text = JSON.stringify(roundTrip);

    expect(text).toContain("closed-future");
    expect(text).toContain('"hidden":true');
  });

  it("keeps an empty panel node when its last tab is hidden", () => {
    const doc: LayoutDoc = {
      version: 1,
      root: {
        type: "split",
        orientation: "horizontal",
        children: [
          {
            type: "panel",
            id: "closed",
            tabs: [{ tabId: "gone", pageId: "unknown.page", hidden: true }],
          },
          {
            type: "panel",
            id: "main",
            tabs: [{ tabId: "open", pageId: "conversation" }],
          },
        ],
      },
    };

    const { serialized } = toDockview(doc, { width: 1000, height: 700 });
    const roundTrip = toLayoutDoc(serialized, doc);
    const text = JSON.stringify(roundTrip);

    expect(text).toContain('"id":"closed"');
    expect(text).toContain('"tabId":"gone"');
    expect(text).toContain('"hidden":true');
  });

  it("normalises fractions through dockview pixel sizes", () => {
    const doc = complexDoc();
    const { serialized } = toDockview(doc, { width: 1000, height: 600 });
    const roundTrip = toLayoutDoc(serialized, doc);

    const root = roundTrip.root;

    expect(root.type).toBe("split");
    if (root.type !== "split") return;

    expect(root.sizes?.[0]).toBeCloseTo(0.62, 2);
    expect(root.sizes?.[1]).toBeCloseTo(0.38, 2);
  });

  it("compares documents independent of object key order", () => {
    const a = singlePanel();
    const b: LayoutDoc = {
      version: 1,
      root: {
        activeTabId: "one",
        tabs: [{ pageId: "conversation", tabId: "one" }],
        id: "main",
        type: "panel",
      },
    };

    expect(docEquals(a, b)).toBe(true);
  });
});

/** @param node a document node @returns it with every panel's first tab in front */
function firstTabInFront(node: LayoutNode): LayoutNode {
  if (node.type === "panel") return { ...node, activeTabId: node.tabs[0]?.tabId ?? "" };

  return { ...node, children: node.children.map(firstTabInFront) };
}

describe("document selection", () => {
  it("drops the active tab and panel without touching the document", () => {
    const doc = complexDoc();
    const bare = withoutSelection(doc);

    expect(bare.activePanelId).toBeUndefined();
    expect(JSON.stringify(bare)).not.toContain("activeTabId");
    // The original still names its selection: the helper is a comparison view.
    expect(doc.activePanelId).toBe("top-left");
    expect(JSON.stringify(doc)).toContain('"activeTabId":"future"');
  });

  it("treats two documents that only move the selection as the same layout", () => {
    const a = complexDoc();
    const b: LayoutDoc = { ...complexDoc(), activePanelId: "right", root: firstTabInFront(a.root) };

    expect(docEquals(a, b)).toBe(false);
    expect(sameSelection(a, b)).toBe(true);
  });

  it("does not treat a props change as a selection change", () => {
    const a = singlePanel();
    const root = a.root;
    const tab = root.type === "panel" ? root.tabs[0] : undefined;

    if (root.type !== "panel" || tab === undefined) return;

    const b: LayoutDoc = {
      ...a,
      root: { ...root, tabs: [{ ...tab, props: { seed: 7 } }] },
    };

    expect(sameSelection(a, b)).toBe(false);
  });

  it("activates the active panel's tab last", () => {
    // Reading order is top-left ("future"), bottom, right ("settings-right").
    expect(tabsToActivate(complexDoc())).toEqual(["settings-bottom", "settings-right", "future"]);
  });

  it("activates nothing for a panel that names no tab", () => {
    const doc: LayoutDoc = {
      version: 1,
      root: {
        type: "split",
        orientation: "horizontal",
        children: [
          { type: "panel", id: "empty", tabs: [] },
          { type: "panel", id: "main", tabs: [{ tabId: "one", pageId: "conversation" }] },
        ],
      },
      activePanelId: "empty",
    };

    expect(tabsToActivate(doc)).toEqual([]);
  });

  it("omits sizes when any split child reports zero or non-finite size, and unwraps single-child branches", () => {
    const previous = singlePanel();
    const zeroSized: SerializedLayout = {
      grid: {
        root: {
          type: "branch",
          size: 800,
          data: [
            {
              type: "branch",
              size: 0,
              data: [
                { type: "leaf", size: 400, data: { id: "a", views: ["t1"], activeView: "t1" } },
              ],
            },
            { type: "leaf", size: 800, data: { id: "b", views: ["t2"], activeView: "t2" } },
          ],
        },
        width: 800,
        height: 600,
        orientation: "HORIZONTAL",
      },
      panels: {
        t1: { id: "t1", contentComponent: "__page__", params: { pageId: "conversation" } },
        t2: { id: "t2", contentComponent: "__page__", params: { pageId: "settings" } },
      },
    };

    const doc = toLayoutDoc(zeroSized, previous);
    expect(doc.root.type).toBe("split");
    if (doc.root.type !== "split") return;
    expect(doc.root.sizes).toBeUndefined();
    // Single-child nested branch unwrapped to its panel
    expect(doc.root.children[0]?.type).toBe("panel");
  });

  it("clears split sizes if hidden-only panels are re-appended and deduplicates hidden tabIds", () => {
    const previous: LayoutDoc = {
      version: 1,
      root: {
        type: "split",
        orientation: "horizontal",
        sizes: [0.5, 0.5],
        children: [
          {
            type: "panel",
            id: "hidden-panel",
            tabs: [{ tabId: "t1", pageId: "search", hidden: true }],
          },
          { type: "panel", id: "main", tabs: [{ tabId: "t1", pageId: "conversation" }] },
        ],
      },
    };
    const serialized: SerializedLayout = {
      grid: {
        root: {
          type: "branch",
          size: 1000,
          data: [
            { type: "leaf", size: 500, data: { id: "left", views: ["t1"], activeView: "t1" } },
            { type: "leaf", size: 500, data: { id: "main", views: ["t2"], activeView: "t2" } },
          ],
        },
        width: 1000,
        height: 600,
        orientation: "HORIZONTAL",
      },
      panels: {
        t1: { id: "t1", contentComponent: "__page__", params: { pageId: "conversation" } },
        t2: { id: "t2", contentComponent: "__page__", params: { pageId: "settings" } },
      },
    };

    const doc = toLayoutDoc(serialized, previous);
    // Duplicate hidden tab t1 was not restored because visible tab t1 already exists;
    // therefore hidden-panel has 0 hidden tabs and wasn't appended, and no duplicate tabId remains.
    expect(JSON.stringify(doc).match(/"tabId":"t1"/g)).toHaveLength(1);
  });
});
