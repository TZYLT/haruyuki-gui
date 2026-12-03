/**
 * The context body's reading order, and the title it does not draw.
 *
 * The page has one arrangement: the strip and the three figures it measures form
 * one primary group, the sentence about what the total counts and the layer that
 * supplied the ceiling follow as secondary lines, and the estimate marker sits
 * beside the three-part breakdown it qualifies. This file pins that composition
 * and the two facts a host relies on:
 *
 * - the body draws no page title, because the dock tab and the editor tab already
 *   name the page -- a heading here would print the same words twice;
 * - every class the body renders has a rule in the sheet it injects, and no rule
 *   is scoped to an arrangement a host can no longer ask for.
 *
 * The page's data rules -- what a figure means, the four states, the anchor and
 * the keyboard reach -- stay in `context-page.test.tsx`; this file is the
 * arrangement those rules are drawn in.
 */

// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";
import type { PageProps } from "../types.js";

import type { ContextPageInjection, ContextPageView } from "./contract.js";
import { ContextPage } from "./page.js";
import { ContextPageProvider } from "./provider.js";
import { CONTEXT_PAGE_CSS } from "./styles.js";
import {
  CONTEXT_VIEW_FIXTURE,
  CONTEXT_VIEW_FIXTURE_LIMIT,
  CONTEXT_VIEW_FIXTURE_SHARE,
  CONTEXT_VIEW_FIXTURE_TOKENS,
} from "./test-fixtures.js";

/** The page props the frame would pass; `params` is replaced per test. */
const PAGE_PROPS: PageProps = {
  instanceId: "context-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => {},
  setBadge: () => {},
  openPage: () => "id",
  close: () => {},
};

/**
 * The shared reading, with fields a case replaces.
 *
 * @param overrides fields to replace
 * @returns the view
 */
function view(overrides: Partial<ContextPageView> = {}): ContextPageView {
  return { ...CONTEXT_VIEW_FIXTURE, ...overrides };
}

/**
 * Render the page inside its injection boundary.
 *
 * @param injection what the host supplies
 * @returns the render result
 */
function renderPage(injection: ContextPageInjection) {
  return render(
    <LocaleProvider locale="en">
      <ContextPageProvider value={injection}>
        <ContextPage {...PAGE_PROPS} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

/**
 * A ready injection with no compaction entry and no usage section.
 *
 * @param overrides fields to replace
 * @returns the injection
 */
function ready(overrides: Partial<ContextPageInjection> = {}): ContextPageInjection {
  return {
    reading: { status: "ready", view: view() },
    usage: { status: "hidden" },
    compaction: null,
    ...overrides,
  };
}

describe("the context body's reading order", () => {
  it("groups the strip with the three figures it measures", () => {
    renderPage(ready());

    const primary = within(screen.getByTestId("context-share-primary"));

    // One group, in the page's reading order: the meter, then how much, out of
    // what, and how full. The reader takes the four in together rather than
    // scanning a grid of four cells where a qualifier took the fourth slot.
    expect(primary.getByRole("meter", { name: en["page.context.ratio.percentage"] })).toBeTruthy();
    expect(primary.getByText(en["page.context.ratio.used"])).toBeTruthy();
    expect(primary.getByText(en["page.context.ratio.limit"])).toBeTruthy();
    expect(primary.getByText(en["page.context.ratio.percentage"])).toBeTruthy();
    expect(primary.getByText(CONTEXT_VIEW_FIXTURE_TOKENS)).toBeTruthy();
    expect(primary.getByText(CONTEXT_VIEW_FIXTURE_LIMIT)).toBeTruthy();
    // 120 / 400, not the wire's 90.
    expect(primary.getByText(CONTEXT_VIEW_FIXTURE_SHARE)).toBeTruthy();
    // The qualifiers are outside the group: neither is one of the measurements.
    expect(primary.queryByText(en["page.context.ratio.source"])).toBeNull();
    expect(primary.queryByText(en["page.context.ratio.usedNote"])).toBeNull();
    // One line of readings rather than a stretched grid: the cells take their
    // own width, so the three numbers sit next to each other under the strip.
    expect(CONTEXT_PAGE_CSS).toMatch(/\.hz-context__figures--primary \{[^}]*display: flex/);
  });

  it("keeps the ceiling's source as a secondary line rather than a fourth figure", () => {
    renderPage(ready());

    const primary = screen.getByTestId("context-share-primary");
    const source = screen.getByTestId("context-share-source");

    // The line still says which layer supplied the ceiling, and which layer it
    // is; it is simply not drawn as a label/value cell of the same grid.
    expect(source.textContent).toContain(en["page.context.ratio.source"]);
    expect(source.textContent).toContain(en["page.context.source.agent"]);
    expect(source.querySelector("dd")).toBeNull();
    // It follows the primary group, inside the block of qualifiers.
    expect(source.parentElement?.className).toContain("hz-context__secondary");
    expect(primary.nextElementSibling).toBe(source.parentElement);
    // Demoted by type, not removed: the qualifier uses the page's caption step.
    expect(CONTEXT_PAGE_CSS).toMatch(
      /\.hz-context__meta \{[^}]*font-size: var\(--ui-font-size-1\)/,
    );
  });

  it("keeps the estimate marker beside the three-part breakdown it describes", () => {
    renderPage(ready());

    const parts = within(screen.getByTestId("context-parts-section"));

    expect(parts.getByText(en["page.context.ratio.estimated"])).toBeTruthy();
    expect(parts.getByText(en["page.context.ratio.estimatedNote"])).toBeTruthy();
    // The share section states the engine's total; it makes no estimate claim
    // about a figure the sentence does not describe.
    const share = within(screen.getByTestId("context-share"));
    expect(share.queryByText(en["page.context.ratio.estimated"])).toBeNull();
    expect(share.queryByText(en["page.context.ratio.estimatedNote"])).toBeNull();
  });

  it("makes no estimate claim when there is no breakdown to estimate", () => {
    // The report carried no three-part estimate: there is nothing the marker
    // could qualify, so the page states the absence and marks nothing.
    renderPage(ready({ reading: { status: "ready", view: view({ parts: null }) } }));

    expect(screen.getByText(en["page.context.parts.absent"])).toBeTruthy();
    expect(screen.queryByText(en["page.context.ratio.estimated"])).toBeNull();
    expect(screen.queryByText(en["page.context.ratio.estimatedNote"])).toBeNull();
  });
});

describe("the title a native tab already draws", () => {
  it("draws no page title of its own", () => {
    renderPage(ready({ compaction: { open: vi.fn() } }));

    // Both shells mount this page under a tab named from the same catalogue key,
    // so a heading in the body would be the second copy of the same words.
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);
    expect(screen.queryByText(en["page.context.title"])).toBeNull();
    // The page still has its own outline: every section names itself.
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(3);
  });

  it("keeps the title in the definition, where the shell takes the tab's name", () => {
    // The name did not disappear; it moved to the one place a tab reads it.
    expect(en["page.context.title"]).toBe("Context and cost");
  });
});

describe("the four states' shape", () => {
  it("draws the loading skeleton with three figure cells and no title", () => {
    renderPage(ready({ reading: { status: "loading" } }));

    const loading = screen.getByTestId("context-loading");

    expect(loading.querySelectorAll(".hz-context__figure").length).toBe(3);
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);
  });

  it("keeps the host's retry on the error state", async () => {
    const retry = vi.fn();
    const user = userEvent.setup();

    renderPage(ready({ reading: { status: "error", detail: "boom" }, retry }));

    await user.click(screen.getByRole("button", { name: en["page.error.retry"] }));

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("keeps the compaction entry", async () => {
    const open = vi.fn();
    const user = userEvent.setup();

    renderPage(ready({ compaction: { open } }));

    await user.click(screen.getByRole("button", { name: en["page.context.compaction.open"] }));

    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("the body's stylesheet", () => {
  it("styles every class the body renders", () => {
    const { container } = renderPage(
      ready({
        reading: {
          status: "ready",
          view: view({ tokens: null, percentage: null, parts: { system: 1 } }),
        },
        usage: { status: "ready", total: 1, includesPerRun: true },
        compaction: { open: vi.fn() },
      }),
    );

    const rendered = new Set(
      [...container.querySelectorAll<HTMLElement>("[class*='hz-context']")].flatMap((node) =>
        [...node.classList].filter((name) => name.startsWith("hz-context")),
      ),
    );

    expect(rendered.has("hz-context__primary")).toBe(true);
    expect(rendered.has("hz-context__secondary")).toBe(true);
    expect(rendered.has("hz-context__meta")).toBe(true);
    expect(rendered.has("hz-context__figures--primary")).toBe(true);

    for (const className of rendered) {
      expect(CONTEXT_PAGE_CSS).toContain(`.${className}`);
    }
  });

  it("scopes nothing to an arrangement a host can no longer ask for", () => {
    // The composition is the body's only one now, so the rules are plain class
    // selectors: a leftover presentation scope would style a page that cannot
    // exist and hide the rule the one arrangement actually needs.
    expect(CONTEXT_PAGE_CSS).not.toContain("data-presentation");
    expect(CONTEXT_PAGE_CSS).toContain(".hz-context__primary {");
    expect(CONTEXT_PAGE_CSS).toContain(".hz-context__secondary {");
    expect(CONTEXT_PAGE_CSS).toContain(".hz-context__meta {");
    expect(CONTEXT_PAGE_CSS).toContain(".hz-context__figures--primary {");
  });
});
