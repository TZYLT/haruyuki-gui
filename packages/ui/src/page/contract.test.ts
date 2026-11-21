/**
 * The page catalogue.
 *
 * The catalogue is a frozen list, and its value is that two builds agree on what
 * a page id is: an id added to one copy and not the other would make a saved
 * document unopenable in the other shell. These cases hold the list to that
 * promise and keep the frame's forwarded copy from drifting into a second one.
 */

import { describe, expect, it } from "vitest";

import { PAGE_IDS as FRAME_PAGE_IDS } from "../frame/contract.js";

import { PAGE_IDS, unknownPageDefinitions } from "./contract.js";
import { createPageRegistry } from "./registry.js";

/** A definition with only the fields the catalogue cares about. */
const PAGE = {
  id: "vendor-extra",
  titleKey: "page.nav.title",
  icon: "info",
  component: () => null,
} as const;

describe("page catalogue", () => {
  it("is frozen and has no duplicate ids", () => {
    expect(Object.isFrozen(PAGE_IDS)).toBe(true);
    expect(new Set(PAGE_IDS).size).toBe(PAGE_IDS.length);
  });

  it("is the same list the frame forwards", () => {
    expect(FRAME_PAGE_IDS).toBe(PAGE_IDS);
  });

  it("reports an id outside the catalogue", () => {
    const registry = createPageRegistry();

    registry.register({ ...PAGE });

    expect(unknownPageDefinitions(registry)).toEqual(["vendor-extra"]);
  });

  it("reports nothing when every page is in the catalogue", () => {
    const registry = createPageRegistry();

    registry.register({ ...PAGE, id: "nav", titleKey: "page.nav.title" });

    expect(unknownPageDefinitions(registry)).toEqual([]);
  });

  it("sorts what it reports", () => {
    const registry = createPageRegistry();

    registry.register({ ...PAGE, id: "zeta" });
    registry.register({ ...PAGE, id: "alpha" });

    expect(unknownPageDefinitions(registry)).toEqual(["alpha", "zeta"]);
  });
});
