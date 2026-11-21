// @vitest-environment jsdom
/**
 * The display-preference seam.
 *
 * The point of the module is that a page can offer three display switches without
 * knowing which shell drew it, so the assertions are about the contract a host has
 * to satisfy: the provider is controlled (the value it renders is the value it was
 * given), a setter changes one axis and reports the other unchanged, and the hook
 * refuses to invent a default when no provider exists -- which is the failure that
 * would otherwise ship as three controls that do nothing.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_FONT_SCALE, DEFAULT_THEME } from "../tokens/index.js";

import {
  DEFAULT_DISPLAY_PREFS,
  DisplayPrefsProvider,
  useDisplayPrefs,
  type DisplayPrefs,
} from "./display-prefs.js";

/** The pair the provider is given in these tests. */
const INITIAL: DisplayPrefs = { theme: { mode: "light", contrast: "normal" }, fontScale: "m" };

/**
 * A consumer that reports what it reads and offers one button per setter.
 *
 * Two buttons rather than one, because a single button would not show which setter
 * fired, and the "other axis unchanged" claim is the whole contract of the merge.
 *
 * @returns the consumer's markup
 */
function Probe(): React.ReactElement {
  const { theme, fontScale, setTheme, setFontScale } = useDisplayPrefs();

  return (
    <div>
      <span data-testid="probe-value">{`${theme.mode}/${theme.contrast}/${fontScale}`}</span>
      <button type="button" onClick={() => setTheme({ mode: "dark", contrast: "high" })}>
        dark
      </button>
      <button type="button" onClick={() => setFontScale("l")}>
        large
      </button>
    </div>
  );
}

describe("DisplayPrefsProvider", () => {
  it("hands the current pair to a consumer", () => {
    render(
      <DisplayPrefsProvider {...INITIAL} onChange={vi.fn()}>
        <Probe />
      </DisplayPrefsProvider>,
    );

    expect(screen.getByTestId("probe-value").textContent).toBe("light/normal/m");
  });

  it("reports a theme change with the density left alone", () => {
    const onChange = vi.fn();

    render(
      <DisplayPrefsProvider {...INITIAL} onChange={onChange}>
        <Probe />
      </DisplayPrefsProvider>,
    );

    screen.getByRole("button", { name: "dark" }).click();

    // One callback carrying both axes: a host applies and stores the pair, so a
    // theme-only payload would let the file hold axes from two different moments.
    expect(onChange).toHaveBeenCalledWith({
      theme: { mode: "dark", contrast: "high" },
      fontScale: "m",
    });
  });

  it("reports a density change with the theme left alone", () => {
    const onChange = vi.fn();

    render(
      <DisplayPrefsProvider
        theme={{ mode: "dark", contrast: "high" }}
        fontScale="m"
        onChange={onChange}
      >
        <Probe />
      </DisplayPrefsProvider>,
    );

    screen.getByRole("button", { name: "large" }).click();

    expect(onChange).toHaveBeenCalledWith({
      theme: { mode: "dark", contrast: "high" },
      fontScale: "l",
    });
  });

  it("is controlled: the rendered value is the prop, not what a setter asked for", () => {
    const onChange = vi.fn();

    render(
      <DisplayPrefsProvider {...INITIAL} onChange={onChange}>
        <Probe />
      </DisplayPrefsProvider>,
    );

    screen.getByRole("button", { name: "dark" }).click();

    // A provider that kept its own copy would show the new theme while the host
    // had not applied it, which is how a page and a document come to disagree.
    expect(screen.getByTestId("probe-value").textContent).toBe("light/normal/m");
  });
});

describe("useDisplayPrefs outside a provider", () => {
  it("throws instead of falling back to a default", () => {
    // React prints the render error; the assertion owns the failure, so the noise
    // is silenced rather than left to look like a broken test run.
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      expect(() => render(<Probe />)).toThrow(/DisplayPrefsProvider/);
    } finally {
      error.mockRestore();
    }
  });
});

describe("the default display preferences", () => {
  it("are the token layer's defaults, not a second copy", () => {
    expect(DEFAULT_DISPLAY_PREFS.theme).toEqual(DEFAULT_THEME);
    expect(DEFAULT_DISPLAY_PREFS.fontScale).toBe(DEFAULT_FONT_SCALE);
  });

  it("are frozen, so a consumer cannot change what the next consumer reads", () => {
    expect(Object.isFrozen(DEFAULT_DISPLAY_PREFS)).toBe(true);
  });
});
