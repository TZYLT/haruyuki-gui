/**
 * Dock registry behaviour: placement and capability rules.
 *
 * The shared registry's own rules (id grammar, duplicates, title and icon) are
 * covered next to that registry; these cases are the dock's additions -- where a
 * page sits, how narrow it may get, and whether this host can offer it at all.
 * No DOM: the registry is React-free so a layout builder and a test can use it
 * without mounting anything.
 */

import { describe, expect, it } from "vitest";

import { registerSamplePages } from "../page/index.js";
import type { PageDefinition, PageRequirement } from "../page/index.js";

import { createDockPageRegistry } from "./registry.js";
import type { DockPlacement } from "./types.js";

/** A component is required by the contract but irrelevant to placement rules. */
function NoopPage() {
  return null;
}

/**
 * Build a valid shared definition, then let the case under test break one field.
 *
 * @param overrides fields the case decides to change
 * @returns the definition to register
 */
function definition(overrides: Partial<PageDefinition> = {}): PageDefinition {
  return {
    id: "demo",
    titleKey: "page.nav.title",
    icon: "file",
    component: NoopPage,
    ...overrides,
  };
}

/** @param entries placement rows @returns the table a dock registry reads */
function table(entries: Record<string, DockPlacement>): ReadonlyMap<string, DockPlacement> {
  return new Map(Object.entries(entries));
}

describe("createDockPageRegistry placement", () => {
  it("places every sample from the frame's one table", () => {
    const registry = createDockPageRegistry();

    registerSamplePages(registry);

    expect(registry.list().map((page) => page.id)).toEqual([
      "nav",
      "conversation",
      "patterns",
      "tree",
    ]);
    expect(registry.get("nav")).toMatchObject({
      zone: "side",
      defaultSide: "left",
      minWidth: 240,
      pinned: true,
    });
    expect(registry.get("conversation")).toMatchObject({
      zone: "main",
      minWidth: 480,
      pinned: false,
    });
    expect(registry.get("tree")).toMatchObject({
      zone: "side",
      defaultSide: "right",
      minWidth: 240,
      pinned: false,
    });
    // The gallery is a main-area sheet like the conversation. Asserted here so a
    // table edit that drops its row fails in this test rather than at a shell's
    // bootstrap, where the message is only "no dock placement".
    expect(registry.get("patterns")).toMatchObject({
      zone: "main",
      minWidth: 480,
      pinned: false,
    });
  });

  it("fills pinned false when the table omits it", () => {
    const registry = createDockPageRegistry({
      placements: table({ demo: { zone: "main", minWidth: 480 } }),
    });

    registry.register(definition());

    expect(registry.get("demo")?.pinned).toBe(false);
  });

  it("refuses a page the placement table does not name", () => {
    const registry = createDockPageRegistry();

    expect(() => registry.register(definition({ id: "orphan" }))).toThrow(
      /page "orphan" has no dock placement/,
    );
    expect(registry.has("orphan")).toBe(false);
  });

  it("accepts a definition the shell already placed itself", () => {
    const registry = createDockPageRegistry();

    registry.register({ ...definition({ id: "terminal" }), zone: "main", minWidth: 480 });

    expect(registry.get("terminal")).toMatchObject({ zone: "main", minWidth: 480, pinned: false });
  });

  it("requires defaultSide on a side page", () => {
    const registry = createDockPageRegistry({
      placements: table({ demo: { zone: "side", minWidth: 240 } }),
    });

    expect(() => registry.register(definition())).toThrow(/must declare defaultSide/);
  });

  it("forbids defaultSide on a main page", () => {
    const registry = createDockPageRegistry({
      placements: table({ demo: { zone: "main", defaultSide: "left", minWidth: 480 } }),
    });

    expect(() => registry.register(definition())).toThrow(/must not declare defaultSide/);
  });

  it("accepts exactly 240 for a side page and rejects 239", () => {
    const registry = createDockPageRegistry({
      placements: table({
        ok: { zone: "side", defaultSide: "left", minWidth: 240 },
        narrow: { zone: "side", defaultSide: "left", minWidth: 239 },
      }),
    });

    registry.register(definition({ id: "ok" }));
    expect(() => registry.register(definition({ id: "narrow" }))).toThrow(/minWidth >= 240/);
  });

  it("accepts exactly 480 for a main page and rejects 479", () => {
    const registry = createDockPageRegistry({
      placements: table({
        ok: { zone: "main", minWidth: 480 },
        narrow: { zone: "main", minWidth: 479 },
      }),
    });

    registry.register(definition({ id: "ok" }));
    expect(() => registry.register(definition({ id: "narrow" }))).toThrow(/minWidth >= 480/);
  });

  it("rejects a zone it does not know", () => {
    const registry = createDockPageRegistry({
      placements: table({
        demo: { zone: "floating", minWidth: 480 } as unknown as DockPlacement,
      }),
    });

    expect(() => registry.register(definition())).toThrow(/needs zone "main" or "side"/);
  });
});

describe("createDockPageRegistry requirements", () => {
  it("does not register a page this build cannot satisfy", () => {
    const registry = createDockPageRegistry();

    registry.register(definition({ id: "term", requires: ["terminal"] }));

    expect(registry.has("term")).toBe(false);
    expect(registry.list()).toEqual([]);
  });

  it("registers a page whose requirements are satisfied", () => {
    const registry = createDockPageRegistry({
      placements: table({ demo: { zone: "main", minWidth: 480 } }),
    });

    registry.register(definition({ requires: ["dock-split"] }));

    expect(registry.has("demo")).toBe(true);
  });

  it("honours a host that declares a capability this build lacks", () => {
    const registry = createDockPageRegistry({
      capabilities: {
        dock: true,
        popout: false,
        floating: false,
        terminal: true,
        fileTree: false,
      },
      placements: table({ term: { zone: "main", minWidth: 480 } }),
    });

    registry.register(definition({ id: "term", requires: ["terminal"] }));

    expect(registry.has("term")).toBe(true);
  });

  it("keeps an unknown requirement loud instead of skipping the page", () => {
    const registry = createDockPageRegistry();

    expect(() =>
      registry.register(
        definition({ id: "odd", requires: ["not-a-capability" as PageRequirement] }),
      ),
    ).toThrow(/unknown requirement "not-a-capability"/);
  });
});
