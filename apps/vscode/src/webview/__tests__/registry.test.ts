/**
 * The registry the panel hands to its page host.
 *
 * `register` throws on a duplicate id, which is a deliberate signal that two
 * bootstraps ran. These tests pin the consequence for this module: the second
 * request for a registry is answered with the first one, so the guard cannot fire
 * from a consumer that asks twice.
 *
 * The set of pages is part of the behaviour, not an implementation detail. A page
 * registered here appears in whatever lists this build's pages; one that is
 * registered without a body would be an id that draws nothing.
 */

import { describe, expect, it } from "vitest";
import {
  contextPage,
  conversationPage,
  PAGE_IDS,
  patternsPage,
  schedulePage,
  searchPage,
  unknownPageDefinitions,
} from "@haruyuki/ui";

import { PANEL_PAGE_DECLARATIONS } from "../../shared/panel-pages.js";
import { PANEL_PAGES, createRegistry } from "../registry.js";

describe("createRegistry", () => {
  it("registers the pages this panel can draw, in reading order", () => {
    const registry = createRegistry();

    expect(registry.list().map((page) => page.id)).toEqual([
      "conversation",
      "patterns",
      "context",
      "search",
      "schedule",
      "settings",
    ]);
    expect(PANEL_PAGES.map((page) => page.id)).toEqual([
      "conversation",
      "patterns",
      "context",
      "search",
      "schedule",
    ]);
  });

  it("names the context page the way the shared catalogue does", () => {
    // The id and the title are the page's identity, not this shell's: the
    // picker row and the editor tab read the same catalogue key the shared body
    // does, so the page cannot appear under one name here and another in the
    // desktop frame.
    const registered = createRegistry().get("context");

    expect(registered?.id).toBe(contextPage.id);
    expect(registered?.titleKey).toBe(contextPage.titleKey);
    expect(PAGE_IDS).toContain(contextPage.id);
  });

  it("keeps every declaration and its definition in agreement", () => {
    // The declarations are what the extension host reads, and the definitions are
    // what the webview mounts. A key edited on one side only would title a tab
    // one way and label its picker row another, which no type can catch.
    const definitions = new Map(
      [conversationPage, patternsPage, contextPage, searchPage, schedulePage].map((page) => [
        page.id,
        page,
      ]),
    );

    for (const declaration of PANEL_PAGE_DECLARATIONS) {
      expect(definitions.get(declaration.id)?.titleKey, declaration.id).toBe(declaration.titleKey);
    }
  });

  it("is idempotent: asking twice neither throws nor re-registers", () => {
    const first = createRegistry();
    const second = createRegistry();

    expect(second).toBe(first);
    expect(second.list()).toHaveLength(6);
  });

  it("stays inside the frozen page catalogue", () => {
    expect(unknownPageDefinitions(createRegistry())).toEqual([]);
    expect(PAGE_IDS).toContain("conversation");
    expect(PAGE_IDS).toContain("patterns");
    expect(PAGE_IDS).toContain("search");
    expect(PAGE_IDS).toContain("schedule");
  });

  it("does not offer a page body this build does not have", () => {
    // Registration is a statement about this build, not about the catalogue: a
    // page with no body here would be an entry that draws the placeholder.
    const registry = createRegistry();

    for (const id of ["nav", "tree", "memory", "viewer", "terminal"]) {
      expect(registry.has(id), id).toBe(false);
    }

    expect(registry.has("settings")).toBe(true);
    expect(registry.has("search")).toBe(true);
    expect(registry.has("schedule")).toBe(true);
  });

  it("hands out a registry whose entries the caller cannot reorder", () => {
    const first = createRegistry().list();

    (first as unknown[]).push("not a page");

    // A copy per call: the order the page picker reads is the registry's, not a
    // caller's array.
    expect(createRegistry().list()).toHaveLength(6);
  });
});
