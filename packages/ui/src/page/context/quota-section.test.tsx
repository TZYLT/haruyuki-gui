/**
 * The quota section as a drawing, one state at a time.
 *
 * The four states a reader must be able to tell apart are the point of these
 * cases, and each is asserted as a claim rather than as styling:
 *
 * - **a measured window** prints the figures the engine reported, and its reset
 *   instant stays in a `<time>` element so the fact survives the formatting;
 * - **an unknown ceiling** prints the figures it has and *names* the missing one:
 *   no percentage is invented, and no zero is drawn for a figure nobody measured;
 * - **an account that is not metered** gets one sentence and no window block,
 *   because an empty window list is an answer rather than an empty picture;
 * - **"not connected" and "this target cannot serve it"** draw no number at all,
 *   so a surface that could not read the account never looks like an idle one.
 *
 * The switch case is the page's own honesty rule at the section's scale: a state
 * that replaces another must not leave the previous account's figures on screen.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type { ContextPageInjection, UsageState } from "./contract.js";
import { ContextPageProvider } from "./provider.js";
import type { ContextQuotaState, QuotaReading, QuotaWindow } from "./quota.js";
import { QuotaSection } from "./quota-section.js";

/** One reset instant, in the epoch seconds the payload carries. */
const RESETS_AT = 1767225600;

/** The ISO spelling of {@link RESETS_AT}. */
const RESETS_AT_ISO = "2026-01-01T00:00:00.000Z";

/**
 * One window.
 *
 * @param overrides members to replace
 * @returns the window
 */
function window(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
  return {
    label: "5h",
    usedPercent: 58,
    windowDurationMins: 300,
    resetsAt: RESETS_AT,
    ...overrides,
  };
}

/**
 * One reading.
 *
 * @param overrides members to replace
 * @returns the reading
 */
function reading(overrides: Partial<QuotaReading> = {}): QuotaReading {
  return {
    providerName: "chatgpt",
    planType: "plus",
    limitReached: false,
    rateLimitReachedType: null,
    primary: window(),
    secondary: window({ label: "weekly", usedPercent: 12, windowDurationMins: 10080 }),
    additional: [],
    credits: null,
    individualLimit: null,
    ...overrides,
  };
}

/** The injection the section needs above it; the rest is the page's own. */
const INJECTION: ContextPageInjection = {
  reading: { status: "empty" },
  usage: { status: "hidden" } satisfies UsageState,
  compaction: null,
};

/**
 * Render the section inside the page's injection boundary.
 *
 * @param quota the state to draw
 * @param overrides injection fields to replace
 * @param onRetry the host's re-read, when it has one
 * @returns the render result
 */
function renderSection(
  quota: ContextQuotaState,
  overrides: Partial<ContextPageInjection> = {},
  onRetry?: () => void,
) {
  return render(
    <LocaleProvider locale="en">
      <ContextPageProvider value={{ ...INJECTION, ...overrides }}>
        <QuotaSection quota={quota} {...(onRetry === undefined ? {} : { onRetry })} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

describe("the quota section's measured state", () => {
  it("prints the reported figures and keeps the reset instant in a time element", () => {
    renderSection({ status: "ready", reading: reading() });

    expect(screen.getByTestId("context-quota-ready")).toBeTruthy();
    expect(screen.getByTestId("context-quota-plan").textContent).toContain("plus");
    expect(screen.getByText("58%")).toBeTruthy();
    expect(screen.getByText("5 h")).toBeTruthy();

    const reset = screen.getAllByTestId("context-quota-reset")[0];

    expect(reset?.tagName).toBe("TIME");
    expect(reset?.getAttribute("dateTime")).toBe(RESETS_AT_ISO);
  });

  it("prints no complement of a reported share", () => {
    renderSection({ status: "ready", reading: reading() });

    // 58% used is reported; 42% remaining would be this page's arithmetic, and the
    // window payload carries no remaining figure to draw.
    expect(screen.queryByText("42%")).toBeNull();
  });

  it("draws one block per window, named", () => {
    renderSection({ status: "ready", reading: reading() });

    const windows = screen.getAllByTestId("context-quota-window");

    expect(windows).toHaveLength(2);
    expect(windows[0]?.textContent).toContain("5h");
    expect(windows[1]?.textContent).toContain("weekly");
  });

  it("names the credits and the spend limit the account reported", () => {
    renderSection({
      status: "ready",
      reading: reading({
        credits: { unlimited: true, availableCount: 3, balance: "12.50" },
        individualLimit: { limit: "100", used: "20", remainingPercent: 80, resetsAt: RESETS_AT },
      }),
    });

    expect(screen.getByTestId("context-quota-credits").textContent).toContain("Unlimited");
    expect(screen.getByTestId("context-quota-credits").textContent).toContain("3 available");
    expect(screen.getByTestId("context-quota-individual-limit").textContent).toContain("20 of 100");
    expect(screen.getByTestId("context-quota-individual-limit").textContent).toContain(
      "80% remaining",
    );
  });

  it("marks a reached limit without replacing any figure", () => {
    renderSection({
      status: "ready",
      reading: reading({ limitReached: true, rateLimitReachedType: "weekly" }),
    });

    expect(screen.getByTestId("context-quota-limit-reached")).toBeTruthy();
    expect(screen.getByTestId("context-quota-rate-limit").textContent).toContain(
      "Limited by weekly",
    );
    expect(screen.getByText("58%")).toBeTruthy();
  });
});

describe("the quota section's unknown ceiling", () => {
  it("names the withheld percentage and still draws the reset instant", () => {
    renderSection({
      status: "ready",
      reading: reading({ primary: window({ usedPercent: null }) }),
    });

    const primary = screen.getAllByTestId("context-quota-window")[0];

    expect(primary?.textContent).toContain("Not reported");
    expect(screen.getAllByTestId("context-quota-reset")[0]?.getAttribute("dateTime")).toBe(
      RESETS_AT_ISO,
    );
    // No share was reported, so neither the used nor the remaining figure may be
    // drawn for that window: a 0% would be a measurement nothing made.
    expect(primary?.textContent).not.toContain("0%");
  });

  it("prints no percentage when every window withheld it, and still draws the names", () => {
    renderSection({
      status: "ready",
      reading: reading({
        primary: window({ usedPercent: null }),
        secondary: window({ label: "weekly", usedPercent: null, resetsAt: null }),
      }),
    });

    expect(screen.queryAllByText(/%/)).toHaveLength(0);
    expect(screen.getAllByTestId("context-quota-window")).toHaveLength(2);
  });

  it("says no window came with a complete figure while still drawing what arrived", () => {
    const { unmount } = renderSection({
      status: "ready",
      reading: reading({ primary: window({ usedPercent: null }) }),
    });

    // This fixture has one measured window, so it must not claim incompleteness.
    expect(screen.queryByTestId("context-quota-incomplete")).toBeNull();
    unmount();

    renderSection({
      status: "ready",
      reading: reading({
        primary: window({ usedPercent: null }),
        secondary: window({ label: "weekly", usedPercent: null, resetsAt: null }),
      }),
    });

    expect(screen.getByTestId("context-quota-incomplete")).toBeTruthy();
    expect(screen.getAllByTestId("context-quota-window")).toHaveLength(2);
  });
});

describe("the quota section's unmetered account", () => {
  it("states that there is no metered window and draws no window block", () => {
    renderSection({
      status: "ready",
      reading: reading({ primary: null, secondary: null, additional: [] }),
    });

    expect(screen.getByTestId("context-quota-unbilled")).toBeTruthy();
    expect(screen.queryAllByTestId("context-quota-window")).toHaveLength(0);
    expect(screen.queryAllByText(/%/)).toHaveLength(0);
  });
});

describe("the quota section's two no-figure answers", () => {
  it("names a missing account and draws no number", () => {
    const { container } = renderSection({
      status: "unavailable",
      reason: "not-connected",
      detail: "No local ChatGPT OAuth provider is connected.",
    });

    expect(screen.getByTestId("context-quota-unavailable-title").textContent).toContain(
      "No ChatGPT account is connected",
    );
    expect(screen.getByTestId("context-quota-unavailable-detail").textContent).toContain(
      "No local ChatGPT OAuth provider is connected.",
    );
    expect(container.querySelector("time")).toBeNull();
    expect(container.textContent).not.toContain("%");
  });

  it("names a target that cannot serve the read and draws no number", () => {
    renderSection({
      status: "unavailable",
      reason: "unsupported-target",
      detail: "This target cannot report ChatGPT usage.",
    });

    expect(screen.getByTestId("context-quota-unavailable-title").textContent).toContain(
      "cannot report plan quota",
    );
    expect(screen.getByTestId("context-quota-unavailable").getAttribute("data-reason")).toBe(
      "unsupported-target",
    );
    expect(screen.getByTestId("context-quota").getAttribute("data-status")).toBe("unavailable");
  });

  it("draws nothing at all when the host has no route", () => {
    const { container } = renderSection({ status: "hidden" });

    expect(container.firstChild).toBeNull();
  });

  it("offers the host's retry on a transport failure and names the error", async () => {
    const onRetry = vi.fn();

    renderSection({ status: "error", detail: "The socket closed." }, {}, onRetry);

    expect(screen.getByTestId("context-quota-error").textContent).toContain("The socket closed.");

    await userEvent.click(screen.getByRole("button"));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("the quota section across a state switch", () => {
  it("does not leave the previous account's figures on screen", () => {
    const { rerender } = renderSection({ status: "ready", reading: reading() });

    expect(screen.getByText("58%")).toBeTruthy();

    rerender(
      <LocaleProvider locale="en">
        <ContextPageProvider value={INJECTION}>
          <QuotaSection
            quota={{
              status: "unavailable",
              reason: "not-connected",
              detail: "No local ChatGPT OAuth provider is connected.",
            }}
          />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(screen.queryByText("58%")).toBeNull();
    expect(screen.queryByTestId("context-quota-ready")).toBeNull();
    expect(screen.queryAllByTestId("context-quota-window")).toHaveLength(0);
  });

  it("redraws from the new reading rather than keeping the old one", () => {
    const { rerender } = renderSection({ status: "ready", reading: reading() });

    expect(screen.getByText("58%")).toBeTruthy();

    rerender(
      <LocaleProvider locale="en">
        <ContextPageProvider value={INJECTION}>
          <QuotaSection
            quota={{
              status: "ready",
              reading: reading({
                primary: window({ usedPercent: 4 }),
                secondary: null,
              }),
            }}
          />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(screen.getByText("4%")).toBeTruthy();
    expect(screen.queryByText("58%")).toBeNull();
    expect(screen.queryByText("weekly")).toBeNull();
  });

  it("uses the injected copy rather than the English default", () => {
    renderSection({ status: "loading" }, { copy: { "page.context.quota.heading": "Kontingent" } });

    expect(screen.getByText("Kontingent")).toBeTruthy();
    expect(screen.queryByText("Plan quota")).toBeNull();
  });

  it("renders Chinese copy under LocaleProvider zh-CN", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <ContextPageProvider value={INJECTION}>
          <QuotaSection quota={{ status: "ready", reading: reading() }} />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(screen.getByText("套餐配额")).toBeTruthy();
    expect(screen.getByText("5 小时")).toBeTruthy();
    expect(screen.queryByText("Plan quota")).toBeNull();
  });
});
