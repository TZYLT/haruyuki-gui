/**
 * Context chip tests.
 *
 * The chip's whole job is one figure the context page also prints, so the cases
 * here are the honesty rules rather than the styling: the percentage must be the
 * page's own text for the same reading, nothing is drawn for a conversation that
 * reported nothing, an unknown ceiling leaves the percentage off, and the digits
 * are shortened only where they would make the chip wide.
 *
 * The parity case renders the real context page from the same view. That is what
 * keeps the chip's rounding from drifting away from the page's: the two texts are
 * compared character for character, not against a literal this file chose.
 */

// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../i18n/index.js";
import { en } from "../i18n/locales/en.js";
import type { ContextPageInjection, ContextPageView } from "../page/context/contract.js";
import { ContextPage } from "../page/context/page.js";
import { ContextPageProvider } from "../page/context/provider.js";
import type { PageProps } from "../page/types.js";

import { ContextChip, contextChip, hasContextFigure } from "./ContextChip.js";
import { COMPONENT_CSS } from "./styles.js";

/** The props the frame would pass to the context page; it reads only params. */
const PAGE_PROPS: PageProps = {
  instanceId: "context-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => {},
  setBadge: () => {},
  openPage: () => "next",
  close: () => {},
};

/**
 * A reading as the engine reports one.
 *
 * @param overrides fields to replace
 * @returns the view
 */
function view(overrides: Partial<ContextPageView> = {}): ContextPageView {
  return {
    tokens: 84_000,
    limit: 128_000,
    source: "agent-config",
    percentage: 65.625,
    parts: null,
    estimated: false,
    ...overrides,
  };
}

/**
 * The page's injection for one reading.
 *
 * @param reading the view to draw
 * @returns the injection
 */
function injection(reading: ContextPageView): ContextPageInjection {
  return {
    reading: { status: "ready", view: reading },
    usage: { status: "hidden" },
    compaction: null,
  };
}

/**
 * Render the chip beside the context page, both from one reading.
 *
 * They share the provider and the locale on purpose: the parity case compares
 * two texts produced from the same object by the same translator.
 *
 * @param reading the view to draw
 * @returns the render result
 */
function renderBoth(reading: ContextPageView) {
  return render(
    <LocaleProvider locale="en">
      <ContextChip view={reading} />
      <ContextPageProvider value={injection(reading)}>
        <ContextPage {...PAGE_PROPS} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

/**
 * The chip's text, or `null` when it drew nothing.
 *
 * @param container the render container
 * @returns its text
 */
function chipText(container: HTMLElement): string | null {
  const chip = container.querySelector(".ui-context-chip");

  return chip === null ? null : chip.textContent;
}

/**
 * The percentage the context page's share section prints.
 *
 * Read from the rendered page rather than recomputed here: a second computation
 * in the test would agree with the chip by construction.
 *
 * @returns the page's percentage text
 */
function pagePercentText(): string | null {
  const share = screen.getByTestId("context-share");
  const label = within(share).getByText(en["page.context.ratio.percentage"]);

  return label.nextElementSibling?.textContent ?? null;
}

/**
 * The percentage the chip printed, without its parentheses.
 *
 * @param text the chip's text
 * @returns the percentage, or `null` when it printed none
 */
function percentIn(text: string): string | null {
  const match = /\(([^()]*)\)$/.exec(text);

  return match?.[1] ?? null;
}

describe("ContextChip", () => {
  it("prints the compact figures and the page's percentage character for character", () => {
    const reading = view({ tokens: 84_000, limit: 128_000 });
    const { container } = renderBoth(reading);
    const text = chipText(container);

    expect(text).not.toBeNull();
    expect(text?.startsWith("84k/128k(")).toBe(true);
    // Four digits and up are shortened; the raw digits never reach the chip.
    expect(text).not.toContain("84000");
    expect(text).not.toContain("128000");

    // The acceptance rule: the chip's percentage is the page's percentage row.
    expect(percentIn(text ?? "")).toBe(pagePercentText());
    expect(percentIn(text ?? "")).toBe("65.6%");
  });

  it("prints nothing for a conversation whose total is zero", () => {
    const { container } = renderBoth(view({ tokens: 0, limit: 128_000 }));

    expect(container.querySelector(".ui-context-chip")).toBeNull();
    expect(hasContextFigure(view({ tokens: 0, limit: 128_000 }))).toBe(false);
  });

  it("prints nothing when the total was not reported", () => {
    const { container } = renderBoth(view({ tokens: null, percentage: null }));

    expect(container.querySelector(".ui-context-chip")).toBeNull();
    expect(hasContextFigure(view({ tokens: null, percentage: null }))).toBe(false);
  });

  it("prints the figure alone when the ceiling is unknown", () => {
    const { container } = renderBoth(view({ tokens: 84_000, limit: null, percentage: null }));
    const text = chipText(container);

    expect(text).toBe("84k");
    // No denominator, no percentage -- and never a zero standing in for one.
    expect(text).not.toContain("%");
    expect(screen.queryByTestId("context-share")).toBeTruthy();
  });

  it("keeps the page's percentage when the reading is over the ceiling", () => {
    const reading = view({ tokens: 160_000, limit: 128_000, percentage: 125 });
    const { container } = renderBoth(reading);
    const text = chipText(container);

    // 125 is the honest reading; clamping it here would disagree with the page.
    expect(percentIn(text ?? "")).toBe("125%");
    expect(percentIn(text ?? "")).toBe(pagePercentText());
  });

  it("shortens a million-token ceiling instead of printing eight digits", () => {
    const { container } = renderBoth(view({ tokens: 1_280_000, limit: 1_000_000 }));

    expect(chipText(container)).toBe("1.3M/1M(128%)");
  });

  it("yields no toolbar slot when there is nothing to draw", () => {
    expect(contextChip(null)).toBeUndefined();
    expect(contextChip(undefined)).toBeUndefined();
    expect(contextChip(view({ tokens: 0 }))).toBeUndefined();
    expect(contextChip(view())).toBeTruthy();
  });
});

describe("the context chip as a control", () => {
  it("is a real button that Tab reaches and Enter runs", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();

    render(
      <LocaleProvider locale="en">
        <ContextChip view={view()} onOpen={onOpen} />
      </LocaleProvider>,
    );

    const chip = screen.getByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) });

    // A native button, not a span wearing a pill: that is what gives the band a
    // tab stop and an Enter/Space activation.
    expect(chip.getAttribute("type")).toBe("button");
    expect(chip.getAttribute("data-testid")).toBe("context-chip");
    // The visible text stays the figure, and the accessible name carries it too:
    // a name that dropped the number would hide the band's one fact from a reader
    // who cannot see it.
    expect(chip.textContent).toBe("84k/128k(65.6%)");
    expect(chip.getAttribute("aria-label")).toContain("84k/128k(65.6%)");
    expect(chip.getAttribute("aria-label")).toContain(en["a11y.contextChip.open"]);

    await user.tab();

    expect(document.activeElement).toBe(chip);

    await user.keyboard("{Enter}");

    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("stays a figure when the surface has nowhere to open", () => {
    const { container } = render(
      <LocaleProvider locale="en">
        <ContextChip view={view()} />
      </LocaleProvider>,
    );

    // No role, no tab stop and no click handler: a button that does nothing is
    // worse than a span that promises nothing.
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector(".ui-context-chip--button")).toBeNull();
    expect(container.querySelector(".ui-context-chip")?.getAttribute("data-testid")).toBeNull();
  });

  it("draws the shared focus ring for the control form", () => {
    // A tab stop whose focus is invisible is a tab stop the reader cannot use.
    expect(COMPONENT_CSS).toContain(".ui-context-chip--button:focus-visible");
    expect(COMPONENT_CSS).toMatch(
      /\.ui-context-chip--button:focus-visible \{[^}]*outline: 2px solid var\(--ui-color-accent-1\)/,
    );
    // The figure form must not gain a hover or focus state it has nothing behind.
    expect(COMPONENT_CSS).not.toMatch(/\.ui-context-chip:hover/);
  });

  it("forwards the destination through the toolbar helper", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();

    render(<LocaleProvider locale="en">{contextChip(view(), onOpen)}</LocaleProvider>);

    await user.click(screen.getByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(contextChip(view(), onOpen)).toBeTruthy();
    expect(contextChip(null, onOpen)).toBeUndefined();
  });

  it("draws the occupancy bar with 3-part segments when parts are reported and omits it without a limit", () => {
    const { container, rerender } = render(
      <LocaleProvider locale="en">
        <ContextChip
          view={view({
            tokens: 45_000,
            limit: 1_000_000,
            percentage: 4.5,
            parts: { system: 10_000, tools: 25_000, messages: 10_000 },
          })}
        />
      </LocaleProvider>,
    );

    const chip = container.querySelector(".ui-context-chip");
    expect(chip?.textContent).toBe("45k/1M(4.5%)");
    expect(chip?.getAttribute("title")).toContain("10k");
    expect(chip?.getAttribute("title")).toContain("25k");

    const segments = [...container.querySelectorAll<HTMLElement>(".ui-context-chip__segment")];
    expect(segments.map((node) => node.getAttribute("data-tone"))).toEqual([
      "accent",
      "info",
      "warning",
    ]);

    rerender(
      <LocaleProvider locale="en">
        <ContextChip view={view({ tokens: 84_000, limit: 128_000, parts: null })} />
      </LocaleProvider>,
    );

    const solidSegments = [...container.querySelectorAll<HTMLElement>(".ui-context-chip__segment")];
    expect(solidSegments).toHaveLength(1);
    expect(solidSegments[0]?.getAttribute("data-tone")).toBe("accent");

    rerender(
      <LocaleProvider locale="en">
        <ContextChip view={view({ tokens: 84_000, limit: null, percentage: null })} />
      </LocaleProvider>,
    );

    expect(container.querySelector(".ui-context-chip__bar")).toBeNull();
    expect(container.querySelector(".ui-context-chip")?.textContent).toBe("84k");
  });
});
