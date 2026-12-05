/**
 * The one default workspace document, and the reading of a document an older
 * build wrote.
 *
 * Why these assertions import two modules instead of one
 *   The main process and the renderer are separate bundles, and each has its own
 *   reason to need a default before the other can answer. A test that read only the
 *   main process's copy would still pass after the renderer's copy drifted, and the
 *   drift would appear as a window that repaints into another arrangement. So the
 *   first assertion holds the two real modules -- and the shared document they must
 *   both be -- in one place, by identity rather than by equality alone: an alias
 *   cannot pass as a copy.
 *
 * Why the document is checked by the real validator
 *   "The default is usable" is not a claim about a literal; it is a claim that the
 *   layout store can serve it. The store validates whatever it is given, and a
 *   default it refuses is a degraded session with no layout at all, so the document
 *   is handed to `@haruyuki/core`'s validator in the same test.
 *
 * Why the legacy fixtures are documents rather than literals
 *   Every case below is a document shape a user can actually have on disk: the
 *   untouched old tree, a workspace with real tabs beside the samples, an unknown
 *   page id, a duplicate tab id and unknown fields. The classifier has to report
 *   those without rewriting anything, because the layout store is the only writer
 *   and this module must not become a second one.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { validateLayoutDoc } from "@haruyuki/core";
import { LAYOUT_DOC_VERSION } from "@haruyuki/protocol";
import type { LayoutNode, LayoutTab } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import {
  classifyLayoutTabs,
  isSamplePageId,
  isSeededSampleTab,
  SAMPLE_PAGE_IDS,
  WORKSPACE_MAIN_PANEL_ID,
  WORKSPACE_DEFAULT_LAYOUT,
} from "../../shared/workspace-default-layout.js";
import { DEFAULT_LAYOUT as FIRST_PAINT_LAYOUT } from "../../renderer/default-layout.js";
import { DEFAULT_LAYOUT as MAIN_DEFAULT_LAYOUT, PAGE_IDS } from "../layout/catalog.js";
import {
  createLegacyLayoutDoc,
  DUPLICATE_TAB_ID_LAYOUT,
  MIXED_LAYOUT,
  PRESERVED_LAYOUT,
  PURE_SAMPLE_LAYOUT,
  UNKNOWN_PAGE_LAYOUT,
} from "./fixtures/workspace-default-layout.js";

/** Every tab in the document, in document order. */
function tabsIn(node: LayoutNode): LayoutTab[] {
  if (node.type === "panel") return [...node.tabs];

  return node.children.flatMap((child) => tabsIn(child));
}

/** The document's tabs as ids, in document order. */
function tabIdsIn(node: LayoutNode): string[] {
  return tabsIn(node).map((tab) => tab.tabId);
}

describe("the default workspace document", () => {
  it("is the one document the main process and the renderer's first paint hold", () => {
    expect(MAIN_DEFAULT_LAYOUT).toBe(WORKSPACE_DEFAULT_LAYOUT);
    expect(FIRST_PAINT_LAYOUT).toBe(WORKSPACE_DEFAULT_LAYOUT);
    expect(MAIN_DEFAULT_LAYOUT).toEqual(FIRST_PAINT_LAYOUT);
  });

  it("is the main area alone, waiting for a conversation", () => {
    const root = WORKSPACE_DEFAULT_LAYOUT.root;

    expect(root.type).toBe("panel");

    if (root.type !== "panel") throw new Error("the default root must be a panel");

    expect(root.id).toBe(WORKSPACE_MAIN_PANEL_ID);
    // Three keys: no children, so no side rail is part of the middle area, and no
    // active tab, because there is no tab to be active.
    expect(Object.keys(root).sort()).toEqual(["id", "tabs", "type"]);
    expect(root.tabs).toEqual([]);
    expect(WORKSPACE_DEFAULT_LAYOUT.activePanelId).toBe(WORKSPACE_MAIN_PANEL_ID);
    expect(WORKSPACE_DEFAULT_LAYOUT.version).toBe(LAYOUT_DOC_VERSION);
  });

  it("produces no unnamed conversation tab for the desktop to fill in", () => {
    // A tab with no params would be bound to whatever conversation the runtime
    // reports, which is a choice the user has not made yet. The empty panel is the
    // document's way of saying "no conversation chosen".
    expect(tabsIn(WORKSPACE_DEFAULT_LAYOUT.root)).toEqual([]);
    expect(tabIdsIn(WORKSPACE_DEFAULT_LAYOUT.root)).toEqual([]);

    const classification = classifyLayoutTabs(WORKSPACE_DEFAULT_LAYOUT, PAGE_IDS);

    expect(classification.samples).toEqual([]);
    expect(classification.real).toEqual([]);
    expect(classification.unknownPageIds).toEqual([]);
    expect(classification.duplicateTabIds).toEqual([]);
  });

  it("passes the layout validator, so the store has a document it can serve", () => {
    const validation = validateLayoutDoc(WORKSPACE_DEFAULT_LAYOUT, PAGE_IDS);

    expect(validation.ok).toBe(true);

    if (!validation.ok) throw new Error(`the default layout was refused: ${validation.code}`);

    expect(validation.doc).toEqual(WORKSPACE_DEFAULT_LAYOUT);
    expect(validation.unknownPageIds).toEqual([]);
  });

  it("reads the same sample pages the frame places", () => {
    // The frame's placement table is the authority for what counts as a sample;
    // this reads it as text because importing the frame would pull React into the
    // main-process test process.
    const registry = readFileSync(
      path.join(
        import.meta.dirname,
        "..",
        "..",
        "..",
        "..",
        "..",
        "packages",
        "ui",
        "src",
        "frame",
        "registry.ts",
      ),
      "utf8",
    );
    const from = registry.indexOf("export const SAMPLE_PLACEMENTS");
    const to = registry.indexOf("\n);", from);

    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);

    const placed: string[] = [];

    for (const match of registry
      .slice(from, to)
      .matchAll(/\["([a-z][a-z0-9-]+)", \{ zone: "(?:main|side)"/g)) {
      const pageId = match[1];

      if (pageId !== undefined) placed.push(pageId);
    }

    expect(placed.length).toBeGreaterThan(0);
    expect([...SAMPLE_PAGE_IDS].sort()).toEqual(placed.sort());
  });
});

describe("a document an older build wrote", () => {
  it("classifies the untouched first-run tree as all samples", () => {
    const result = classifyLayoutTabs(PURE_SAMPLE_LAYOUT, PAGE_IDS);

    expect(PURE_SAMPLE_LAYOUT.version).toBe(LAYOUT_DOC_VERSION);
    expect(PURE_SAMPLE_LAYOUT.activePanelId).toBe(WORKSPACE_MAIN_PANEL_ID);
    // The frozen old first-run document: navigation | main | tree, three columns.
    expect(PURE_SAMPLE_LAYOUT.root).toMatchObject({
      type: "split",
      orientation: "horizontal",
      sizes: [0.2, 0.6, 0.2],
      children: [{ id: "nav" }, { id: "main" }, { id: "tree" }],
    });
    // It is still a document this build can read, not a rejected leftover.
    expect(validateLayoutDoc(PURE_SAMPLE_LAYOUT, PAGE_IDS).ok).toBe(true);
    expect(result.samples.map((tab) => tab.tabId)).toEqual(["nav", "conversation", "tree"]);
    expect(result.real).toEqual([]);
    expect(result.unknownPageIds).toEqual([]);
    expect(result.duplicateTabIds).toEqual([]);
    expect(result.doc).toBe(PURE_SAMPLE_LAYOUT);
  });

  it("keeps the real tabs and their params verbatim beside the samples", () => {
    const result = classifyLayoutTabs(MIXED_LAYOUT, PAGE_IDS);

    expect(result.samples.map((tab) => tab.tabId)).toEqual(["nav", "conversation", "tree"]);
    expect(result.real.map((tab) => tab.tabId)).toEqual([
      "conversation-2",
      "patterns-1",
      "settings-1",
    ]);
    // The named conversation the user opened is the user's tab: the same object,
    // not a copy that happens to be equal, so a param it carries cannot be lost.
    const stored = tabsIn(MIXED_LAYOUT.root).find((tab) => tab.tabId === "conversation-2");

    expect(result.real[0]).toBe(stored);
    expect(result.real[0]).toEqual({
      tabId: "conversation-2",
      pageId: "conversation",
      props: { conversationId: "conv-42", agentId: "agent-7", followsWindow: true },
    });
    expect([...result.samples, ...result.real].map((tab) => tab.tabId).sort()).toEqual(
      tabIdsIn(MIXED_LAYOUT.root).sort(),
    );
    expect(result.unknownPageIds).toEqual([]);
    expect(result.duplicateTabIds).toEqual([]);
  });

  it("reports an unknown page id and leaves its tab where it was", () => {
    const result = classifyLayoutTabs(UNKNOWN_PAGE_LAYOUT, PAGE_IDS);

    expect(result.unknownPageIds).toEqual(["vendor.future"]);
    expect(result.real.map((tab) => tab.tabId)).toEqual(["future-1", "future-2", "memory-1"]);
    expect(result.samples.map((tab) => tab.tabId)).toEqual(["conversation"]);
    expect(result.duplicateTabIds).toEqual([]);

    const stored = tabsIn(UNKNOWN_PAGE_LAYOUT.root);
    const unknownTab = result.real[0];

    expect(unknownTab).toBe(stored[1]);
    expect(unknownTab?.props).toEqual({ seed: 7, renames: ["a", "b"] });
    expect(unknownTab?.extras).toEqual({ addedBy: "0.2.0" });
  });

  it("reports a tab id that appears twice instead of collapsing the copies", () => {
    const result = classifyLayoutTabs(DUPLICATE_TAB_ID_LAYOUT, PAGE_IDS);

    expect(result.duplicateTabIds).toEqual(["conversation"]);
    expect(tabIdsIn(DUPLICATE_TAB_ID_LAYOUT.root)).toEqual([
      "conversation",
      "settings-1",
      "conversation",
    ]);
    expect(result.samples.map((tab) => tab.tabId)).toEqual(["conversation"]);
    expect(result.real.map((tab) => tab.tabId)).toEqual(["settings-1", "conversation"]);
    expect(result.real[1]?.props).toEqual({ conversationId: "conv-9" });
  });

  it("reads a document with unknown fields without rewriting any of them", () => {
    const before = JSON.stringify(PRESERVED_LAYOUT);
    const result = classifyLayoutTabs(PRESERVED_LAYOUT, PAGE_IDS);

    expect(result.doc).toBe(PRESERVED_LAYOUT);
    expect(JSON.stringify(PRESERVED_LAYOUT)).toBe(before);
    expect(Object.keys(PRESERVED_LAYOUT)).toEqual([
      "futureTopLevel",
      "activeTabHistory",
      "version",
      "activePanelId",
      "extras",
      "root",
    ]);
    expect(PRESERVED_LAYOUT["futureTopLevel"]).toEqual({ enabled: true });
    expect(PRESERVED_LAYOUT.extras).toEqual({ writtenBy: "0.4.0", note: "kept verbatim" });

    const root = PRESERVED_LAYOUT.root;

    expect(root.type).toBe("panel");

    if (root.type !== "panel") throw new Error("the preserved fixture root must be a panel");

    expect(root.extras).toEqual({ writtenBy: "0.4.0" });
    expect(root.tabs[0]?.extras).toEqual({ pinned: true });
    // A tab carrying fields is not the untouched seed, so it is kept as the
    // user's own; only the bare navigation tab is a sample here.
    expect(result.real.map((tab) => tab.tabId)).toEqual(["conversation"]);
    expect(result.samples.map((tab) => tab.tabId)).toEqual(["nav"]);
  });

  it("restores a tab that names a page this build declared after the first write", () => {
    // A restart hands the store the document as text, so the round-trip below is
    // the read path rather than a convenience. The tab ids and the active tab are
    // the reader's choice: both have to come back under the ids they were saved
    // with, which is the whole reason the page ids are append-only.
    const document = createLegacyLayoutDoc({
      root: {
        type: "panel",
        id: WORKSPACE_MAIN_PANEL_ID,
        tabs: [
          { tabId: "search-1", pageId: "search" },
          { tabId: "schedule-1", pageId: "schedule" },
        ],
        activeTabId: "schedule-1",
      },
    });
    const stored: unknown = JSON.parse(JSON.stringify(document));
    const validation = validateLayoutDoc(stored, PAGE_IDS);

    expect(validation.ok).toBe(true);

    if (!validation.ok) throw new Error(`the saved layout was refused: ${validation.code}`);

    expect(validation.unknownPageIds).toEqual([]);
    expect(tabsIn(validation.doc.root).map((tab) => [tab.tabId, tab.pageId])).toEqual([
      ["search-1", "search"],
      ["schedule-1", "schedule"],
    ]);
    expect(validation.doc.root).toMatchObject({ activeTabId: "schedule-1" });

    const classified = classifyLayoutTabs(validation.doc, PAGE_IDS);

    expect(classified.real.map((tab) => tab.pageId)).toEqual(["search", "schedule"]);
    expect(classified.samples).toEqual([]);
    expect(classified.unknownPageIds).toEqual([]);
    expect(classified.duplicateTabIds).toEqual([]);
  });

  it("tells an untouched sample tab from a page the user opened", () => {
    expect(isSamplePageId("patterns")).toBe(true);
    expect(isSamplePageId("settings")).toBe(false);
    expect(isSeededSampleTab({ tabId: "patterns", pageId: "patterns" })).toBe(true);
    expect(isSeededSampleTab({ tabId: "patterns-1", pageId: "patterns" })).toBe(false);
    expect(
      isSeededSampleTab({ tabId: "patterns", pageId: "patterns", props: { sheet: "states" } }),
    ).toBe(false);
    expect(isSeededSampleTab({ tabId: "patterns", pageId: "patterns", hidden: true })).toBe(false);
    // A named conversation tab is never the seed, whatever its page is.
    expect(isSeededSampleTab({ tabId: "conversation-2", pageId: "conversation" })).toBe(false);
    expect(
      isSeededSampleTab({
        tabId: "conversation-2",
        pageId: "conversation",
        props: { conversationId: "conv-42" },
      }),
    ).toBe(false);
  });
});
