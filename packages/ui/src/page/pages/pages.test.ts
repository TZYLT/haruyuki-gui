/**
 * The sample pages, checked against the shared registry.
 *
 * These are the definitions every shell mounts first, so the thing worth
 * asserting is that the shared registry accepts them at all: a sample with a bad
 * id, an empty title key or a bad icon would fail at bootstrap, and the failure
 * belongs in a test rather than in an empty window.
 *
 * Placement is deliberately absent from the assertions. A sample names only the
 * shared definition; where it sits is the dock's table, which the frame tests
 * cover. A sample that grew a `zone` field would be a page deciding its own
 * container, and this file would stop being about the page contract.
 *
 * No DOM: mounting the components would test the placeholder copy, not the
 * contract. The registry is the part that can be wrong in a way the compiler does
 * not see.
 */

import { describe, expect, it } from "vitest";

import { createPageRegistry } from "../registry.js";

import { registerSamplePages, SAMPLE_PAGES } from "./index.js";

describe("sample pages", () => {
  it("registers every sample into a fresh registry", () => {
    const registry = createPageRegistry();

    registerSamplePages(registry);

    expect(registry.list().map((page) => page.id)).toEqual(SAMPLE_PAGES.map((page) => page.id));
    expect(registry.list()).toHaveLength(3);
  });

  it("declares no host placement on any sample", () => {
    for (const page of SAMPLE_PAGES) {
      expect(page).not.toHaveProperty("zone");
      expect(page).not.toHaveProperty("defaultSide");
      expect(page).not.toHaveProperty("minWidth");
      expect(page).not.toHaveProperty("pinned");
    }
  });

  it("keeps the navigation rail single-instance", () => {
    const registry = createPageRegistry();
    registerSamplePages(registry);

    expect(registry.get("nav")?.allowMultiple).toBe(false);
  });

  it("lets the conversation open more than once", () => {
    const registry = createPageRegistry();
    registerSamplePages(registry);

    expect(registry.get("conversation")?.allowMultiple).toBe(true);
  });
});
