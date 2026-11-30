/**
 * Usage bar tests.
 *
 * The interesting assertions are the refusals. A strip that drew a fill without
 * a ceiling, or announced a percentage it was not given a denominator for, would
 * be the exact failure this component exists to prevent -- and both are states a
 * caller can reach by accident, so both are tested as first-class inputs rather
 * than as error handling.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../i18n/index.js";

import { ensureStyles, COMPONENT_CSS } from "./styles.js";
import { UsageBar } from "./UsageBar.js";

/** The label every case uses; the strip itself never invents one. */
const LABEL = "Context reported for this step";

describe("UsageBar", () => {
  it("draws a meter when a ceiling and a share are both known", () => {
    render(<UsageBar used={23163} limit={1000000} percentage={2.3163} label={LABEL} />);

    const meter = screen.getByRole("meter", { name: LABEL });

    expect(meter.getAttribute("aria-valuemin")).toBe("0");
    expect(meter.getAttribute("aria-valuemax")).toBe("100");
    expect(meter.getAttribute("aria-valuenow")).toBe("2.3163");
    expect(meter.getAttribute("aria-valuetext")).toBe("2.3%");
  });

  it("refuses a percentage when there is no ceiling", () => {
    // The caller passed a percentage anyway. A strip that trusted it would draw
    // a ratio against a denominator nobody supplied.
    const { container } = render(
      <UsageBar used={23163} limit={null} percentage={42} label={LABEL} />,
    );

    expect(screen.queryByRole("meter")).toBeNull();
    expect(container.querySelector(".ui-usage-bar")?.getAttribute("data-known")).toBe("false");
    expect(container.querySelector(".ui-usage-bar__fill")).toBeNull();
  });

  it("refuses a percentage when nothing was measured", () => {
    const { container } = render(
      <UsageBar used={null} limit={1000000} percentage={42} label={LABEL} />,
    );

    expect(screen.queryByRole("meter")).toBeNull();
    expect(container.querySelector(".ui-usage-bar__fill")).toBeNull();
  });

  it("refuses a ceiling of zero rather than dividing by it", () => {
    const { container } = render(<UsageBar used={10} limit={0} percentage={50} label={LABEL} />);

    expect(screen.queryByRole("meter")).toBeNull();
    expect(container.querySelector(".ui-usage-bar__fill")).toBeNull();
  });

  it("hides an unknown strip from assistive technology", () => {
    // With no ratio to announce, the strip is decoration: the page states the
    // absolute figure and says the ceiling is unknown.
    const { container } = render(
      <UsageBar used={10} limit={null} percentage={null} label={LABEL} />,
    );

    expect(container.querySelector(".ui-usage-bar")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("stops the fill at the end of the track when the figure overflows", () => {
    const { container } = render(
      <UsageBar used={1280} limit={1000} percentage={128} label={LABEL} />,
    );

    const fill = container.querySelector<HTMLElement>(".ui-usage-bar__fill");

    expect(fill?.style.width).toBe("100%");
    expect(container.querySelector(".ui-usage-bar")?.getAttribute("data-overflow")).toBe("true");
    // The accessible value keeps the true figure: the visual clamp is only what
    // the track can draw, not what the report said.
    expect(screen.getByRole("meter").getAttribute("aria-valuetext")).toBe("128%");
  });

  it("draws nothing rather than a negative width", () => {
    const { container } = render(<UsageBar used={-5} limit={1000} percentage={-5} label={LABEL} />);

    const fill = container.querySelector<HTMLElement>(".ui-usage-bar__fill");

    expect(fill?.style.width).toBe("0%");
  });

  it("takes its rules from the shared component sheet, injected once", () => {
    ensureStyles(document);
    const sheets = document.querySelectorAll("style").length;

    ensureStyles(document);

    expect(document.querySelectorAll("style").length).toBe(sheets);
    expect(COMPONENT_CSS).toContain(".ui-usage-bar__track");
    // No fallback in a token reference: a missing slot must be visible, not
    // silently replaced by a guess.
    expect(COMPONENT_CSS).not.toMatch(/var\(--ui-[a-zA-Z0-9-]+,/);
    expect(COMPONENT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("styles every class it renders", () => {
    // A class the strip renders and the sheet never names is an unstyled
    // element, and the class-coverage gate only sees literal names; this walks
    // what actually reached the DOM.
    const { container } = render(<UsageBar used={10} limit={100} percentage={10} label={LABEL} />);
    const rendered = new Set(
      [...container.querySelectorAll<HTMLElement>("*")].flatMap((node) => [...node.classList]),
    );

    expect(rendered.size).toBeGreaterThan(0);

    for (const className of rendered) {
      expect(COMPONENT_CSS).toContain(`.${className}`);
    }
  });

  it("is not focusable", () => {
    // A measure is not a control: Tab must skip it.
    const { container } = render(<UsageBar used={10} limit={100} percentage={10} label={LABEL} />);

    expect(container.querySelector(".ui-usage-bar")?.getAttribute("tabindex")).toBeNull();
  });

  it("renders under a locale provider without a catalogue key of its own", () => {
    // The label is the caller's; the component draws no copy at all.
    render(
      <LocaleProvider locale="zh-CN">
        <UsageBar used={10} limit={100} percentage={10} label="上下文" />
      </LocaleProvider>,
    );

    expect(screen.getByRole("meter", { name: "上下文" })).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
  });
});
