/**
 * The pattern gallery.
 *
 * The page exists to be looked at, so the assertions are about the things a
 * screenshot cannot show and a reviewer would otherwise have to trust: that
 * every shown component has a row and every row has the same four cells, that a
 * cell's testid is what a later capture package will look for, that a state a
 * component does not have says so instead of being invented, that the four surface
 * slots are demonstrated under both scroll policies, that the display switches read
 * the value the host gave and ask the host to change it, and that the scroll belongs
 * to the surface rather than to a row.
 *
 * The test ids are asserted as one exact set. That is deliberate: a recorded
 * screenshot and a walkthrough both name these strings, so a rename has to fail here
 * rather than in whichever package reads them next.
 *
 * `Dialog` is the documented exception: it is modal by construction, so an open
 * cell would cover the gallery and a closed one would render nothing. The page
 * shows nine rows, and this file names the tenth component as knowingly absent.
 */

// @vitest-environment jsdom
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { FONT_SCALES, THEME_COMBINATIONS } from "../../tokens/index.js";
import { DisplayPrefsProvider, type DisplayPrefs } from "../display-prefs.js";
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
 * The provider is not optional: the page draws the three display switches, and a
 * page rendered without a host that can own them is the case `useDisplayPrefs`
 * refuses. Mounting through it also lets a test assert what a switch *asked for*
 * without a second host in the way.
 *
 * @param locale the locale to render in
 * @param prefs the display pair the host reports as current
 * @returns the render container and the change spy the provider was given
 */
function mountWithPrefs(
  locale = "en",
  prefs: DisplayPrefs = {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "m",
  },
): { container: HTMLElement; onChange: ReturnType<typeof vi.fn> } {
  const onChange = vi.fn();

  const { container } = render(
    <LocaleProvider locale={locale}>
      <DisplayPrefsProvider {...prefs} onChange={onChange}>
        <PatternsPage {...pageProps()} />
      </DisplayPrefsProvider>
    </LocaleProvider>,
  );

  return { container, onChange };
}

/**
 * Mount the gallery and return only its container.
 *
 * @param locale the locale to render in
 * @returns the render container
 */
function mount(locale = "en"): HTMLElement {
  return mountWithPrefs(locale).container;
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

/**
 * Read one button of an axis switcher by its position.
 *
 * A position rather than a label, because the label is translated and the test that
 * pins the label is the one above it; a helper that looked the button up by text
 * would make every translation change break the behaviour assertions too.
 *
 * @param container the render container
 * @param axis the axis group's test id
 * @param index 1-based position of the button inside the group
 * @returns the button element
 */
function axisButton(container: HTMLElement, axis: string, index: number): HTMLElement {
  const button = container.querySelector<HTMLElement>(
    `[data-testid="${axis}"] button:nth-of-type(${index})`,
  );

  if (button === null) throw new Error(`the ${axis} axis has no button at position ${index}`);

  return button;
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

describe("the four-slot demonstration", () => {
  it("fills all four slots in both scroll policies", () => {
    const container = mount();
    const demos = [
      ["patterns-demo-surface", "surface"],
      ["patterns-demo-page", "page"],
    ] as const;

    for (const [testId, policy] of demos) {
      const frame = container.querySelector(`[data-testid="${testId}"]`);
      const surface = frame?.querySelector(".hz-surface");

      expect(surface, testId).not.toBeNull();
      expect(surface?.getAttribute("data-scroll")).toBe(policy);

      // The four slots, in the order the surface renders them. The body's scroll
      // modifier is asserted by the policy check above, so only the base class of
      // each slot is compared here; a slot the demo stopped filling would drop out
      // of this list rather than render an empty box.
      const slots = [...(surface?.children ?? [])].map((child) => child.classList[0]);

      expect(slots, testId).toEqual([
        "hz-surface__title",
        "hz-surface__toolbar",
        "hz-surface__body",
        "hz-surface__footer",
      ]);
    }
  });

  it("bounds each demo, so a nested surface cannot scroll the page", () => {
    const container = mount();

    for (const testId of ["patterns-demo-surface", "patterns-demo-page"]) {
      const frame = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

      // A surface is `height: 100%`, so the frame is what gives it a height. Without
      // one the nested surface would grow with its content and this page would gain
      // a second scroll axis.
      expect(frame?.style.height).not.toBe("");
      expect(frame?.style.overflow).toBe("");
    }
  });

  it("names each slot once, in the legend a walkthrough points at", () => {
    const container = mount();

    // `patterns-slot-<slot>` marks the four slot rows of the legend, not nodes inside
    // the slots: the title slot takes a string, so the page cannot wrap it.
    const slots = [...container.querySelectorAll("[data-testid^='patterns-slot-']")].map((node) =>
      node.getAttribute("data-testid"),
    );

    expect(slots).toEqual([
      "patterns-slot-title",
      "patterns-slot-toolbar",
      "patterns-slot-body",
      "patterns-slot-footer",
    ]);
  });

  it("says which layer scrolls in each policy", () => {
    const container = mount();

    expect(
      container.querySelector("[data-testid='patterns-demo-surface'] .hz-surface__title")
        ?.textContent,
    ).toBe("Surface scrolls");
    expect(
      container.querySelector("[data-testid='patterns-demo-page'] .hz-surface__title")?.textContent,
    ).toBe("Page scrolls");
  });
});

describe("the display switches", () => {
  it("shows the value the host reports as current", () => {
    const container = mountWithPrefs("en", {
      theme: { mode: "dark", contrast: "high" },
      fontScale: "l",
    }).container;

    /** @param axis the axis test id @returns the labels of the pressed buttons */
    const pressed = (axis: string): string[] =>
      [...container.querySelectorAll(`[data-testid="${axis}"] button[aria-pressed='true']`)].map(
        (button) => button.textContent ?? "",
      );

    expect(pressed("patterns-axis-theme")).toEqual(["Dark"]);
    expect(pressed("patterns-axis-contrast")).toEqual(["High"]);
    expect(pressed("patterns-axis-font-scale")).toEqual(["Large"]);
  });

  it("offers exactly the values the token layer defines", () => {
    const container = mount();

    /** @param axis the axis test id @returns the labels of its buttons */
    const labels = (axis: string): string[] =>
      [...container.querySelectorAll(`[data-testid="${axis}"] button`)].map(
        (button) => button.textContent ?? "",
      );

    // The counts come from the token layer, so a fifth combination or a fourth
    // density makes this fail instead of leaving the control offering less than the
    // token layer can paint.
    expect(labels("patterns-axis-theme")).toEqual(["Light", "Dark"]);
    expect(labels("patterns-axis-theme")).toHaveLength(
      new Set(THEME_COMBINATIONS.map((combination) => combination.mode)).size,
    );
    expect(labels("patterns-axis-contrast")).toEqual(["Normal", "High"]);
    expect(labels("patterns-axis-contrast")).toHaveLength(
      new Set(THEME_COMBINATIONS.map((combination) => combination.contrast)).size,
    );
    expect(labels("patterns-axis-font-scale")).toEqual(["Small", "Medium", "Large"]);
    expect(labels("patterns-axis-font-scale")).toHaveLength(FONT_SCALES.length);
  });

  it("asks the host for a theme change with the density left alone", () => {
    const { container, onChange } = mountWithPrefs();

    fireEvent.click(axisButton(container, "patterns-axis-theme", 2));

    expect(onChange).toHaveBeenCalledWith({
      theme: { mode: "dark", contrast: "normal" },
      fontScale: "m",
    });
  });

  it("asks the host for a contrast change with the mode left alone", () => {
    const { container, onChange } = mountWithPrefs();

    fireEvent.click(axisButton(container, "patterns-axis-contrast", 2));

    expect(onChange).toHaveBeenCalledWith({
      theme: { mode: "light", contrast: "high" },
      fontScale: "m",
    });
  });

  it("asks the host for a density change with the theme left alone", () => {
    const { container, onChange } = mountWithPrefs();

    fireEvent.click(axisButton(container, "patterns-axis-font-scale", 3));

    expect(onChange).toHaveBeenCalledWith({
      theme: { mode: "light", contrast: "normal" },
      fontScale: "l",
    });
  });

  it("is controlled: the page shows the host's value, not what a switch asked for", () => {
    const { container } = mountWithPrefs();

    fireEvent.click(axisButton(container, "patterns-axis-theme", 2));

    const pressed = [
      ...container.querySelectorAll(
        "[data-testid='patterns-axis-theme'] button[aria-pressed='true']",
      ),
    ].map((button) => button.textContent);

    expect(pressed).toEqual(["Light"]);
  });

  it("translates the axis names", () => {
    const container = mount("zh-CN");

    expect(
      container.querySelector("[data-testid='patterns-axis-theme']")?.getAttribute("aria-label"),
    ).toBe("主题");
    expect(
      container
        .querySelector("[data-testid='patterns-axis-font-scale']")
        ?.getAttribute("aria-label"),
    ).toBe("文字大小");
  });
});

describe("the recorded test ids", () => {
  /** Every id the page is contracted to render, in one list. */
  function expectedIds(): string[] {
    const ids: string[] = [];

    for (const component of COMPONENTS) {
      ids.push(`patterns-row-${component}`);

      for (const state of STATES) ids.push(cellId(component, state));
    }

    return [
      ...ids,
      "patterns-section-components",
      "patterns-section-states",
      "patterns-section-slots",
      "patterns-shared-empty",
      "patterns-shared-loading",
      "patterns-shared-error",
      "patterns-slot-title",
      "patterns-slot-toolbar",
      "patterns-slot-body",
      "patterns-slot-footer",
      "patterns-demo-surface",
      "patterns-demo-page",
      "patterns-axis-theme",
      "patterns-axis-contrast",
      "patterns-axis-font-scale",
    ];
  }

  it("is exactly the contracted set, so a rename is red here", () => {
    const container = mount();
    const actual = [...container.querySelectorAll("[data-testid]")].map((node) =>
      node.getAttribute("data-testid"),
    );

    // Sorted equality both ways: a missing id and an invented one are both failures,
    // and the duplicate check below is what stops two nodes sharing one id.
    expect([...actual].sort()).toEqual([...expectedIds()].sort());
    expect(new Set(actual).size).toBe(actual.length);
  });
});

describe("gallery surface", () => {
  it("scrolls the page's own body, and only that one", () => {
    const container = mount();
    const surfaces = [...container.querySelectorAll(".hz-surface")];

    // Three surfaces: the page's own, then the two demonstrations nested inside it.
    // The page's scroll axis is its own body; the demos are bounded by their frames,
    // so a demo scrolling its content cannot scroll the page as well.
    expect(surfaces).toHaveLength(3);

    const [page, ...demos] = surfaces;

    expect(page?.getAttribute("data-scroll")).toBe("surface");
    expect(page?.parentElement?.closest(".hz-surface")).toBeNull();
    expect(demos.map((demo) => demo.getAttribute("data-scroll"))).toEqual(["surface", "page"]);

    for (const demo of demos) {
      expect(demo.closest(".hz-surface")).not.toBeNull();
      expect(demo.parentElement?.getAttribute("data-testid")).toMatch(/^patterns-demo-/);
    }

    // The page's body is the element that scrolls it, and the demos live inside it.
    const pageBody = page?.querySelector(":scope > .hz-surface__body");

    expect(pageBody?.classList.contains("hz-surface__body--scroll")).toBe(true);
    expect(pageBody?.querySelectorAll(".hz-surface")).toHaveLength(2);

    // No row, cell or shared block carries its own overflow: the scroll belongs to
    // the surface. Only the gallery's own nodes are inspected -- a library control
    // may clip its own internal input, and that is not a scroll policy.
    const scrolling = [
      ...container.querySelectorAll<HTMLElement>("[data-testid^='patterns-']"),
    ].filter((node) => (node.getAttribute("style") ?? "").includes("overflow"));

    expect(scrolling).toEqual([]);
  });
});
