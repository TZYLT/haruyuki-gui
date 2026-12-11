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
 * registered without a body would be an id that draws nothing. The declarations
 * are the extension host's list and this map is the webview's, so a case below
 * compares them instead of trusting that editing one side edited the other.
 */

import { describe, expect, it } from "vitest";
import {
  concurrencyPage,
  contextPage,
  conversationPage,
  dreamPage,
  memoryPage,
  PAGE_IDS,
  patternsPage,
  schedulePage,
  searchPage,
  topicsPage,
  unknownPageDefinitions,
} from "@haruyuki/ui";

import { PAGE_ONLY_RESTORE_IDS } from "../../shared/panel-restore-state.js";
import { PANEL_PAGE_DECLARATIONS } from "../../shared/panel-pages.js";
import { PANEL_PAGES, createRegistry } from "../registry.js";

/** The ids this build registers unconditionally, in registration order. */
const DRAWABLE_IDS = [
  "conversation",
  "patterns",
  "context",
  "search",
  "schedule",
  "memory",
  "topics",
  "dream",
  "concurrency",
] as const;

describe("createRegistry", () => {
  it("registers the pages this panel can draw, in reading order", () => {
    const registry = createRegistry();

    expect(registry.list().map((page) => page.id)).toEqual([...DRAWABLE_IDS, "settings"]);
    expect(PANEL_PAGES.map((page) => page.id)).toEqual([...DRAWABLE_IDS]);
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
    for (const declaration of PANEL_PAGE_DECLARATIONS) {
      const definition = PANEL_PAGES.find((page) => page.id === declaration.id);

      expect(definition?.titleKey, declaration.id).toBe(declaration.titleKey);
    }
  });

  it("registers every page a restore may bring back", () => {
    // A whitelist entry the registry does not mount would restore a tab whose
    // body is missing, which reads as a blank page rather than as a refusal. The
    // two lists are therefore compared, not assumed to agree.
    const registry = createRegistry();

    for (const pageId of PAGE_ONLY_RESTORE_IDS) {
      expect(registry.has(pageId), pageId).toBe(true);
    }
  });

  it("is idempotent: asking twice neither throws nor re-registers", () => {
    const first = createRegistry();
    const second = createRegistry();

    expect(second).toBe(first);
    expect(second.list()).toHaveLength(10);
  });

  it("mounts the search page through the panel's own container", () => {
    // The shared definition draws a search body with no transport, which is the
    // honest page for a build that has none. This panel has one, so the registry
    // must hand out the wrapper that reads and writes the panel channel while
    // keeping the shared id, title and instance rule.
    const registered = createRegistry().get("search");

    expect(registered?.id).toBe(searchPage.id);
    expect(registered?.titleKey).toBe(searchPage.titleKey);
    expect(registered?.component).not.toBe(searchPage.component);
  });

  it("mounts the memory page through the panel's own container", () => {
    // The shared definition draws the memory body with a disconnected link and
    // no verbs, which is the honest page for a build that cannot read a folder.
    // This panel can, so the registry must hand out the wrapper that supplies the
    // host's scope and the three reads while keeping the shared id, title and
    // single-instance rule.
    const registered = createRegistry().get("memory");

    expect(registered?.id).toBe(memoryPage.id);
    expect(registered?.titleKey).toBe(memoryPage.titleKey);
    expect(registered?.allowMultiple).toBe(memoryPage.allowMultiple);
    expect(registered?.component).not.toBe(memoryPage.component);
  });

  it("mounts the topics page through the panel's own container", () => {
    // The shared definition draws the topic body with no source of its own, which
    // is the honest page for a build that cannot read one. This panel can, so the
    // registry must hand out the wrapper that asks the panel channel for the
    // conversation's topics while keeping the shared id, title and
    // single-instance rule.
    const registered = createRegistry().get("topics");

    expect(registered?.id).toBe(topicsPage.id);
    expect(registered?.titleKey).toBe(topicsPage.titleKey);
    expect(registered?.allowMultiple).toBe(topicsPage.allowMultiple);
    expect(registered?.component).not.toBe(topicsPage.component);
  });

  it("mounts the concurrent-work page through the panel's own container", () => {
    // The shared definition mounts the body with an injection it is handed and
    // none is supplied, which would draw the catalogue's "nothing to read" state
    // over the page whose purpose is the conversation's queue and its runs. This
    // panel supplies the channel, so the registry must hand out the wrapper while
    // keeping the shared id and title. The instance rule is the registry's own
    // default here: the shared definition states none, and a wrapper may not
    // invent one.
    const registered = createRegistry().get("concurrency");

    expect(registered?.id).toBe(concurrencyPage.id);
    expect(registered?.titleKey).toBe(concurrencyPage.titleKey);
    expect(registered?.allowMultiple).toBe(true);
    expect(registered?.component).not.toBe(concurrencyPage.component);
  });

  it("stays inside the frozen page catalogue", () => {
    expect(unknownPageDefinitions(createRegistry())).toEqual([]);

    for (const page of PANEL_PAGE_DECLARATIONS) {
      expect(PAGE_IDS, page.id).toContain(page.id);
    }
  });

  it("does not offer a page body this build does not have", () => {
    // Registration is a statement about this build, not about the catalogue: a
    // page with no body here would be an entry that draws the placeholder. The
    // ids below are catalogue ids this shell still has no body for, and an id
    // outside the catalogue is never registered at all.
    const registry = createRegistry();

    for (const id of ["nav", "tree", "viewer", "terminal", "not-a-page"]) {
      expect(registry.has(id), id).toBe(false);
    }

    for (const id of DRAWABLE_IDS) {
      expect(registry.has(id), id).toBe(true);
    }

    expect(registry.get("memory")?.id).toBe(memoryPage.id);
    expect(registry.get("topics")?.id).toBe(topicsPage.id);
    expect(registry.get("dream")?.id).toBe(dreamPage.id);
    expect(registry.get("search")?.id).toBe(searchPage.id);
    expect(registry.get("schedule")?.id).toBe(schedulePage.id);
    expect(registry.get("concurrency")?.id).toBe(concurrencyPage.id);
  });

  it("hands out a registry whose entries the caller cannot reorder", () => {
    const first = createRegistry().list();

    (first as unknown[]).push("not a page");

    // A copy per call: the order the page picker reads is the registry's, not a
    // caller's array.
    expect(createRegistry().list()).toHaveLength(10);
  });
});
