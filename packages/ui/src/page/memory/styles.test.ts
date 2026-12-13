// @vitest-environment jsdom
/**
 * The memory page's stylesheet as text.
 *
 * jsdom applies no CSS, so the decisions that only exist in rules -- every
 * reference naming a declared slot, no fallback turning an absent slot into a
 * near-miss, bounded scrolling for collections, and one injected style
 * element -- are asserted against the emitted string and the document.
 */

import { describe, expect, it } from "vitest";

import { ALL_TOKEN_SLOTS } from "../../tokens/index.js";

import { MEMORY_PAGE_CSS, MEMORY_PAGE_STYLE_ELEMENT_ID, ensureMemoryPageStyles } from "./styles.js";

/**
 * Read every `--ui-*` name a stylesheet references.
 *
 * @param css the stylesheet text
 * @returns the referenced names
 */
function referencedTokens(css: string): Set<string> {
  const names = new Set<string>();

  for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
    const name = match[1];

    if (name !== undefined) {
      names.add(name);
    }
  }

  return names;
}

describe("memory page styles", () => {
  it("references only declared slots", () => {
    const declared = new Set<string>(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(MEMORY_PAGE_CSS)) {
      expect(declared.has(name)).toBe(true);
    }
  });

  it("never carries a var() fallback", () => {
    expect(MEMORY_PAGE_CSS).not.toMatch(/var\(\s*--ui-[^)]+,/);
  });

  it("bounds the graph and file list independently without shrinking their contents", () => {
    expect(MEMORY_PAGE_CSS).toMatch(
      /\.hz-memory__file-rows\s*\{[^}]*max-height:[^}]*overflow-y: auto/,
    );
    expect(MEMORY_PAGE_CSS).toMatch(
      /\.hz-memory__graph-viewport\s*\{[^}]*max-height:[^}]*overflow: auto/,
    );
    expect(MEMORY_PAGE_CSS).not.toMatch(/\.hz-memory__graph-drawing\s*\{[^}]*width: 100%/);
  });

  it("stacks the file selector above the file viewer vertically", () => {
    expect(MEMORY_PAGE_CSS).toMatch(
      /\.hz-memory__layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    );
  });

  it("injects one style element and reuses it", () => {
    const first = ensureMemoryPageStyles(document);
    const second = ensureMemoryPageStyles(document);

    expect(first.id).toBe(MEMORY_PAGE_STYLE_ELEMENT_ID);
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${MEMORY_PAGE_STYLE_ELEMENT_ID}`)).toHaveLength(1);
  });
});
