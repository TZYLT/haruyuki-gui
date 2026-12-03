/**
 * The context page's grouped presentation, and the classic default it must leave
 * alone.
 *
 * `classic` is what a host that names no presentation gets: the shared layout,
 * with the source in the same figure grid as the three readings, the estimate
 * marker beside the figures, and a four-cell skeleton. `grouped` is the opt-in
 * layout: the strip and its three figures are one group, the source is a
 * secondary line, the estimate marker sits beside the breakdown it qualifies,
 * and the skeleton has three cells.
 *
 * The page's own baseline -- what the figures mean, the four states, the anchor,
 * the keyboard reach -- stays in `context-page.test.tsx`, on the classic default.
 * This file is the grouped case and the two guards the split needs: the default
 * still renders classic, and both arrangements draw the same readings.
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
 * A full view, as the engine reports one.
 *
 * The same fixture the page's own tests use: the parts sum to 23,163 while the
 * total says 30,000, and the view's `percentage` says 90 while `tokens / limit`
 * says 3. A view whose three readings agreed would pass under every wrong
 * implementation.
 *
 * @param overrides fields to replace
 * @returns the view
 */
function view(overrides: Partial<ContextPageView> = {}): ContextPageView {
  return {
    tokens: 30000,
    limit: 1000000,
    source: "agent-config",
    percentage: 90,
    parts: { system: 703, tools: 22400, messages: 60 },
    estimated: true,
    ...overrides,
  };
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

/**
 * The page root, reached through the section every ready state draws.
 *
 * @returns the element carrying the presentation attribute
 */
function rootOf(): HTMLElement | null {
  return screen.getByTestId("context-share").closest<HTMLElement>(".hz-context");
}

describe("the grouped presentation", () => {
  it("groups the strip with the three figures it measures", () => {
    renderPage(ready({ presentation: "grouped" }));

    // The host's choice is stated on the page root, so a test (or a stylesheet)
    // can reach the arrangement the body was drawn in.
    expect(rootOf()?.getAttribute("data-presentation")).toBe("grouped");

    const primary = within(screen.getByTestId("context-share-primary"));

    // One group, in the page's reading order: the meter, then how much, out of
    // what, and how full. The reader takes the four in together rather than
    // scanning a grid of four cells where a qualifier took the fourth slot.
    expect(primary.getByRole("meter", { name: en["page.context.ratio.percentage"] })).toBeTruthy();
    expect(primary.getByText(en["page.context.ratio.used"])).toBeTruthy();
    expect(primary.getByText(en["page.context.ratio.limit"])).toBeTruthy();
    expect(primary.getByText(en["page.context.ratio.percentage"])).toBeTruthy();
    expect(primary.getByText("30,000 tokens")).toBeTruthy();
    expect(primary.getByText("1,000,000 tokens")).toBeTruthy();
    expect(primary.getByText("3%")).toBeTruthy();
    // The qualifiers are outside the group: neither is one of the measurements.
    expect(primary.queryByText(en["page.context.ratio.source"])).toBeNull();
    expect(primary.queryByText(en["page.context.ratio.usedNote"])).toBeNull();
    // One line of readings rather than a stretched grid: the cells take their
    // own width, so the three numbers sit next to each other under the strip.
    expect(CONTEXT_PAGE_CSS).toMatch(
      /\[data-presentation="grouped"\] \.hz-context__figures--primary \{[^}]*display: flex/,
    );
  });

  it("keeps the ceiling's source as a secondary line rather than a fourth figure", () => {
    renderPage(ready({ presentation: "grouped" }));

    const primary = screen.getByTestId("context-share-primary");
    const source = screen.getByTestId("context-share-source");

    // The line still says which layer supplied the ceiling, and which layer it
    // is; it is simply no longer drawn as a label/value cell of the same grid.
    expect(source.textContent).toContain(en["page.context.ratio.source"]);
    expect(source.textContent).toContain(en["page.context.source.agent"]);
    expect(source.querySelector("dd")).toBeNull();
    // It follows the primary group, inside the block of qualifiers.
    expect(source.parentElement?.className).toContain("hz-context__secondary");
    expect(primary.nextElementSibling).toBe(source.parentElement);
    // Demoted by type, not removed: the qualifier uses the page's caption step.
    expect(CONTEXT_PAGE_CSS).toMatch(
      /\[data-presentation="grouped"\] \.hz-context__meta \{[^}]*font-size: var\(--ui-font-size-1\)/,
    );
  });

  it("keeps the estimate marker beside the three-part breakdown it describes", () => {
    renderPage(ready({ presentation: "grouped" }));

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
    renderPage(
      ready({ presentation: "grouped", reading: { status: "ready", view: view({ parts: null }) } }),
    );

    expect(screen.getByText(en["page.context.parts.absent"])).toBeTruthy();
    expect(screen.queryByText(en["page.context.ratio.estimated"])).toBeNull();
    expect(screen.queryByText(en["page.context.ratio.estimatedNote"])).toBeNull();
  });

  it("draws the grouped skeleton with three figure cells", () => {
    renderPage(ready({ presentation: "grouped", reading: { status: "loading" } }));

    const loading = screen.getByTestId("context-loading");

    expect(loading.getAttribute("data-presentation")).toBe("grouped");
    expect(loading.querySelectorAll(".hz-context__figure").length).toBe(3);
  });

  it("keeps the host's retry on the grouped error state", async () => {
    const retry = vi.fn();
    const user = userEvent.setup();

    renderPage(
      ready({ presentation: "grouped", reading: { status: "error", detail: "boom" }, retry }),
    );

    await user.click(screen.getByRole("button", { name: en["page.error.retry"] }));

    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("keeps the compaction entry on the grouped page", async () => {
    const open = vi.fn();
    const user = userEvent.setup();

    renderPage(ready({ presentation: "grouped", compaction: { open } }));

    await user.click(screen.getByRole("button", { name: en["page.context.compaction.open"] }));

    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("the classic presentation", () => {
  it("is what a host that names no presentation gets", () => {
    renderPage(ready());

    const share = within(screen.getByTestId("context-share"));

    expect(rootOf()?.getAttribute("data-presentation")).toBe("classic");

    // Classic is the shared layout as it always was: the source is a cell of
    // the same figure grid as the three readings, not a secondary line.
    const sourceCell = share.getByText(en["page.context.ratio.source"]).parentElement;

    expect(sourceCell?.className).toContain("hz-context__figure");
    expect(share.getByText("30,000 tokens")).toBeTruthy();
    expect(share.getByText("1,000,000 tokens")).toBeTruthy();
    expect(share.getByText("3%")).toBeTruthy();
    // The grouped wrappers and qualifier line are absent in this arrangement.
    expect(share.queryByTestId("context-share-primary")).toBeNull();
    expect(share.queryByTestId("context-share-source")).toBeNull();
    expect(document.querySelector(".hz-context__primary")).toBeNull();
    expect(document.querySelector(".hz-context__secondary")).toBeNull();
    expect(document.querySelector(".hz-context__meta")).toBeNull();
    // The estimate marker stays in the classic place: beside the figures.
    expect(share.getByText(en["page.context.ratio.estimated"])).toBeTruthy();
    expect(share.getByText(en["page.context.ratio.estimatedNote"])).toBeTruthy();
    expect(
      within(screen.getByTestId("context-parts-section")).queryByText(
        en["page.context.ratio.estimated"],
      ),
    ).toBeNull();
  });

  it("keeps the classic skeleton's four figure cells", () => {
    renderPage(ready({ reading: { status: "loading" } }));

    const loading = screen.getByTestId("context-loading");

    expect(loading.getAttribute("data-presentation")).toBe("classic");
    expect(loading.querySelectorAll(".hz-context__figure").length).toBe(4);
  });

  it("draws the same readings and the same source as the grouped one", () => {
    // The two arrangements move the qualifiers; they must not move a figure or
    // a wording. Reading both through the DOM and comparing is what proves the
    // grouped one is a layout, not a second interpretation of the data.
    const readings = (presentation: "classic" | "grouped") => {
      const { unmount } = renderPage(ready({ presentation }));
      const values = {
        spoken: screen.getByRole("meter").getAttribute("aria-valuetext"),
        used: screen.getByText("30,000 tokens").textContent,
        limit: screen.getByText("1,000,000 tokens").textContent,
        share: screen.getByText("3%").textContent,
        source: screen.getByText(en["page.context.source.agent"]).textContent,
      };

      unmount();

      return values;
    };

    expect(readings("grouped")).toEqual(readings("classic"));
  });
});

describe("the presentation stylesheet", () => {
  it("styles every class the grouped presentation renders", () => {
    const { container } = renderPage(
      ready({
        presentation: "grouped",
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

  it("scopes the grouped composition to the grouped presentation", () => {
    // A classic page must not pick up the grouped rules even if a class name
    // leaks: every rule that only exists for the grouped arrangement is scoped.
    expect(CONTEXT_PAGE_CSS).toContain('[data-presentation="grouped"] .hz-context__primary');
    expect(CONTEXT_PAGE_CSS).toContain('[data-presentation="grouped"] .hz-context__secondary');
    expect(CONTEXT_PAGE_CSS).toContain('[data-presentation="grouped"] .hz-context__meta');
    expect(CONTEXT_PAGE_CSS).toContain(
      '[data-presentation="grouped"] .hz-context__figures--primary',
    );
    // The classic rules keep their shared, unscoped form.
    expect(CONTEXT_PAGE_CSS).toContain(".hz-context__figures {");
    expect(CONTEXT_PAGE_CSS).not.toContain('[data-presentation="classic"]');
  });
});
