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
 * not see. The rendered surface policy is checked in `pages.surface.test.tsx`,
 * which does need a DOM.
 *
 * The source check at the end is here rather than in the render test because it
 * is about what a page file may say, not about what it draws: a page that named
 * a host container or declared its own scrolling would be deciding where it
 * lives, and no rendered assertion could see the difference.
 */

import { describe, expect, it } from "vitest";

import { createPageRegistry } from "../registry.js";

import { registerSamplePages, SAMPLE_PAGES } from "./index.js";

/**
 * The page sources, as text.
 *
 * `import.meta.glob` with `?raw` is the only way to read a source here: this
 * package is the renderer, and the import boundary forbids Node builtins even in
 * a test. A raw import is compile-time only and therefore reads the same file the
 * bundler does, so the scan cannot drift from what ships.
 *
 * Every sample is listed rather than a wildcard, so adding a page is a deliberate
 * edit here and a page cannot opt out of the rules by not being named. The
 * gallery is listed next to the other three samples for that reason.
 */
const PAGE_SOURCES: Record<string, string> = (
  import.meta as ImportMeta & {
    glob: (
      pattern: string[],
      options: { query: string; import: string; eager: true },
    ) => Record<string, string>;
  }
).glob(["./nav.tsx", "./tree.tsx", "./conversation.tsx", "./patterns.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/**
 * Drop comments so a rule about code is not broken by the prose explaining it.
 *
 * The page comments exist to say why a page does *not* own scrolling, so a plain
 * substring search would flag the sentence documenting the rule. Removing both
 * comment forms leaves only the statements the scan is about.
 *
 * @param source TypeScript source text
 * @returns the source with comments removed
 */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

describe("sample pages", () => {
  it("registers every sample into a fresh registry", () => {
    const registry = createPageRegistry();

    registerSamplePages(registry);

    expect(registry.list().map((page) => page.id)).toEqual(SAMPLE_PAGES.map((page) => page.id));
    expect(registry.list()).toHaveLength(SAMPLE_PAGES.length);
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

  it("keeps container names and scroll rules out of the page sources", () => {
    const sources = Object.entries(PAGE_SOURCES);

    // A glob that silently matched nothing would let the scan below pass by
    // iterating an empty list.
    expect(sources).toHaveLength(4);

    for (const [file, source] of sources) {
      const code = withoutComments(source);

      // A page that named its host would be coupled to one shell, and the same
      // page could no longer run in the other.
      expect(code, file).not.toMatch(/\bdockview\b/i);
      expect(code, file).not.toMatch(/\bvscode\b/i);
      // Scrolling is the declared policy's decision. A page that set it itself
      // would fight the surface in one of the two modes.
      expect(code, file).not.toMatch(/\boverflow(?:-[xy])?\s*:/);
    }
  });
});
