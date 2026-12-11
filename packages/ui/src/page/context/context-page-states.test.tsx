/**
 * The context page as a set of states, and the arm with no conversation bound.
 *
 * The four states are tested as states rather than as styling: what a reader can
 * conclude from each. Loading must not show numbers, empty must say what produces
 * figures, error must quote the engine and reach the host's retry, and unavailable
 * must not look like a conversation that used nothing.
 *
 * The conversation-less arm is here because it is the same question asked from the
 * other side: a tab with nothing to ask still draws the one figure it holds without
 * a conversation. The other locale draws those claims from the Chinese catalogue.
 */

// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";
import { zhCN } from "../../i18n/locales/zh-CN.js";
import type { PageProps } from "../types.js";

import { ContextPage } from "./page.js";
import { ContextPageProvider } from "./provider.js";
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
