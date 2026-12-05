/**
 * The declarations the extension host reads and the webview registers.
 *
 * The table is the agreement between two bundles: the extension host labels the
 * picker rows and the editor tabs from it, and the panel registry mounts a body
 * for every id it names. These cases pin the facts a consumer may rely on -- the
 * ids are unique, they stay inside the frozen catalogue, and reading the table
 * twice yields the same declaration rather than a second copy that could drift.
 */

import { describe, expect, it } from "vitest";

import { PAGE_IDS, type PageId } from "@haruyuki/ui";

import {
  declarationOf,
  DREAM_PAGE_DECLARATION,
  MEMORY_PAGE_DECLARATION,
  PANEL_PAGE_DECLARATIONS,
  TOPICS_PAGE_DECLARATION,
  type PanelPageId,
} from "../panel-pages.js";

describe("the panel page declarations", () => {
  it("is a frozen table whose ids are unique", () => {
    expect(Object.isFrozen(PANEL_PAGE_DECLARATIONS)).toBe(true);

    const ids = PANEL_PAGE_DECLARATIONS.map((page) => page.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("is idempotent: reading it again names the same pages in the same order", () => {
    const before = PANEL_PAGE_DECLARATIONS.map((page) => page.id);
    const after = PANEL_PAGE_DECLARATIONS.map((page) => page.id);

    expect(after).toEqual(before);
    expect(declarationOf("memory")).toBe(declarationOf("memory"));
    expect(declarationOf(MEMORY_PAGE_DECLARATION.id)).toBe(MEMORY_PAGE_DECLARATION);
    expect(declarationOf(TOPICS_PAGE_DECLARATION.id)).toBe(TOPICS_PAGE_DECLARATION);
    expect(declarationOf(DREAM_PAGE_DECLARATION.id)).toBe(DREAM_PAGE_DECLARATION);
  });

  it("names only ids the frozen catalogue defines", () => {
    for (const page of PANEL_PAGE_DECLARATIONS) {
      expect(PAGE_IDS, page.id).toContain(page.id);
    }
  });

  it("declares the domain pages this build draws", () => {
    const ids: readonly PanelPageId[] = PANEL_PAGE_DECLARATIONS.map((page) => page.id);
    const domain: readonly PageId[] = ["search", "schedule", "memory", "topics", "dream"];

    for (const pageId of domain) {
      expect(ids, pageId).toContain(pageId);
    }
  });

  it("refuses a value that names no offered page", () => {
    for (const value of [undefined, null, 7, {}, "terminal", "not-a-page"]) {
      expect(declarationOf(value), String(value)).toBeUndefined();
    }
  });
});
