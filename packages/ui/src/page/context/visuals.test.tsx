/**
 * The context page's shapes: the two composition bars, their legends, and the
 * engine's cost estimate.
 *
 * These are drawn rules, not styling: what a reader is entitled to conclude from
 * each picture. The parts bar is scaled by the engine's reported total, so an
 * estimate that covers only part of it leaves a visible gap; the usage bar is the
 * four figures the host summed, so it fills; and the cost row exists only when the
 * engine priced the reading.
 *
 * They live apart from the page's other tests because the numbers here are chosen
 * for their shapes -- a total the parts do not reach, a price below a cent -- and
 * mixing them into the reading-order assertions would leave both harder to follow.
 */

// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";
import { zhCN } from "../../i18n/locales/zh-CN.js";
import type { PageProps } from "../types.js";

import {
  USAGE_BUCKET_NAMES,
  type ContextPageInjection,
  type ContextPageView,
  type UsageState,
} from "./contract.js";
import { ContextPage } from "./page.js";
import { ContextPageProvider } from "./provider.js";
import { CONTEXT_PAGE_CSS } from "./styles.js";

const zh = zhCN;

/** The page props the frame would pass. */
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
 * A view whose estimate covers only part of the reported total.
 *
 * Deliberate: the three parts add up to 23,163 while the engine reports 30,000,
 * so a bar scaled by the total leaves 6,837 tokens visibly unaccounted for. The
 * fiction is the whole point of the shape test -- a fixture whose parts sum to the
 * total would pass against either denominator.
 *
 * @param overrides fields to replace
 * @returns the view
 */
function gappedView(overrides: Partial<ContextPageView> = {}): ContextPageView {
  return {
    tokens: 30000,
    limit: 1000000,
    source: "agent-config",
    percentage: 3,
    parts: { system: 703, tools: 22400, messages: 60 },
    estimated: true,
    ...overrides,
  };
}

/** One ready usage arm with all four buckets and a priced reading. */
const READY_USAGE: UsageState = {
  status: "ready",
  total: 19,
  includesPerRun: null,
  buckets: { prompt: 10, cachedInput: 2, cacheWrite: 3, completion: 4 },
  cost: 12.4,
};

/**
 * Render the page inside its injection boundary.
 *
 * @param injection what the host supplies
 * @param locale the catalogue to draw from
 * @returns the render result
 */
function renderPage(injection: Partial<ContextPageInjection> = {}, locale: "en" | "zh-CN" = "en") {
  return render(
    <LocaleProvider locale={locale}>
      <ContextPageProvider
        value={{
          reading: { status: "ready", view: gappedView() },
          usage: { status: "hidden" },
          compaction: null,
          ...injection,
        }}
      >
        <ContextPage {...PAGE_PROPS} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

/**
 * A strip's drawn widths, as percentages.
 *
 * `style.width` is the one place the share reaches the DOM under jsdom, which
 * performs no layout: the numbers are the drawing.
 *
 * @param element the bar's root
 * @returns the widths, in the order the slices were painted
 */
function widthsOf(element: HTMLElement): number[] {
  return [...element.querySelectorAll<HTMLElement>(".ui-stacked-bar__segment")].map((segment) =>
    Number.parseFloat(segment.style.width),
  );
}

describe("the parts bar", () => {
  it("is scaled by the reported total, so the estimate leaves a visible gap", () => {
    renderPage();

    const bar = screen.getByTestId("context-parts-bar");
    const widths = widthsOf(bar);

    expect(widths).toHaveLength(3);
    // 703 / 30,000, 22,400 / 30,000, 60 / 30,000 -- not 703 / 23,163 and friends.
    expect(widths[0]).toBeCloseTo(2.34, 1);
    expect(widths[1]).toBeCloseTo(74.67, 1);
    expect(widths[2]).toBeCloseTo(0.2, 1);
    // The 22.8% nobody accounted for stays empty at the end of the track.
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeLessThan(100);
  });

  it("is a picture, not a second share strip", () => {
    renderPage();

    const bar = screen.getByTestId("context-parts-bar");

    // One meter on the page, and it is the share of the ceiling: the composition
    // is a different claim and must not be announced as a ratio of a limit.
    expect(screen.getAllByRole("meter")).toHaveLength(1);
    expect(bar.getAttribute("role")).toBe("img");
    expect(bar.classList.contains("ui-usage-bar")).toBe(false);
  });

  it("summarises itself in words, category by category", () => {
    renderPage();

    const label = screen.getByTestId("context-parts-bar").getAttribute("aria-label") ?? "";

    expect(label).toContain(en["page.context.parts.chart"]);
    expect(label).toContain(`${en["page.context.parts.tools"]} 22,400 tokens`);
    expect(label).toContain("74.7%");
    expect(label).toContain(`${en["page.context.parts.system"]} 703 tokens`);
  });

  it("keeps a category the report did not carry out of both the bar and its summary", () => {
    renderPage({
      reading: { status: "ready", view: gappedView({ parts: { system: 703, tools: 22400 } }) },
    });

    const bar = screen.getByTestId("context-parts-bar");

    expect(widthsOf(bar)).toHaveLength(2);
    expect(bar.getAttribute("aria-label")).not.toContain(en["page.context.parts.messages"]);

    // The row survives, and it says so instead of drawing a zero-wide slice.
    const rows = screen.getByTestId("context-parts");
    const messages = rows.querySelector('[data-category="messages"]');

    expect(messages?.textContent).toContain(en["page.context.parts.messages"]);
    expect(messages?.textContent).toContain(en["page.context.ratio.notReported"]);
  });

  it("draws no bar at all when the engine reported no total", () => {
    renderPage({
      reading: {
        status: "ready",
        view: gappedView({ tokens: null, percentage: null }),
      },
    });

    // No denominator, no picture: the rows still name the components and state
    // that there is no share to give them.
    expect(screen.queryByTestId("context-parts-bar")).toBeNull();
    expect(screen.getByTestId("context-parts")).toBeTruthy();
    expect(within(screen.getByTestId("context-parts")).queryAllByText(/%/)).toHaveLength(0);
  });

  it("draws no bar when the report carried no breakdown", () => {
    renderPage({ reading: { status: "ready", view: gappedView({ parts: null }) } });

    expect(screen.queryByTestId("context-parts-bar")).toBeNull();
    expect(screen.queryByTestId("context-parts")).toBeNull();
    expect(screen.getByText(en["page.context.parts.absent"])).toBeTruthy();
  });

  it("gives every component its own colour in the legend", () => {
    renderPage();

    const rows = [...screen.getByTestId("context-parts").querySelectorAll<HTMLElement>("li")];

    expect(rows.map((row) => row.getAttribute("data-category"))).toEqual([
      "system",
      "tools",
      "messages",
    ]);

    // A swatch per row, and no two the same: the tone is what ties a row to its
    // slice, so a repeat would leave one category pointing at two slices.
    const tones = rows.map((row) =>
      row.querySelector<HTMLElement>(".ui-stacked-bar__swatch")?.getAttribute("data-tone"),
    );

    expect(tones.every((tone) => tone !== null)).toBe(true);
    expect(new Set(tones).size).toBe(tones.length);
  });
});

describe("the usage bar", () => {
  it("fills the bar with the four buckets the host summed", () => {
    renderPage({ usage: READY_USAGE });

    const bar = screen.getByTestId("context-usage-buckets-bar");
    const widths = widthsOf(bar);

    expect(widths).toHaveLength(4);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 5);
    expect(bar.getAttribute("role")).toBe("img");
  });

  it("names every bucket in the legend, with its figure and its share", () => {
    renderPage({ usage: READY_USAGE });

    const legend = screen.getByTestId("context-usage-buckets");
    const rows = [...legend.querySelectorAll<HTMLElement>("li")];

    expect(rows.map((row) => row.getAttribute("data-category"))).toEqual([...USAGE_BUCKET_NAMES]);
    expect(legend.textContent).toContain(en["page.context.usage.prompt"]);
    expect(legend.textContent).toContain("10 tokens");
    // 10 / 19 = 52.6%, the same rule the parts' shares use.
    expect(legend.textContent).toContain("52.6%");
    expect(within(legend).getAllByText(/%/)).toHaveLength(4);
  });

  it("summarises the four buckets for a reader who cannot see the bar", () => {
    renderPage({ usage: READY_USAGE });

    const label = screen.getByTestId("context-usage-buckets-bar").getAttribute("aria-label") ?? "";
    const names = [
      en["page.context.usage.prompt"],
      en["page.context.usage.cachedInput"],
      en["page.context.usage.cacheWrite"],
      en["page.context.usage.completion"],
    ];

    expect(label).toContain(en["page.context.usage.chart"]);

    for (const name of names) expect(label).toContain(name);
  });

  it("gives every bucket a colour of its own", () => {
    renderPage({ usage: READY_USAGE });

    const tones = [
      ...screen
        .getByTestId("context-usage-buckets-bar")
        .querySelectorAll<HTMLElement>(".ui-stacked-bar__segment"),
    ].map((segment) => segment.getAttribute("data-tone"));

    expect(tones).toHaveLength(4);
    expect(new Set(tones).size).toBe(4);

    const swatches = [
      ...screen
        .getByTestId("context-usage-buckets")
        .querySelectorAll<HTMLElement>(".ui-stacked-bar__swatch"),
    ].map((swatch) => swatch.getAttribute("data-tone"));

    // The legend and the bar are painted from one rung each, in the same order.
    expect(swatches).toEqual(tones);
  });

  it("draws no bar when the host read only the aggregate", () => {
    renderPage({
      usage: { status: "ready", total: 19, includesPerRun: null },
    });

    // A host that could not break the total down still draws the total; an empty
    // strip would claim the four buckets summed to nothing.
    expect(screen.getByText("19 tokens")).toBeTruthy();
    expect(screen.queryByTestId("context-usage-buckets-bar")).toBeNull();
    expect(screen.queryByTestId("context-usage-buckets")).toBeNull();
  });

  it("leaves a gap when a bucket did not arrive", () => {
    renderPage({
      usage: {
        status: "ready",
        total: 19,
        includesPerRun: null,
        buckets: { prompt: 10, cachedInput: 2, completion: 4 },
      },
    });

    const widths = widthsOf(screen.getByTestId("context-usage-buckets-bar"));

    expect(widths).toHaveLength(3);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeLessThan(100);

    const legend = screen.getByTestId("context-usage-buckets");

    expect(legend.querySelector('[data-category="cacheWrite"]')?.textContent).toContain(
      en["page.context.ratio.notReported"],
    );
  });
});

describe("the cost row", () => {
  it("shows the engine's estimate and says what it is", () => {
    renderPage({ usage: READY_USAGE });

    const cost = screen.getByTestId("context-usage-cost");

    expect(cost.textContent).toContain(en["page.context.usage.cost"]);
    expect(cost.textContent).toContain("$ 12.40");
    expect(cost.textContent).toContain(en["page.context.usage.costNote"]);
  });

  it("prints a sub-cent figure as a bound rather than as zero", () => {
    renderPage({ usage: { ...READY_USAGE, cost: 0.00115212 } as UsageState });

    // `$ 0.00` would say the tokens were free; `$ <0.01` says they were cheap.
    expect(screen.getByTestId("context-usage-cost").textContent).toContain("$ <0.01");
  });

  it("is absent when the engine priced nothing", () => {
    renderPage({ usage: { ...READY_USAGE, cost: null } as UsageState });

    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
    // The rest of the section is untouched: an unpriced reading is still a reading.
    expect(screen.getByTestId("context-usage-buckets-bar")).toBeTruthy();
  });

  it("is absent for an unpriced reading that reported only the aggregate", () => {
    renderPage({ usage: { status: "ready", total: 19, includesPerRun: null } });

    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it("is absent for a zero the engine reported", () => {
    // Deliberately the same treatment as "not priced": both would be a row with no
    // money in it, and the page never draws a figure the reader would misread.
    renderPage({ usage: { ...READY_USAGE, cost: 0 } as UsageState });

    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
  });
});

describe("the page's shapes in the other locale", () => {
  it("draws both legends and the cost row from the Chinese catalogue", () => {
    renderPage({ usage: READY_USAGE }, "zh-CN");

    const buckets = screen.getByTestId("context-usage-buckets");

    expect(buckets.textContent).toContain(zh["page.context.usage.prompt"]);
    expect(buckets.textContent).toContain(zh["page.context.usage.cachedInput"]);
    expect(buckets.textContent).toContain(zh["page.context.usage.cacheWrite"]);
    expect(buckets.textContent).toContain(zh["page.context.usage.completion"]);
    expect(screen.getByTestId("context-usage-cost").textContent).toContain(
      zh["page.context.usage.cost"],
    );
    expect(screen.getByTestId("context-parts-bar").getAttribute("aria-label")).toContain(
      zh["page.context.parts.chart"],
    );
  });

  it("draws the source, the dimension and the unpriced sentence in Chinese", () => {
    renderPage({ usage: { ...READY_USAGE, cost: null } }, "zh-CN");

    expect(screen.getByTestId("context-usage-source").textContent).toBe(
      zh["page.context.usage.source"],
    );
    expect(screen.getByTestId("context-usage-dimension").textContent).toBe(
      zh["page.context.usage.dimension"],
    );
    expect(screen.getByTestId("context-usage-unbilled").textContent).toBe(
      zh["page.context.usage.unbilled"],
    );
  });
});

describe("the page's shapes and the anchor", () => {
  it("still lands on the usage section when a request names it", () => {
    const scrolled: Element[] = [];

    Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
      scrolled.push(this);
    };

    const open = vi.fn();

    render(
      <LocaleProvider locale="en">
        <ContextPageProvider
          value={{
            reading: { status: "ready", view: gappedView() },
            usage: READY_USAGE,
            compaction: { open },
          }}
        >
          <ContextPage {...PAGE_PROPS} params={{ section: "usage" }} />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    // The section grew a bar and a price; its anchor is unchanged.
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]?.id).toBe("context-usage-context-1");
  });
});

describe("the usage section's honesty", () => {
  it("names the engine's usage ledger as the source of a reading", () => {
    renderPage({ usage: READY_USAGE });

    expect(screen.getByTestId("context-usage-source").textContent).toBe(
      en["page.context.usage.source"],
    );
  });

  it("names the same source when the ledger has not answered yet", () => {
    renderPage({ usage: { status: "empty" } });

    expect(screen.getByTestId("context-usage-source").textContent).toBe(
      en["page.context.usage.source"],
    );
  });

  it("names the same source on a failed read, beside the engine's sentence", () => {
    renderPage({ usage: { status: "error", detail: "the engine refused the read" } });

    expect(screen.getByTestId("context-usage-source").textContent).toBe(
      en["page.context.usage.source"],
    );
    expect(screen.getByText("the engine refused the read")).toBeTruthy();
  });

  it("names the agent dimension and states that no run dimension is recorded", () => {
    renderPage({ usage: READY_USAGE });

    expect(screen.getByTestId("context-usage-dimension").textContent).toBe(
      en["page.context.usage.dimension"],
    );
    // `READY_USAGE.includesPerRun` is null: this build's ledger keeps a session
    // id but records no run id, so the missing dimension is stated rather than
    // drawn as an empty table.
    expect(screen.getByTestId("context-usage-run-dimension").textContent).toBe(
      en["page.context.usage.runsUnrecorded"],
    );
  });

  it("states per-run inclusion when the host can answer", () => {
    renderPage({ usage: { ...READY_USAGE, includesPerRun: true } });

    expect(screen.getByTestId("context-usage-run-dimension").textContent).toBe(
      en["page.context.usage.runsIncluded"],
    );
  });

  it("states per-run exclusion when the host can answer", () => {
    renderPage({ usage: { ...READY_USAGE, includesPerRun: false } });

    expect(screen.getByTestId("context-usage-run-dimension").textContent).toBe(
      en["page.context.usage.runsExcluded"],
    );
  });

  it("says the ledger has not answered instead of claiming no usage", () => {
    renderPage({ usage: { status: "empty" } });

    expect(screen.getByText(en["page.context.usage.empty"])).toBeTruthy();
    expect(screen.getByText(en["page.context.usage.emptyHint"])).toBeTruthy();
    // A never-read state is not a zero measurement, so no figure is drawn.
    expect(screen.queryByText("0 tokens")).toBeNull();
  });

  it("keeps an all-zero reading as a measurement, not as a missing one", () => {
    renderPage({
      usage: {
        status: "ready",
        total: 0,
        includesPerRun: null,
        buckets: { prompt: 0, cachedInput: 0, cacheWrite: 0, completion: 0 },
        cost: null,
      },
    });

    // The engine answered with zeros, so the figure is shown as it answered;
    // the empty arm belongs to "nothing answered", not to this.
    expect(screen.getAllByText("0 tokens").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("context-usage-empty")).toBeNull();
  });

  it("states an unpriced reading instead of drawing a free one", () => {
    renderPage({ usage: { ...READY_USAGE, cost: null } });

    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
    expect(screen.getByTestId("context-usage-unbilled").textContent).toBe(
      en["page.context.usage.unbilled"],
    );
  });

  it("states a zero-priced reading the same way, never as a zero cost", () => {
    renderPage({ usage: { ...READY_USAGE, cost: 0 } });

    expect(screen.queryByTestId("context-usage-cost")).toBeNull();
    expect(screen.getByTestId("context-usage-unbilled").textContent).toBe(
      en["page.context.usage.unbilled"],
    );
  });

  it("does not explain a price it did show", () => {
    renderPage({ usage: READY_USAGE });

    expect(screen.queryByTestId("context-usage-unbilled")).toBeNull();
  });

  it("renders the 4-week heatmap on Overview and switches to Detail cost & 14-day history", async () => {
    const user = userEvent.setup();
    const now = new Date();
    const year = String(now.getFullYear()).padStart(4, "0");
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    const tsHour = `${year}-${month}-${day}T10`;

    renderPage({
      usage: {
        ...READY_USAGE,
        turns: 4,
        steps: 7,
        reasoning: 2,
        wallMs: 3200,
        apiMs: 1800,
        costBreakdown: {
          input: 0.00123,
          cacheRead: 0.00045,
          cacheWrite: 0.00067,
          output: 0.00234,
          total: 0.00469,
        },
        hourlyBuckets: [
          {
            tsHour,
            turns: 4,
            steps: 7,
            prompt: 10,
            cachedInput: 2,
            cacheWrite: 3,
            completion: 4,
            reasoning: 2,
            wallMs: 3200,
            apiMs: 1800,
            cost: {
              input: 0.00123,
              cacheRead: 0.00045,
              cacheWrite: 0.00067,
              output: 0.00234,
              total: 0.00469,
            },
          },
        ],
      },
    });

    expect(screen.getByTestId("context-usage-heatmap")).toBeTruthy();
    expect(screen.getByTestId("context-usage-buckets-bar").textContent).toContain(
      en["page.context.usage.prompt"],
    );
    expect(screen.queryByTestId("context-usage-cost-table")).toBeNull();

    await user.click(screen.getByTestId("context-usage-tab-detail"));

    expect(screen.getByTestId("context-usage-detail-bar")).toBeTruthy();
    expect(screen.getByTestId("context-usage-cost-table").textContent).toContain("$ 0.00123");
    expect(screen.getByTestId("context-usage-history").textContent).toContain(`${month}-${day}`);
  });

  it("allows proportion bar segments to shrink for gaps and omits copy on very narrow slices", () => {
    renderPage({
      usage: {
        status: "ready",
        total: 1000,
        includesPerRun: null,
        buckets: { prompt: 78, cachedInput: 912, cacheWrite: 0, completion: 10 },
      },
    });

    const bar = screen.getByTestId("context-usage-buckets-bar");
    const segments = [...bar.querySelectorAll<HTMLElement>(".ui-stacked-bar__segment")];
    // 3 non-zero slices (prompt 7.8%, cachedInput 91.2%, completion 1.0%)
    expect(segments).toHaveLength(3);
    // 1.0% slice gets no embedded copy text, while retaining native tooltip title.
    expect(segments[2]?.textContent).toBe("");
    expect(segments[2]?.getAttribute("title")).toContain("10 tokens");

    expect(CONTEXT_PAGE_CSS).toContain("flex: 0 1 auto;");
    expect(CONTEXT_PAGE_CSS).toContain("padding: 0;");
  });
});
