/**
 * Instance identity.
 *
 * The contract's promise is that opening a page that is already open focuses it
 * rather than adding a copy. These cases pin the two definition fields that
 * promise rests on, and that params are read from the panel rather than from a
 * parallel copy the host could forget to update.
 */

import { describe, expect, it, vi } from "vitest";

import type { PageDefinition } from "../page/index.js";

import {
  firstInstanceOf,
  instanceOf,
  pageIdOfPanel,
  pageParamsOf,
  sameInstance,
  type PanelIdentity,
} from "./instance.js";

/** A component is required by the contract but identity never reads it. */
function NoopPage() {
  return null;
}

/** @param overrides fields the case is about @returns a valid definition */
function definition(overrides: Partial<PageDefinition> = {}): PageDefinition {
  return {
    id: "demo",
    titleKey: "page.nav.title",
    icon: "file",
    component: NoopPage,
    ...overrides,
  };
}

/** @param id the panel id @param params its page params @returns a fake panel */
function panel(id: string, params: Record<string, unknown> = {}): PanelIdentity {
  return {
    id,
    params: { pageId: "demo", ...params },
    api: { setActive: vi.fn() },
  };
}

describe("sameInstance", () => {
  it("treats a single-instance page as the same instance whatever its params", () => {
    const page = definition({ allowMultiple: false });

    expect(sameInstance(page, { topic: "a" }, { topic: "b" })).toBe(true);
  });

  it("compares instance keys for a multi-instance page", () => {
    const page = definition({
      allowMultiple: true,
      instanceKey: (params) => (typeof params.topic === "string" ? params.topic : null),
    });

    expect(sameInstance(page, { topic: "a" }, { topic: "a" })).toBe(true);
    expect(sameInstance(page, { topic: "a" }, { topic: "b" })).toBe(false);
  });

  it("treats a null key as naming no instance", () => {
    const page = definition({
      allowMultiple: true,
      instanceKey: () => null,
    });

    expect(sameInstance(page, {}, {})).toBe(false);
  });

  it("never matches a page that declares no identity field", () => {
    expect(sameInstance(definition(), { a: 1 }, { a: 1 })).toBe(false);
  });
});

describe("instanceOf", () => {
  const keyed = definition({
    instanceKey: (params) => (typeof params.topic === "string" ? params.topic : null),
  });

  it("finds the open instance with the same key", () => {
    const first = panel("demo-1", { topic: "a" });
    const second = panel("demo-2", { topic: "b" });

    expect(instanceOf([first, second], keyed, { topic: "b" })).toBe(second);
    expect(instanceOf([first, second], keyed, { topic: "c" })).toBeUndefined();
  });

  it("ignores the tab's routing key when comparing params", () => {
    const open = panel("demo-1", { topic: "a" });

    expect(instanceOf([open], keyed, { topic: "a" })).toBe(open);
  });

  it("answers undefined for a page this build does not know", () => {
    expect(instanceOf([panel("demo-1")], undefined, {})).toBeUndefined();
  });
});

describe("firstInstanceOf", () => {
  it("finds the open instance of a page by id alone", () => {
    const first = panel("demo-1", { topic: "a" });

    expect(firstInstanceOf([first], "demo")).toBe(first);
    expect(firstInstanceOf([first], "other")).toBeUndefined();
  });
});

describe("page params", () => {
  it("removes the routing key and keeps the page's own params", () => {
    expect(pageParamsOf({ pageId: "demo", topic: "a" })).toEqual({ topic: "a" });
  });

  it("tolerates a missing params object", () => {
    expect(pageIdOfPanel({ params: undefined })).toBe("");
    expect(pageParamsOf(undefined)).toEqual({});
  });
});
