/**
 * Layout tests for the search body: one scroll axis, and long content that
 * wraps instead of widening.
 *
 * jsdom applies no layout, so these tests cannot measure a scrollbar. They
 * assert the two things that decide it before any pixel is laid out: the page
 * surface is the only element allowed to scroll (the markup carries no second
 * scroll container, and the search sheet declares no `overflow`), and every
 * field a reader reads wraps instead of keeping its intrinsic width. That is
 * the structural half of "a narrow window must not grow a second scrollbar";
 * the visual half is unverified here and needs a browser.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SearchPageBody } from "./search-page.js";
import { SEARCH_CSS } from "./styles.js";
import { fakeTranslate, hit } from "./test-fixtures.js";
import type { SearchPageState } from "./types.js";

/**
 * Render a results page with a long, unbroken snippet.
 *
 * @param snippet the snippet to draw
 * @returns the render result
 */
function drawResults(snippet: string) {
  const state: SearchPageState = {
    kind: "results",
    reading: {
      hits: [
        hit({ messageId: "message-1", snippet, createdAt: "2026-01-01T00:00:00Z" }),
        hit({ messageId: "message-2", snippet: `${snippet}-two` }),
      ],
      // One filtered hit, so the notes region is part of the tree under test.
      hidden: 1,
      unattributed: 0,
    },
  };

  return render(<SearchPageBody t={fakeTranslate} state={state} onSearch={vi.fn()} />);
}

/** The elements the search body draws that could become a scroller. */
const FLEX_BOXES = [
  ".hz-search",
  ".hz-search__form",
  ".hz-search__field",
  ".hz-search__dates",
  ".hz-search__date",
  ".hz-search__results",
  ".hz-search__agent",
  ".hz-search__conversation",
  ".hz-search__hits",
  ".hz-search__hit",
  ".hz-search__notes",
] as const;

describe("single scroll axis", () => {
  it("leaves the surface as the only scroll container in the tree", () => {
    const { container } = drawResults("a matching passage");

    expect(container.querySelectorAll(".hz-surface__body--scroll")).toHaveLength(1);
    expect(container.querySelector(".hz-surface")?.getAttribute("data-scroll")).toBe("surface");
  });

  it("puts no overflow on any box the search body draws", () => {
    const { container } = drawResults("a matching passage");

    for (const selector of FLEX_BOXES) {
      const element = container.querySelector<HTMLElement>(selector);

      expect(element, selector).not.toBeNull();
      expect(element?.style.overflow, selector).toBe("");
      expect(element?.style.overflowX, selector).toBe("");
      expect(element?.style.overflowY, selector).toBe("");
    }

    // A descendant with a max-height and its own overflow would be just as much
    // of a second scrollbar, so the whole body is checked, not only the known
    // class names.
    for (const element of container.querySelectorAll<HTMLElement>(".hz-search *")) {
      expect(element.style.overflow, element.className).toBe("");
      expect(element.style.overflowX, element.className).toBe("");
      expect(element.style.overflowY, element.className).toBe("");
    }
  });

  it("declares no second scroll container in its stylesheet", () => {
    expect(SEARCH_CSS).not.toMatch(/overflow(?:-[xy])?\s*:/);
    expect(SEARCH_CSS).not.toMatch(/max-height\s*:/);
  });

  it("keeps the conditions block inside the single scroll axis too", () => {
    // The block only appears beside an empty or failed answer, so it is proven
    // from the sheet rather than from a results tree.
    expect(SEARCH_CSS).toMatch(/\.hz-search__conditions\s*\{[^}]*min-width:\s*var\(--ui-space-0\)/);
    expect(SEARCH_CSS).not.toMatch(/\.hz-search__conditions\s*\{[^}]*overflow/);
    expect(SEARCH_CSS).not.toMatch(/\.hz-search__conditions\s*\{[^}]*max-height/);
  });
});

describe("narrow window and long results", () => {
  it("wraps long text instead of clipping or scrolling sideways", () => {
    const long = "unbroken".repeat(2000);
    const { container } = drawResults(long);
    const snippets = container.querySelectorAll(".hz-search__snippet");

    expect(snippets).toHaveLength(2);
    // Nothing is truncated: the engine's own words are the row.
    expect(snippets[0]?.textContent).toBe(long);
    expect(SEARCH_CSS).toMatch(/overflow-wrap:\s*anywhere/);
    expect(SEARCH_CSS).toMatch(/white-space:\s*pre-wrap/);
    expect(SEARCH_CSS).not.toMatch(/text-overflow\s*:/);
    expect(SEARCH_CSS).not.toMatch(/text-overflow:\s*ellipsis/);
  });

  it("lets the form and its field shrink inside a narrow window", () => {
    // The wrapper is a 320-pixel window; jsdom does not lay it out, but the
    // rules that keep the row from growing wider are asserted directly.
    render(
      <div style={{ width: 320 }}>
        <SearchPageBody t={fakeTranslate} state={{ kind: "idle" }} onSearch={vi.fn()} />
      </div>,
    );

    expect(screen.getByRole("searchbox", { name: "Search messages" })).toBeDefined();
    expect(SEARCH_CSS).toMatch(/\.hz-search__form\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(SEARCH_CSS).toMatch(/\.hz-search__field\s*\{[^}]*min-width:\s*var\(--ui-space-0\)/);
    expect(SEARCH_CSS).toMatch(/\.hz-search\s*\{[^}]*min-width:\s*var\(--ui-space-0\)/);
    expect(SEARCH_CSS).toMatch(/\.hz-search__snippet\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});

describe("results focus", () => {
  it("draws a visible focus ring on the focusable results region", () => {
    drawResults("a matching passage");

    expect(SEARCH_CSS).toMatch(/\.hz-search__results:focus-visible\s*\{[^}]*outline:/);
    expect(SEARCH_CSS).toMatch(/\.hz-search__results:focus-visible\s*\{[^}]*outline-offset:/);
  });
});
