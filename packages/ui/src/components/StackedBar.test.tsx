/**
 * Stacked bar tests.
 *
 * The interesting assertions are the two the component exists to enforce: a slice
 * is a share of the *caller's measured total*, never of the slices' own sum, and a
 * value nobody reported is not drawn at all. Both are states a caller can reach
 * by accident, so both are tested as first-class inputs.
 *
 * The colour assertions are about the legend rather than the picture: a bar whose
 * two slices resolve to one token is a bar whose key lies, and nothing in a
 * browser render catches that.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ensureStyles, COMPONENT_CSS } from "./styles.js";
import { SegmentSwatch, StackedBar, STACKED_BAR_TONES } from "./StackedBar.js";

/** The label every case uses; the bar itself invents none. */
const LABEL = "Where the reported total went";

/**
 * The background token a tone is painted with, read from the sheet.
 *
 * Read rather than computed because jsdom performs no cascade: the sheet's text is
 * the fact under test, and it is also the one place the tones are decided.
 *
 * @param tone the tone to look up
 * @returns the token reference, or `null` when the sheet has no such rule
 */
function toneToken(tone: string): string | null {
  // Anchored at the stacked bar's own selectors: other components name
  // `data-tone` too, and an unanchored pattern would read their colours and go
  // green while this one was wrong.
  const pattern = new RegExp(
    `\\.ui-stacked-bar__(?:segment|swatch)\\[data-tone="${tone}"\\][^{]*\\{[^}]*background-color:\\s*(var\\(--ui-[A-Za-z0-9-]+\\))`,
  );

  return pattern.exec(COMPONENT_CSS)?.[1] ?? null;
}

describe("StackedBar", () => {
  it("sizes every slice against the measured total, not against the sum", () => {
    const { container } = render(
      <StackedBar
        slices={[
          { key: "system", tone: "accent", value: 10 },
          { key: "tools", tone: "info", value: 30 },
        ]}
        total={100}
        label={LABEL}
      />,
    );

    const widths = [...container.querySelectorAll<HTMLElement>(".ui-stacked-bar__segment")].map(
      (segment) => segment.style.width,
    );

    // 10% and 30%, not 25% and 75%: the uncovered 60% is the point of the bar.
    expect(widths).toEqual(["10%", "30%"]);
  });

  it("draws a slice for each category, in the caller's order", () => {
    const { container } = render(
      <StackedBar
        slices={[
          { key: "prompt", tone: "accent", value: 25 },
          { key: "cachedInput", tone: "info", value: 25 },
          { key: "cacheWrite", tone: "warning", value: 25 },
          { key: "completion", tone: "success", value: 25 },
        ]}
        total={100}
        label={LABEL}
      />,
    );

    const tones = [...container.querySelectorAll<HTMLElement>(".ui-stacked-bar__segment")].map(
      (segment) => segment.getAttribute("data-tone"),
    );

    expect(tones).toEqual(["accent", "info", "warning", "success"]);
  });

  it("is a picture with an accessible summary, and nothing to focus", () => {
    const { container } = render(
      <StackedBar slices={[{ key: "tools", tone: "info", value: 30 }]} total={100} label={LABEL} />,
    );

    const bar = screen.getByRole("img", { name: LABEL });

    expect(bar).toBe(container.querySelector(".ui-stacked-bar"));
    expect(bar.getAttribute("tabindex")).toBeNull();
    // The label is the caller's; the component prints no text of its own.
    expect(bar.textContent).toBe("");
  });

  it("draws nothing without a measured total", () => {
    const { container } = render(
      <StackedBar
        slices={[{ key: "tools", tone: "info", value: 30 }]}
        total={null}
        label={LABEL}
      />,
    );

    // No denominator, no bar: a strip against an invented whole is the failure
    // this refusal exists to prevent.
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("draws nothing when the total is zero or negative", () => {
    const { container } = render(
      <StackedBar slices={[{ key: "tools", tone: "info", value: 30 }]} total={0} label={LABEL} />,
    );

    expect(container.firstChild).toBeNull();

    const negative = render(
      <StackedBar slices={[{ key: "tools", tone: "info", value: 30 }]} total={-1} label={LABEL} />,
    );

    expect(negative.container.firstChild).toBeNull();
  });

  it("draws nothing when no slice carries a width", () => {
    // Every figure is a measured zero. A bar of zeroes is not an empty bar: it is
    // a claim that the categories were measured and add up to nothing, and the
    // caller's legend says that in words.
    const { container } = render(
      <StackedBar
        slices={[
          { key: "system", tone: "accent", value: 0 },
          { key: "tools", tone: "info", value: 0 },
        ]}
        total={100}
        label={LABEL}
      />,
    );

    expect(container.firstChild).toBeNull();
  });

  it("leaves a zero slice out of the picture while the others keep their widths", () => {
    const { container } = render(
      <StackedBar
        slices={[
          { key: "system", tone: "accent", value: 0 },
          { key: "tools", tone: "info", value: 50 },
        ]}
        total={100}
        label={LABEL}
      />,
    );

    const segments = [...container.querySelectorAll<HTMLElement>(".ui-stacked-bar__segment")];

    expect(segments).toHaveLength(1);
    expect(segments[0]?.getAttribute("data-tone")).toBe("info");
  });

  it("marks an estimate that overruns the total and keeps the true widths", () => {
    const { container } = render(
      <StackedBar
        slices={[
          { key: "a", tone: "accent", value: 60 },
          { key: "b", tone: "info", value: 60 },
        ]}
        total={100}
        label={LABEL}
      />,
    );

    // The track clips, the marker records it, and the widths stay the true shares
    // -- the same treatment `UsageBar` gives a share over 100%.
    expect(container.querySelector(".ui-stacked-bar")?.getAttribute("data-overflow")).toBe("true");
    expect(
      [...container.querySelectorAll<HTMLElement>(".ui-stacked-bar__segment")].map(
        (segment) => segment.style.width,
      ),
    ).toEqual(["60%", "60%"]);
  });

  it("omits the overflow marker when the slices fit", () => {
    const { container } = render(
      <StackedBar slices={[{ key: "a", tone: "accent", value: 60 }]} total={100} label={LABEL} />,
    );

    expect(container.querySelector(".ui-stacked-bar")?.getAttribute("data-overflow")).toBeNull();
  });
});

describe("the stacked bar's tones", () => {
  it("gives every tone a token of its own", () => {
    const tokens = STACKED_BAR_TONES.map((tone) => toneToken(tone));

    for (const token of tokens) expect(token).not.toBeNull();

    // Two tones painting one slot is a legend that cannot be read: the swatches
    // match, so the only thing telling the categories apart is gone.
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it("paints the legend's empty slot without a colour", () => {
    const { container } = render(<SegmentSwatch tone={null} />);
    const swatch = container.firstElementChild;

    expect(swatch?.getAttribute("data-tone")).toBe("empty");
    expect(swatch?.getAttribute("aria-hidden")).toBe("true");
    expect(COMPONENT_CSS).toMatch(
      /\.ui-stacked-bar__swatch\[data-tone="empty"\]\s*\{[^}]*border:\s*1px dashed var\(--ui-color-neutral-3\)/,
    );
    expect(toneToken("empty")).toBeNull();
  });

  it("paints a slice and its swatch from the same rung", () => {
    const { container } = render(
      <>
        <StackedBar
          slices={[{ key: "tools", tone: "info", value: 30 }]}
          total={100}
          label={LABEL}
        />
        <SegmentSwatch tone="info" />
      </>,
    );

    const segment = container.querySelector(".ui-stacked-bar__segment");
    const swatch = container.querySelector(".ui-stacked-bar__swatch");

    expect(segment?.getAttribute("data-tone")).toBe(swatch?.getAttribute("data-tone"));
  });
});

describe("the stacked bar's stylesheet", () => {
  it("names no colour literal and no fallback", () => {
    expect(COMPONENT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(COMPONENT_CSS).not.toMatch(/var\(--ui-[a-zA-Z0-9-]+,/);
  });

  it("styles every class it renders", () => {
    const { container } = render(
      <>
        <StackedBar slices={[{ key: "a", tone: "accent", value: 1 }]} total={2} label={LABEL} />
        <SegmentSwatch tone="info" />
      </>,
    );

    const rendered = new Set(
      [...container.querySelectorAll<HTMLElement>("*")].flatMap((node) => [...node.classList]),
    );

    expect(rendered.size).toBeGreaterThan(0);

    for (const className of rendered) {
      expect(COMPONENT_CSS).toContain(`.${className}`);
    }
  });

  it("is injected with the shared component sheet, once", () => {
    ensureStyles(document);
    const sheets = document.querySelectorAll("style").length;

    ensureStyles(document);

    expect(document.querySelectorAll("style").length).toBe(sheets);
    expect(COMPONENT_CSS).toContain(".ui-stacked-bar__track");
  });
});
