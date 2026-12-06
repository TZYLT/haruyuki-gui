/**
 * Context page tests.
 *
 * The assertions are the honesty rules, drawn: a ceiling and a share arrive
 * together or the share does not appear; a component the report did not carry is
 * named rather than zeroed; an unreported breakdown and an unknown ceiling stay
 * two different sentences; the strip is driven by the reported total and never by
 * the three-part estimate.
 *
 * The four states are tested as states rather than as styling: what a reader can
 * conclude from each. Loading must not show numbers, empty must say what produces
 * figures, error must quote the engine and reach the host's retry, and unavailable
 * must not look like a conversation that used nothing.
 */

// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";
import { zhCN } from "../../i18n/locales/zh-CN.js";
import type { PageProps } from "../types.js";

import { ContextPage, CONTEXT_PAGE_ID, contextPage } from "./page.js";
import { ContextPageProvider } from "./provider.js";
import {
  CONTEXT_PAGE_CSS,
  CONTEXT_PAGE_STYLE_ELEMENT_ID,
  ensureContextPageStyles,
} from "./styles.js";
import { contextUsageSectionId } from "./contract.js";
import type { ContextPageInjection, ContextPageView, UsageState } from "./contract.js";

const zh = zhCN;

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

describe("the context page", () => {
  it("shows the engine's figure, the ceiling, the share and the source together", () => {
    renderPage(ready());

    expect(screen.getByRole("heading", { name: en["page.context.ratio.heading"] })).toBeTruthy();
    expect(screen.getByText(en["page.context.ratio.used"])).toBeTruthy();
    expect(screen.getByText("30,000 tokens")).toBeTruthy();
    expect(screen.getByText("1,000,000 tokens")).toBeTruthy();
    expect(screen.getByText("3%")).toBeTruthy();
    expect(screen.getByText(en["page.context.source.agent"])).toBeTruthy();
  });

  it("draws the strip from the reported total, not from the parts' sum", () => {
    renderPage(ready());

    const meter = screen.getByRole("meter", { name: en["page.context.ratio.percentage"] });

    // 30000 / 1000000, not (703 + 22400 + 60) / 1000000 and not the view's 90.
    expect(meter.getAttribute("aria-valuenow")).toBe("3");
  });

  it("prints the quotient of the two figures it prints, never the view's percentage", () => {
    // The fixture's `percentage` says 90 and `tokens / limit` says 3. A page that
    // trusted the field would print "90%" beside "30,000 tokens" and "1,000,000
    // tokens" -- a share the reader can check and find wrong.
    renderPage(ready());

    const share = within(screen.getByTestId("context-share"));
    const row = share.getByText(en["page.context.ratio.percentage"]).nextElementSibling;

    expect(row?.textContent).toBe("3%");
    expect(share.queryByText("90%")).toBeNull();
    expect(screen.getByRole("meter").getAttribute("aria-valuetext")).toBe("3%");
  });

  it("feeds the strip and the percentage row from one figure", () => {
    // The strip is the page's visual reading and the row is its printed one.
    // Two numbers there would let the bar and the text tell different stories
    // about the same view, which is the one thing a reader cannot check.
    renderPage(ready());

    const strip = screen.getByRole("meter", { name: en["page.context.ratio.percentage"] });
    const spoken = strip.getAttribute("aria-valuetext");
    const row = within(screen.getByTestId("context-share"));
    const printed = row.getByText(en["page.context.ratio.percentage"]).nextElementSibling;

    expect(spoken).toBe("3%");
    expect(printed?.textContent).toBe(spoken);
  });

  it("draws no share of the ceiling when no layer supplied one", () => {
    // The percentage field is present and the parts are present: only the limit
    // is missing, so only the limit can be the reason nothing is drawn.
    renderPage(
      ready({
        reading: {
          status: "ready",
          view: view({ limit: null, source: "none", percentage: 42 }),
        },
      }),
    );

    const share = within(screen.getByTestId("context-share"));

    expect(share.getByText(en["page.context.ratio.limitUnknown"])).toBeTruthy();
    expect(share.queryByText(en["page.context.ratio.percentage"])).toBeNull();
    // No percentage in the share section at all: the parts' own shares are
    // ratios against the reported total and are drawn in their own section.
    expect(share.queryAllByText(/%/).length).toBe(0);
    expect(screen.queryByRole("meter")).toBeNull();
    expect(share.getByText("30,000 tokens")).toBeTruthy();
  });

  it("draws no source row for a ceiling nobody supplied", () => {
    renderPage(
      ready({
        reading: { status: "ready", view: view({ limit: null, source: "none", percentage: null }) },
      }),
    );

    // There is no layer to name, and "none" would add a word without a fact.
    expect(screen.queryByText(en["page.context.source.none"])).toBeNull();
    expect(screen.queryByText(en["page.context.ratio.source"])).toBeNull();
    expect(screen.getByText(en["page.context.ratio.limitUnknown"])).toBeTruthy();
  });

  it("keeps an unknown ceiling and a missing breakdown as two different sentences", () => {
    // Both are absent at once, which is the state the engine produces on a
    // compaction-path report. A page with one word for both would leave the
    // reader unable to tell which fact it is looking at.
    renderPage(
      ready({
        reading: {
          status: "ready",
          view: view({
            tokens: 1384,
            limit: null,
            source: "none",
            percentage: null,
            parts: null,
          }),
        },
      }),
    );

    expect(screen.getByText(en["page.context.ratio.limitUnknown"])).toBeTruthy();
    expect(screen.getByText(en["page.context.parts.absent"])).toBeTruthy();
    expect(screen.getByText("1,384 tokens")).toBeTruthy();
  });

  it("marks the figures as estimated and says what is estimated", () => {
    renderPage(ready());

    expect(screen.getByText(en["page.context.ratio.estimated"])).toBeTruthy();
    expect(screen.getByText(en["page.context.ratio.estimatedNote"])).toBeTruthy();
  });

  it("does not mark an exact report as estimated", () => {
    renderPage(ready({ reading: { status: "ready", view: view({ estimated: false }) } }));

    expect(screen.queryByText(en["page.context.ratio.estimated"])).toBeNull();
  });

  it("gives each part its share of the reported total", () => {
    renderPage(ready());

    const row = within(screen.getByTestId("context-parts")).getByText(
      en["page.context.parts.tools"],
    ).parentElement;

    expect(row?.textContent).toContain("22,400 tokens");
    // 22400 / 30000 = 74.7%: the reported total, never the parts' own sum.
    expect(row?.textContent).toContain("74.7%");
  });

  it("keeps a missing part apart from the share it cannot change", () => {
    // One component absent, the ceiling and the total present, and the view's own
    // percentage still contradicting both. Naming the gap must not become zeroing
    // it, and the share must stay the quotient of the two printed figures.
    renderPage(
      ready({
        reading: { status: "ready", view: view({ parts: { system: 703, tools: 22400 } }) },
      }),
    );

    const parts = screen.getByTestId("context-parts");

    expect(within(parts).getAllByText(en["page.context.ratio.notReported"]).length).toBe(1);
    expect(within(parts).queryByText(/^0 tokens$/)).toBeNull();
    expect(within(screen.getByTestId("context-share")).getByText("3%")).toBeTruthy();
  });

  it("says the three parts do not add up to the total", () => {
    renderPage(ready());

    expect(screen.getByText(en["page.context.parts.difference"])).toBeTruthy();
  });

  it("draws the parts as a picture rather than as a second meter", () => {
    const { container } = renderPage(ready());

    // One meter exists, and it belongs to the share section. The composition is a
    // different claim -- what the reported total is made of, not how full the
    // ceiling is -- so it is announced as an image instead of as a ratio.
    expect(screen.getAllByRole("meter").length).toBe(1);
    expect(container.querySelectorAll(".ui-usage-bar").length).toBe(1);
    expect(screen.getByTestId("context-parts-bar").getAttribute("role")).toBe("img");
  });

  it("names a component the report did not carry instead of showing zero", () => {
    renderPage(
      ready({
        reading: {
          status: "ready",
          view: view({ parts: { system: 703, tools: 22400 } }),
        },
      }),
    );

    const parts = screen.getByTestId("context-parts");

    // The row's label names the component; its cell says it was not reported.
    expect(parts.textContent).toContain("Messages");
    expect(within(parts).getAllByText(en["page.context.ratio.notReported"]).length).toBe(1);
    // No zeroed cell: every reported figure is a real one.
    expect(within(parts).queryByText(/^0 tokens$/)).toBeNull();
  });

  it("states that there was no breakdown rather than three separate gaps", () => {
    renderPage(ready({ reading: { status: "ready", view: view({ parts: null }) } }));

    expect(screen.getByText(en["page.context.parts.absent"])).toBeTruthy();
    expect(screen.queryByTestId("context-parts")).toBeNull();
    // No zero anywhere: a report without a breakdown is not a report of zeros.
    expect(screen.queryByText(/^0 tokens$/)).toBeNull();
  });

  it("keeps the parts' shares out of the picture when the total is missing", () => {
    // A compaction-path report: figures may exist, the total may not.
    renderPage(
      ready({
        reading: {
          status: "ready",
          view: view({ tokens: null, percentage: null, parts: { system: 703 } }),
        },
      }),
    );

    // The share section has two cells with nothing to show, and both say so in
    // words rather than drawing a zero.
    const share = within(screen.getByTestId("context-share"));

    expect(share.getAllByText(en["page.context.ratio.notReported"]).length).toBe(2);
    expect(share.queryAllByText(/%/).length).toBe(0);
    // The parts that were reported have no share either, because there is no
    // total to be a share of.
    expect(within(screen.getByTestId("context-parts")).queryAllByText(/%/).length).toBe(0);
  });

  it("draws the usage section only when the host has one", () => {
    const withUsage = renderPage(
      ready({ usage: { status: "ready", total: 39600, includesPerRun: null } }),
    );

    const label = withUsage.getByText(en["page.context.usage.total"]);

    expect(label).toBeTruthy();
    expect(withUsage.getByText("39,600 tokens")).toBeTruthy();
    // The figure is cumulative for this agent, and on the ready state the label
    // is the only thing that can say what it is cumulative over. It has to name
    // the agent; claiming the conversation would be a false statement about a
    // correct number.
    expect(label.textContent).toMatch(/agent/i);
    expect(label.textContent).not.toMatch(/conversation/i);
    withUsage.unmount();

    renderPage(ready({ usage: { status: "hidden" } }));

    expect(screen.queryByText(en["page.context.usage.heading"])).toBeNull();
  });

  it("offers the compaction entry only when the host has one", () => {
    const open = vi.fn();
    const { unmount } = renderPage(ready({ compaction: { open } }));

    expect(screen.getByText(en["page.context.compaction.hint"])).toBeTruthy();
    unmount();

    renderPage(ready());

    expect(screen.queryByText(en["page.context.compaction.heading"])).toBeNull();
  });

  it("opens the delivered panel when the entry is used", async () => {
    const open = vi.fn();
    const user = userEvent.setup();

    renderPage(ready({ compaction: { open } }));

    await user.click(screen.getByRole("button", { name: en["page.context.compaction.open"] }));

    expect(open).toHaveBeenCalledTimes(1);
  });
});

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

describe("the context page's measured zeroes", () => {
  it("draws a measured zero as a zero", () => {
    renderPage(
      ready({
        reading: {
          status: "ready",
          view: view({ parts: { system: 0, tools: 0, messages: 0 } }),
        },
      }),
    );

    const parts = screen.getByTestId("context-parts");

    // A zero the engine measured is a figure, and it keeps its share. Only an
    // absent key is "not reported"; a present zero is never read as absence.
    expect(within(parts).getAllByText("0 tokens").length).toBe(3);
    expect(within(parts).getAllByText("0%").length).toBe(3);
    expect(within(parts).queryAllByText(en["page.context.ratio.notReported"]).length).toBe(0);
    expect(screen.getByText(en["page.context.parts.difference"])).toBeTruthy();
  });
});

describe("the context page's states", () => {
  it("draws a shaped skeleton while loading, with no figures", () => {
    const { container } = renderPage(ready({ reading: { status: "loading" } }));

    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.queryByText(/tokens/)).toBeNull();
    // Shaped like the content: a strip-sized bar and stacked part rows, not one
    // grey block.
    expect(container.querySelectorAll(".ui-skeleton").length).toBeGreaterThan(3);
    expect(screen.getByTestId("context-loading")).toBeTruthy();
  });

  it("explains an empty reading and what produces figures", () => {
    renderPage(ready({ reading: { status: "empty" } }));

    expect(screen.getByText(en["page.context.empty.title"])).toBeTruthy();
    expect(screen.getByText(en["page.context.empty.description"])).toBeTruthy();
    // The missing thing is this conversation's context reading, not usage: the
    // usage section is scoped to the agent, so a "no usage" sentence here would
    // contradict the one that section draws when its receipt is empty.
    expect(screen.getByText(/no context figures/i)).toBeTruthy();
    expect(screen.queryByText(/no usage/i)).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.queryByText(/tokens/)).toBeNull();
  });

  it("draws the cost alone, and names no conversation, when none is selected", () => {
    // The row that opens this page without a conversation it can vouch for: the
    // page states no conversation, draws no pressure figure, and still shows the
    // one figure it holds without one - the agent's cost.
    renderPage(
      ready({
        reading: { status: "empty" },
        conversation: "none",
        usage: {
          status: "ready",
          total: 12000,
          includesPerRun: null,
          cost: 0.42,
        },
      }),
    );

    expect(screen.getByText(en["page.context.costOnly.title"])).toBeTruthy();
    expect(screen.getByText(en["page.context.costOnly.description"])).toBeTruthy();
    expect(screen.getByTestId("context-usage-cost")).toBeTruthy();
    expect(screen.getByText(en["page.context.usage.cost"])).toBeTruthy();
    // Nothing about a conversation: neither sentence of the other arm, no
    // pressure reading and no ceiling. The tokens the section prints are its own
    // agent-scoped total, which needs no conversation.
    expect(screen.queryByText(en["page.context.empty.title"])).toBeNull();
    expect(screen.queryByText(en["page.context.empty.description"])).toBeNull();
    expect(screen.queryByText(en["page.context.ratio.heading"])).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("keeps the conversation's own sentence when the tab names one", () => {
    // The arm the page drew before this existed: a tab that names a conversation
    // whose reading came back empty still tells the reader about that
    // conversation, even with a cost figure available.
    renderPage(
      ready({
        reading: { status: "empty" },
        conversation: "named",
        usage: { status: "ready", total: 12000, includesPerRun: null, cost: 0.42 },
      }),
    );

    expect(screen.getByText(en["page.context.empty.title"])).toBeTruthy();
    expect(screen.getByText(en["page.context.empty.description"])).toBeTruthy();
    // Neither sentence of the conversation-less arm, and no cost section: the tab
    // names a conversation, so its figures are that conversation's question.
    expect(screen.queryByText(en["page.context.costOnly.title"])).toBeNull();
    expect(screen.queryByText(en["page.context.costOnly.description"])).toBeNull();
    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
  });

  it("draws nothing extra when the host hides the cost section", () => {
    // A host whose usage capability is not ready: the arm falls back to the
    // conversation-less state and adds no section, which is the required
    // treatment rather than a disabled control.
    renderPage(ready({ reading: { status: "empty" } }));

    expect(screen.getByText(en["page.context.empty.title"])).toBeTruthy();
    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
    expect(screen.queryByText(en["page.context.usage.heading"])).toBeNull();
  });

  it("quotes the engine's text on a failed read and retries through the host", async () => {
    const retry = vi.fn();
    const user = userEvent.setup();

    renderPage(ready({ reading: { status: "error", detail: "engine said no" }, retry }));

    expect(screen.getByText("engine said no")).toBeTruthy();
    // The heading is the page's, not the engine's: a technical string is never
    // promoted to a title.
    expect(screen.getByText(en["page.context.error.title"])).toBeTruthy();

    await user.click(screen.getByRole("button", { name: en["page.error.retry"] }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("draws no retry when the host has no re-read to offer", () => {
    renderPage(ready({ reading: { status: "error", detail: "engine said no" } }));

    expect(screen.queryByRole("button", { name: en["page.error.retry"] })).toBeNull();
  });

  it("shows no numbers on a surface that cannot read this", () => {
    renderPage(ready({ reading: { status: "unavailable" } }));

    expect(screen.getByText(en["page.context.unavailable.title"])).toBeTruthy();
    expect(screen.getByText(en["page.context.unavailable.description"])).toBeTruthy();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.queryByText(/tokens/)).toBeNull();
    expect(screen.queryAllByText(/%/).length).toBe(0);
  });

  it("draws nothing for an unreported usage read but names the failure", () => {
    const retry = vi.fn();

    renderPage(ready({ usage: { status: "error", detail: "usage failed" }, retry }));

    expect(screen.getByText("usage failed")).toBeTruthy();
    expect(screen.getByText(en["page.context.usage.error"])).toBeTruthy();
  });

  it("says so when there is no usage yet", () => {
    renderPage(ready({ usage: { status: "empty" } satisfies UsageState }));

    expect(screen.getByText(en["page.context.usage.empty"])).toBeTruthy();
    // The empty arm is `never-read`: nothing has answered, so the sentence claims
    // no reading rather than no usage, and it never attributes a figure to this
    // conversation.
    expect(screen.queryAllByText(/this conversation/i).length).toBe(0);
    expect(screen.queryAllByText(/本会话/).length).toBe(0);
  });
});

describe("the context page in the other locale", () => {
  it("draws the same page from the Chinese catalogue", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <ContextPageProvider value={ready({ usage: { status: "empty" } })}>
          <ContextPage {...PAGE_PROPS} />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(
      screen.getByRole("heading", { level: 2, name: zh["page.context.ratio.heading"] }),
    ).toBeTruthy();
    expect(screen.getByText("30,000 tokens")).toBeTruthy();
    // The usage section's empty sentence is the one the reader meets in Chinese.
    expect(screen.getByText(zh["page.context.usage.empty"])).toBeTruthy();
    // Same claim as the English sentence: the reading belongs to the agent, so
    // nothing on this section may attribute it to this conversation.
    expect(screen.queryAllByText(/本会话/).length).toBe(0);
  });

  it("names the missing context reading in Chinese rather than missing usage", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <ContextPageProvider value={ready({ reading: { status: "empty" } })}>
          <ContextPage {...PAGE_PROPS} />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(screen.getByText(zh["page.context.empty.title"])).toBeTruthy();
    // Same claim as the English title: the usage section's absence is not what
    // this state is about, so it must not borrow that section's wording.
    expect(screen.queryByText(/没有用量/)).toBeNull();
  });

  it("keeps the share guard in the other locale too", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <ContextPageProvider
          value={ready({
            reading: { status: "ready", view: view({ limit: null, percentage: 42 }) },
          })}
        >
          <ContextPage {...PAGE_PROPS} />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    const share = within(screen.getByTestId("context-share"));

    expect(share.getByText(zh["page.context.ratio.limitUnknown"])).toBeTruthy();
    expect(share.queryAllByText(/%/).length).toBe(0);
  });
});

describe("the context page's outline", () => {
  it("gives its sections h2 headings and draws no page title", () => {
    renderPage(ready({ compaction: { open: vi.fn() } }));

    // The body draws no title: the native tab that holds it already names the
    // page, and a heading here would say the same words twice.
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);

    const level2 = screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent);

    expect(level2).toEqual([
      en["page.context.ratio.heading"],
      en["page.context.parts.heading"],
      en["page.context.compaction.heading"],
    ]);
  });
});

describe("two context pages side by side", () => {
  it("does not repeat a heading id", () => {
    // The page may exist more than once -- two conversations in two panes -- so a
    // fixed id would collide, and `aria-labelledby` would resolve to the first
    // page's heading for the second one.
    render(
      <LocaleProvider locale="en">
        <ContextPageProvider value={ready()}>
          <ContextPage {...PAGE_PROPS} instanceId="left" />
          <ContextPage {...PAGE_PROPS} instanceId="right" />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    const ids = screen
      .getAllByRole("heading", { level: 2 })
      .map((node) => node.id)
      .filter((id) => id !== "");

    expect(ids.length).toBe(4);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the context page's keyboard reach", () => {
  it("reaches the compaction entry with Tab and runs it with Enter", async () => {
    const open = vi.fn();
    const user = userEvent.setup();

    renderPage(ready({ compaction: { open } }));

    // Nothing else on the page is focusable, so the first Tab lands on the entry.
    await user.tab();

    const button = screen.getByRole("button", { name: en["page.context.compaction.open"] });

    expect(document.activeElement).toBe(button);

    await user.keyboard("{Enter}");

    expect(open).toHaveBeenCalledTimes(1);
  });

  it("reaches the retry control with Tab", async () => {
    const user = userEvent.setup();

    renderPage(ready({ reading: { status: "error", detail: "boom" }, retry: vi.fn() }));

    await user.tab();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: en["page.error.retry"] }),
    );
  });
});

describe("the context page's injection boundary", () => {
  it("fails loudly when no host supplied a reading", () => {
    // A page drawn from defaults would show a zeroed strip and three zeroed
    // components as if the engine had answered.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() =>
      render(
        <LocaleProvider locale="en">
          <ContextPage {...PAGE_PROPS} />
        </LocaleProvider>,
      ),
    ).toThrow(/injection is not available/);

    consoleError.mockRestore();
  });

  it("prints no subtraction of the ceiling", () => {
    renderPage(ready());

    // "Remaining room" would be arithmetic the host never supplied, on a figure
    // the engine may revise.
    expect(screen.queryByText(/remaining/i)).toBeNull();
    expect(screen.queryByText(/剩余/)).toBeNull();
  });
});

describe("the context page's stylesheet", () => {
  it("names no colour literal and no fallback", () => {
    expect(CONTEXT_PAGE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(CONTEXT_PAGE_CSS).not.toMatch(/var\(--ui-[a-zA-Z0-9-]+,/);
  });

  it("styles every class it renders", () => {
    // The class-coverage gate reads the component sheet, so a page class with no
    // rule is the quiet kind of unstyled element: it keeps the browser's default
    // box and looks almost right.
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

    expect(rendered.size).toBeGreaterThan(0);

    for (const className of rendered) {
      expect(CONTEXT_PAGE_CSS).toContain(`.${className}`);
    }
  });

  it("never removes the focus ring", () => {
    expect(CONTEXT_PAGE_CSS).not.toMatch(/outline:\s*none/);
  });

  it("draws a ring for the section a request can land on", () => {
    // A landing that moved the reader's focus with no visible ring would leave
    // them unable to see where their keyboard went.
    expect(CONTEXT_PAGE_CSS).toContain(".hz-context__section:focus");
    expect(CONTEXT_PAGE_CSS).toMatch(
      /\.hz-context__section:focus \{[^}]*outline: 2px solid var\(--ui-color-accent-1\)/,
    );
  });

  it("injects once", () => {
    ensureContextPageStyles(document);
    ensureContextPageStyles(document);

    expect(document.querySelectorAll(`#${CONTEXT_PAGE_STYLE_ELEMENT_ID}`).length).toBe(1);
  });
});

describe("the context page definition", () => {
  it("registers under the frozen catalogue's id", () => {
    expect(contextPage.id).toBe(CONTEXT_PAGE_ID);
    expect(contextPage.id).toBe("context");
  });

  it("uses a catalogue title and a registered icon", () => {
    expect(typeof en[contextPage.titleKey]).toBe("string");
    expect(contextPage.icon).toBe("info");
  });

  it("may exist more than once, because two conversations can be side by side", () => {
    expect(contextPage.allowMultiple).toBe(true);
  });

  it("names the conversation it reads", () => {
    expect(contextPage.instanceKey?.({ conversationId: "conv-1" })).toBe("conv-1");
  });

  it("never returns a null instance key", () => {
    // The contract pairs a null key with `allowMultiple: false`; this page
    // cannot declare that, so a tab with no conversation follows the window.
    expect(contextPage.instanceKey?.({})).toBe("\u0000window#context");
    expect(contextPage.instanceKey?.({ conversationId: "" })).toBe("\u0000window#context");
  });

  it("draws the page component the definition names", () => {
    expect(contextPage.component).toBe(ContextPage);
  });
});

describe("the context page's share guard", () => {
  it("computes the share instead of trusting a number in the view", async () => {
    const { shareToShow } = await import("./contract.js");

    // A percentage that contradicts its own numerator and denominator would be
    // the only figure on the page the reader could not check.
    expect(shareToShow(view({ percentage: 90 }))).toBeCloseTo(3, 4);
  });

  it("refuses a percentage the view supplies without a ceiling", async () => {
    const { shareToShow } = await import("./contract.js");

    expect(shareToShow(view({ limit: null, percentage: 42 }))).toBeNull();
    expect(shareToShow(view({ tokens: null, percentage: 42 }))).toBeNull();
    expect(shareToShow(view())).toBeCloseTo(3, 4);
  });

  it("treats a zero ceiling as absent everywhere the strip does", () => {
    // `shareToShow`, `UsageBar` and the title-band chip all require a ceiling
    // greater than zero. A page that tested only for `null` printed "0 tokens" as
    // a known ceiling and named a source for it, while the percentage row, the
    // strip and the chip all behaved as if nobody had reported a ceiling.
    renderPage(ready({ reading: { status: "ready", view: view({ limit: 0 }) } }));

    const share = within(screen.getByTestId("context-share"));

    expect(share.getByText(en["page.context.ratio.limitUnknown"])).toBeTruthy();
    expect(share.getByText("30,000 tokens")).toBeTruthy();
    // The ceiling is not a figure, and the two rows that depend on it are absent.
    expect(screen.queryByText("0 tokens")).toBeNull();
    expect(share.queryByText(en["page.context.ratio.percentage"])).toBeNull();
    expect(share.queryByText(en["page.context.ratio.source"])).toBeNull();
    expect(share.queryByText(en["page.context.source.none"])).toBeNull();
    // The strip agrees: with no ceiling to divide by there is no ratio to announce.
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.getByTestId("context-usage-bar").getAttribute("data-known")).toBe("false");
  });

  it("computes a part's share from the reported total only", async () => {
    const { partShareOf } = await import("./contract.js");

    expect(partShareOf(30000, 22400)).toBeCloseTo(74.7, 1);
    expect(partShareOf(null, 22400)).toBeNull();
    expect(partShareOf(0, 22400)).toBeNull();
    expect(partShareOf(30000, null)).toBeNull();
  });
});

describe("a page with no conversation bound", () => {
  const withCost = { status: "ready", total: 12000, includesPerRun: null, cost: 0.42 } as const;
  it("states that no conversation is bound, and still draws the cost", () => {
    // A tab with nothing to ask publishes "unavailable" because no read failed;
    // that must not become "this shell does not supply the figures".
    renderPage(
      ready({ reading: { status: "unavailable" }, usage: withCost, conversation: "none" }),
    );

    expect(screen.getByText(en["page.context.costOnly.title"])).toBeTruthy();
    expect(screen.getByText(en["page.context.costOnly.description"])).toBeTruthy();
    expect(screen.getByTestId("context-usage-cost")).toBeTruthy();

    expect(screen.queryByText(en["page.context.unavailable.title"])).toBeNull();
    expect(screen.queryByText(en["page.context.empty.title"])).toBeNull();
  });

  it("still draws the surface-cannot-read sentence when a conversation IS named", () => {
    // Same status with a target: the read failed, which is the shell's own limit.
    renderPage(
      ready({ reading: { status: "unavailable" }, usage: withCost, conversation: "named" }),
    );

    expect(screen.getByText(en["page.context.unavailable.title"])).toBeTruthy();
    expect(screen.queryByText(en["page.context.costOnly.title"])).toBeNull();
    expect(screen.queryByText(en["page.context.empty.title"])).toBeNull();
  });

  it("keeps the conversation's own empty sentence for a bound conversation", () => {
    renderPage(ready({ reading: { status: "empty" }, usage: withCost, conversation: "named" }));

    expect(screen.getByText(en["page.context.empty.title"])).toBeTruthy();
    expect(screen.queryByText(en["page.context.costOnly.title"])).toBeNull();
    expect(screen.queryByText(en["page.context.unavailable.title"])).toBeNull();
  });
});
