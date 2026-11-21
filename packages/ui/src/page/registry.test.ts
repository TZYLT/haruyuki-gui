/**
 * Registry behaviour and validation.
 *
 * Contract tests, not implementation tests: each case is a rule a page author or
 * a host is allowed to rely on. No DOM, because the registry is deliberately
 * React-free -- it has to be usable from a layout builder and from tests without
 * mounting anything.
 */

import { describe, expect, it } from "vitest";

import { createPageRegistry } from "./registry.js";
import type { PageDefinition, PageRequirement } from "./types.js";

/**
 * A component is required by the contract but irrelevant to every rule tested
 * here, so one no-op stands in for all pages. It takes no props on purpose: a
 * component that ignores its props is the least assumption-laden thing a page
 * can be, and the registry does not inspect it.
 */
function NoopPage() {
  return null;
}

/**
 * Build a valid definition, then let the case under test break one field.
 *
 * The defaults are chosen so a case overrides only what it is about; a failure
 * then points at that field rather than at the fixture.
 *
 * @param overrides fields the case wants to change
 * @returns the definition to register
 */
function definition(overrides: Partial<PageDefinition> = {}): PageDefinition {
  return {
    id: "demo",
    titleKey: "page.error.retry",
    icon: "file",
    component: NoopPage,
    ...overrides,
  };
}

describe("createPageRegistry", () => {
  it("registers a valid page and finds it by id", () => {
    const registry = createPageRegistry();

    registry.register(definition());

    expect(registry.has("demo")).toBe(true);
    expect(registry.get("demo")).toMatchObject({ id: "demo", titleKey: "page.error.retry" });
  });

  it("returns undefined for an unknown id", () => {
    const registry = createPageRegistry();

    expect(registry.get("nope")).toBeUndefined();
    expect(registry.has("nope")).toBe(false);
  });

  it("fills the shared defaults so no reader repeats them", () => {
    const registry = createPageRegistry();

    registry.register(definition());

    expect(registry.get("demo")?.allowMultiple).toBe(true);
    expect(registry.get("demo")?.requires).toEqual([]);
  });

  it("keeps a declared single-instance page single-instance", () => {
    const registry = createPageRegistry();

    registry.register(definition({ allowMultiple: false }));

    expect(registry.get("demo")?.allowMultiple).toBe(false);
  });

  it("freezes the stored entry", () => {
    const registry = createPageRegistry();

    registry.register(definition());

    expect(Object.isFrozen(registry.get("demo"))).toBe(true);
  });

  it("rejects a duplicate id, naming the id", () => {
    const registry = createPageRegistry();
    registry.register(definition());

    expect(() => registry.register(definition())).toThrow(/id "demo" is already registered/);
  });

  it.each([
    ["Demo", "uppercase"],
    ["1demo", "leading digit"],
    ["demo_page", "underscore"],
    ["demo-page", "valid shape"],
  ])("checks the id grammar: %s (%s)", (id, name) => {
    const registry = createPageRegistry();
    const valid = name === "valid shape";

    const register = () => registry.register(definition({ id }));

    if (valid) {
      expect(register).not.toThrow();
    } else {
      expect(register).toThrow(/must match/);
    }
  });

  it("rejects an empty title key", () => {
    const registry = createPageRegistry();

    expect(() => registry.register(definition({ titleKey: "  " as never }))).toThrow(
      /non-empty titleKey/,
    );
  });

  it("rejects an empty icon", () => {
    const registry = createPageRegistry();

    expect(() => registry.register(definition({ icon: " " as never }))).toThrow(/non-empty icon/);
  });

  it("rejects a requirement this build does not know", () => {
    const registry = createPageRegistry();

    expect(() =>
      registry.register(definition({ requires: ["not-a-capability" as PageRequirement] })),
    ).toThrow(/unknown requirement "not-a-capability"/);
  });

  it("accepts every declared requirement", () => {
    const registry = createPageRegistry();

    registry.register(definition({ requires: ["terminal", "file-tree", "dock-split", "popout"] }));

    expect(registry.get("demo")?.requires).toEqual([
      "terminal",
      "file-tree",
      "dock-split",
      "popout",
    ]);
  });

  it("lists pages in registration order", () => {
    const registry = createPageRegistry();

    registry.register(definition({ id: "alpha" }));
    registry.register(definition({ id: "beta" }));
    registry.register(definition({ id: "gamma" }));

    expect(registry.list().map((page) => page.id)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("hands out a copy of the list", () => {
    const registry = createPageRegistry();
    registry.register(definition({ id: "alpha" }));
    registry.register(definition({ id: "beta" }));

    const listed = registry.list() as PageDefinition[];
    listed.reverse();
    listed.pop();

    expect(registry.list().map((page) => page.id)).toEqual(["alpha", "beta"]);
  });
});

describe("createPageRegistry with host hooks", () => {
  /** What a dock-like host adds to the shared definition. */
  type Placement = { readonly zone: "main" | "side"; readonly pinned: boolean };

  it("lets the host fill its own defaults before checking them", () => {
    const seen: boolean[] = [];
    const registry = createPageRegistry<Placement>({
      fill: () => ({ pinned: false }),
      check: (entry) => {
        seen.push(entry.pinned);
      },
    });

    registry.register({ ...definition(), zone: "main" });

    expect(seen).toEqual([false]);
    expect(registry.get("demo")?.pinned).toBe(false);
  });

  it("keeps the host's placement fields on lookup", () => {
    const registry = createPageRegistry<Placement>({ fill: () => ({ pinned: true }) });

    registry.register({ ...definition(), zone: "side" });

    expect(registry.get("demo")).toMatchObject({ zone: "side", pinned: true });
  });

  it("rejects an entry the host cannot place, and stores nothing", () => {
    const registry = createPageRegistry<Placement>({
      fill: () => ({ pinned: false }),
      check: (entry) => {
        if (entry.zone !== "main") throw new Error("page registry: side zone not supported");
      },
    });

    expect(() => registry.register({ ...definition(), zone: "side" })).toThrow(
      /side zone not supported/,
    );
    expect(registry.has("demo")).toBe(false);
  });
});
