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
import { PAGE_IDS, unknownPageDefinitions } from "@haruyuki/ui";

import { PANEL_PAGES, createRegistry } from "../registry.js";

describe("createRegistry", () => {
  it("registers the pages this panel can draw, in reading order", () => {
    const registry = createRegistry();

    expect(registry.list().map((page) => page.id)).toEqual([
      "conversation",
      "patterns",
      "settings",
    ]);
    expect(PANEL_PAGES.map((page) => page.id)).toEqual(["conversation", "patterns"]);
  });

  it("is idempotent: asking twice neither throws nor re-registers", () => {
    const first = createRegistry();
    const second = createRegistry();

    expect(second).toBe(first);
    expect(second.list()).toHaveLength(3);
  });

  it("stays inside the frozen page catalogue", () => {
    expect(unknownPageDefinitions(createRegistry())).toEqual([]);
    expect(PAGE_IDS).toContain("conversation");
    expect(PAGE_IDS).toContain("patterns");
  });

  it("does not offer a page body this build does not have", () => {
    // Registration is a statement about this build, not about the catalogue: a
    // page with no body here would be an entry that draws the placeholder.
    const registry = createRegistry();

    for (const id of ["nav", "tree", "memory", "viewer", "terminal"]) {
      expect(registry.has(id), id).toBe(false);
    }

    expect(registry.has("settings")).toBe(true);
  });

  it("hands out a registry whose entries the caller cannot reorder", () => {
    const first = createRegistry().list();

    (first as unknown[]).push("not a page");

    // A copy per call: the order the page picker reads is the registry's, not a
    // caller's array.
    expect(createRegistry().list()).toHaveLength(3);
  });
});
