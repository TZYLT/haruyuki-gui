/**
 * Where a request that names the usage section lands.
 *
 * A tab can be asked to open on a section; this page's only such target is its
 * usage section. The landing is asserted against a scroll stand-in, because jsdom
 * implements no layout: what the test needs is which element was scrolled to and
 * where the focus went, not the scroll itself.
 *
 * Two rules belong to that anchor rather than to a figure: a hidden page takes no
 * focus, and a tab switch is not a second request, so the landing happens once per
 * request and again only when a new request names the section.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";
import type { PageProps } from "../types.js";

import { ContextPage } from "./page.js";
import { ContextPageProvider } from "./provider.js";
import { contextUsageSectionId } from "./contract.js";
import type { ContextPageInjection, ContextPageView, UsageState } from "./contract.js";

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
 * Every figure here is deliberately one the others do not agree with. The parts
 * sum to 23,163 while the total says 30,000, which is what a real report looks
 * like and what makes the "parts are never the strip's denominator" rule
 * falsifiable. The view's own `percentage` says 90 while `tokens / limit` is 3,
 * so the page can only print 3% by dividing the two figures it prints.
 *
 * A fixture whose three readings agreed would pass under all three
 * implementations -- divide, sum the estimate, trust the field -- and would prove
 * nothing about any of them.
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
 * @param params the params the frame read back from the tab
 * @returns the render result
 */
function renderPage(injection: ContextPageInjection, params: PageProps["params"] = {}) {
  return render(
    <LocaleProvider locale="en">
      <ContextPageProvider value={injection}>
        <ContextPage {...PAGE_PROPS} params={params} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

/**
 * Record what the page asked to bring into view.
 *
 * jsdom implements no layout and no `scrollIntoView`, so the landing is asserted
 * against a stand-in: which element was scrolled to is the fact the test needs,
 * and the scroll itself has nothing to act on here.
 *
 * @returns the elements the page scrolled to, in call order
 */
function recordScrolls(): Element[] {
  const scrolled: Element[] = [];

  Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolled.push(this);
  };

  return scrolled;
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

describe("the context page's usage anchor", () => {
  it("lands on the usage section when the request names it", () => {
    const scrolled = recordScrolls();

    renderPage(ready({ usage: { status: "ready", total: 39600, includesPerRun: null } }), {
      section: "usage",
    });

    const section = document.getElementById(contextUsageSectionId(PAGE_PROPS.instanceId));

    expect(section).not.toBeNull();
    expect(scrolled).toEqual([section]);
    expect(document.activeElement).toBe(section);
    // A script target, not a tab stop: the section is focused and Tab still
    // reaches the page's own controls in order.
    expect(section?.getAttribute("tabindex")).toBe("-1");
    expect(section?.getAttribute("aria-labelledby")).toBe(
      screen.getByRole("heading", { name: en["page.context.usage.heading"] }).id,
    );
  });

  it("leaves the reader where they were when the request names no section", () => {
    const scrolled = recordScrolls();

    renderPage(ready({ usage: { status: "ready", total: 39600, includesPerRun: null } }));

    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it("does not take focus for a page the reader cannot see", () => {
    const scrolled = recordScrolls();

    render(
      <LocaleProvider locale="en">
        <ContextPageProvider value={ready()}>
          <ContextPage {...PAGE_PROPS} params={{ section: "usage" }} visible={false} />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it("lands once per request even when the pane is hidden and shown again", () => {
    // A tab switch is not a second request. Forgetting the landing whenever the
    // pane stopped being visible made each switch back scroll to this anchor and
    // steal focus from the composer the reader had just left.
    const scrolled = recordScrolls();
    const usage: UsageState = { status: "ready", total: 39600, includesPerRun: null };
    const draw = (visible: boolean) => (
      <LocaleProvider locale="en">
        <ContextPageProvider value={ready({ usage })}>
          <ContextPage {...PAGE_PROPS} params={{ section: "usage" }} visible={visible} />
        </ContextPageProvider>
      </LocaleProvider>
    );

    const { rerender } = render(draw(true));
    const section = document.getElementById(contextUsageSectionId(PAGE_PROPS.instanceId));

    expect(scrolled).toEqual([section]);
    expect(document.activeElement).toBe(section);

    rerender(draw(false));
    rerender(draw(true));

    expect(scrolled).toEqual([section]);
    expect(document.activeElement).toBe(section);
  });

  it("lands again when a new request asks for the section", () => {
    // What is remembered is the current request, not "a landing already happened":
    // leaving the section and asking for it again is a new event.
    const scrolled = recordScrolls();
    const draw = (params: PageProps["params"]) => (
      <LocaleProvider locale="en">
        <ContextPageProvider
          value={ready({ usage: { status: "ready", total: 39600, includesPerRun: null } })}
        >
          <ContextPage {...PAGE_PROPS} params={params} />
        </ContextPageProvider>
      </LocaleProvider>
    );

    const { rerender } = render(draw({ section: "usage" }));
    const section = document.getElementById(contextUsageSectionId(PAGE_PROPS.instanceId));

    expect(scrolled).toEqual([section]);

    rerender(draw({}));
    rerender(draw({ section: "usage" }));

    expect(scrolled).toEqual([section, section]);
  });

  it("gives the usage section an id that does not change across a mount", () => {
    recordScrolls();

    const usage = { status: "ready", total: 1, includesPerRun: null } as const;
    const first = renderPage(ready({ usage }));
    const section = document.getElementById(contextUsageSectionId(PAGE_PROPS.instanceId));
    const id = section?.id ?? "";

    // Derived from the instance, not from a per-render generated id: a fragment
    // link, a test and a host can all name it without reading the DOM first.
    expect(id).toMatch(/^context-usage-[a-z0-9-]+$/);
    expect(id).toBe(`context-usage-${PAGE_PROPS.instanceId}`);

    first.unmount();
    renderPage(ready({ usage }));

    expect(document.getElementById(id)?.tagName).toBe("SECTION");
  });
});
