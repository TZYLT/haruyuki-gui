/**
 * The pattern gallery.
 *
 * The page exists to be looked at, so the assertions are about the things a
 * screenshot cannot show and a reviewer would otherwise have to trust: that
 * every shown component has a row and every row has the same four cells, that a
 * cell's testid is what a later capture package will look for, that a state a
 * component does not have says so instead of being invented, and that the scroll
 * belongs to the surface rather than to a row.
 *
 * `Dialog` is the documented exception: it is modal by construction, so an open
 * cell would cover the gallery and a closed one would render nothing. The page
 * shows nine rows, and this file names the tenth component as knowingly absent.
 */

// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { PAGE_IDS, unknownPageDefinitions } from "../contract.js";
import { createPageRegistry } from "../registry.js";
import type { PageProps } from "../types.js";

import { registerSamplePages, SAMPLE_PAGES } from "./index.js";
import { PatternsPage, patternsPage } from "./patterns.js";

/** The rows the gallery shows, in render order, with `Dialog` left out. */
const COMPONENTS = [
  "alert",
  "button",
  "empty-state",
  "error-state",
  "input",
  "select",
  "skeleton",
  "switch",
  "tag",
] as const;

/** The four columns, in the order the page renders them. */
const STATES = ["empty", "loading", "success", "error"] as const;

/**
 * The cells whose component has no such state.
 *
 * Written out rather than derived from the page, because this list *is* the
 * claim being checked: a cell that silently stops being absent, or a state that
 * gets added to a component that cannot have it, has to show up as a failing
 * expectation here.
 */
const NOT_APPLICABLE = [
  "empty-state-loading",
  "empty-state-success",
  "empty-state-error",
  "error-state-empty",
  "error-state-loading",
  "error-state-success",
  "skeleton-empty",
  "skeleton-success",
  "skeleton-error",
  "switch-error",
  "tag-loading",
] as const;

/**
 * Build the props the host would pass.
 *
 * @returns the eight fields of the page contract
 */
function pageProps(): PageProps {
  return {
    instanceId: "patterns",
    params: {},
    active: true,
    visible: true,
    setTitle: vi.fn(),
    setBadge: vi.fn(),
    openPage: () => "next",
    close: vi.fn(),
  };
}

/**
 * Mount the gallery the way a host does.
 *
 * @param locale the locale to render in
 * @returns the render container
 */
function mount(locale = "en"): HTMLElement {
  const { container } = render(
    <LocaleProvider locale={locale}>
      <PatternsPage {...pageProps()} />
    </LocaleProvider>,
  );

  return container;
}

/**
 * Read one cell's testid.
 *
 * @param component the row id
 * @param state the column
 * @returns the testid a capture package would query for
 */
function cellId(component: string, state: string): string {
  return `patterns-${component}-${state}`;
}

describe("patterns page registration", () => {
  it("is a single-instance page in the frozen catalogue", () => {
    expect(patternsPage.id).toBe("patterns");
    expect(patternsPage.titleKey).toBe("page.patterns.title");
    expect(patternsPage.icon).toBe("file");
    // A reference sheet is useful once; a second copy only doubles the cost of
    // every screenshot comparison.
    expect(patternsPage.allowMultiple).toBe(false);
    expect(PAGE_IDS).toContain("patterns");
  });

  it("registers with the samples and keeps the sample set inside the catalogue", () => {
    const registry = createPageRegistry();

    registerSamplePages(registry);

    expect(registry.get("patterns")?.id).toBe("patterns");
    // A sample outside the catalogue would be a page one shell can open and the
    // other shell cannot name; the catalogue is what both builds agree on.
    expect(unknownPageDefinitions(registry)).toEqual([]);
    expect(SAMPLE_PAGES.map((page) => page.id)).toEqual([
      "nav",
      "conversation",
      "patterns",
      "tree",
    ]);
  });
});

describe("gallery content", () => {
  it("renders one row per shown component", () => {
    const container = mount();
    const rows = [...container.querySelectorAll("tbody tr")];

    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual(
      COMPONENTS.map((component) => `patterns-row-${component}`),
    );
  });

  it("gives every row four cells in the reading order of the states", () => {
    const container = mount();

    for (const component of COMPONENTS) {
      const row = container.querySelector(`[data-testid="patterns-row-${component}"]`);

      expect(row).not.toBeNull();
      expect(
        [...(row?.querySelectorAll("td") ?? [])].map((cell) => cell.getAttribute("data-testid")),
      ).toEqual(STATES.map((state) => cellId(component, state)));
    }
  });

  it("labels every component and every state", () => {
    const container = mount();
    const headers = [...container.querySelectorAll("thead th")].map((header) => header.textContent);
    const rowHeaders = [...container.querySelectorAll("tbody th[scope='row']")].map(
      (header) => header.textContent,
    );

    expect(headers).toEqual(["", "Empty", "Loading", "Success", "Error"]);
    expect(rowHeaders).toEqual([
      "Alert",
      "Button",
      "EmptyState",
      "ErrorState",
      "Input",
      "Select",
      "Skeleton",
      "Switch",
      "Tag",
    ]);
  });

  it("marks a state the component does not have instead of inventing one", () => {
    const container = mount();
    const absent = [...container.querySelectorAll("td[data-applicable='false']")].map((cell) =>
      cell.getAttribute("data-testid"),
    );

    expect(absent.sort()).toEqual(NOT_APPLICABLE.map((suffix) => `patterns-${suffix}`).sort());

    for (const suffix of NOT_APPLICABLE) {
      expect(container.querySelector(`[data-testid="patterns-${suffix}"]`)?.textContent).toBe(
        "Not applicable",
      );
    }
  });

  it("shows the three page-level states as blocks", () => {
    const container = mount();

    expect(container.querySelector("[data-testid='patterns-shared-empty']")).not.toBeNull();
    expect(container.querySelector("[data-testid='patterns-shared-loading']")).not.toBeNull();
    expect(container.querySelector("[data-testid='patterns-shared-error']")).not.toBeNull();
    // There is no fourth block: the component layer ships no permission-denied
    // state, and composing one here would present a pattern the library does not
    // actually provide.
    expect(container.querySelectorAll("[data-testid^='patterns-shared-']")).toHaveLength(3);
  });

  it("translates the column labels", () => {
    const container = mount("zh-CN");
    const headers = [...container.querySelectorAll("thead th")].map((header) => header.textContent);

    expect(headers).toEqual(["", "空", "加载中", "成功", "错误"]);
  });
});

describe("gallery surface", () => {
  it("scrolls the surface rather than a row", () => {
    const container = mount();
    const surfaces = container.querySelectorAll(".hz-surface");

    // One surface: a second would be a second scroll container, and the four
    // cells of a row would no longer align with each other.
    expect(surfaces).toHaveLength(1);
    expect(surfaces[0]?.getAttribute("data-scroll")).toBe("surface");
    expect(container.querySelectorAll(".hz-surface__body--scroll")).toHaveLength(1);

    // No row, cell or shared block carries its own overflow: the scroll belongs
    // to the surface. Only the gallery's own nodes are inspected -- a library
    // control may clip its own internal input, and that is not a scroll policy.
    const scrolling = [
      ...container.querySelectorAll<HTMLElement>("[data-testid^='patterns-']"),
    ].filter((node) => (node.getAttribute("style") ?? "").includes("overflow"));

    expect(scrolling).toEqual([]);
  });
});
