/**
 * Browser entry for the pattern gallery, for screenshots only.
 *
 * Not a demo page and not a shell: no router, no page picker, no persistence, no
 * global hook. It mounts one page inside one box with the display axes taken
 * from the query string, so a capture has exactly one variable per image and a
 * difference between two runs is a difference in the gallery rather than a
 * difference in the harness.
 *
 * Query, every parameter optional and defaulted to the token layer's defaults:
 *
 *   ?theme=light|dark&contrast=normal|high&fontScale=s|m|l
 *
 * An unknown value throws instead of falling back to the default. A typo that
 * silently produced light would put the light theme in a file whose name says
 * dark, and a mislabelled baseline is worse than a harness that refuses to
 * start: every later comparison against that file would be comparing the wrong
 * picture.
 *
 * The axes are applied to the document before the first render and again on
 * every change. The token layer selects a palette by attribute, so a provider
 * whose value moved without the attribute moving would draw controls in one
 * theme inside a page painted in another, and the screenshot would show the
 * disagreement.
 *
 * The provider is the same controlled one the gallery asks for. Its state is a
 * local `useState`: nothing is read from or written to a preference store,
 * because a capture must show what the URL asked for and not what an earlier run
 * happened to leave behind.
 */

import { useCallback, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";

import {
  DisplayPrefsProvider,
  patternsPage,
  type DisplayPrefs,
  type PageProps,
} from "../page/index.js";
import {
  applyFontScale,
  applyTheme,
  DEFAULT_FONT_SCALE,
  DEFAULT_THEME,
  FONT_SCALES,
  installTokens,
  type ThemeContrast,
  type ThemeMode,
} from "../tokens/index.js";

/**
 * The theme modes this entry accepts.
 *
 * Typed against the token layer's union, so a mode the token layer has no rule
 * for cannot be added to this list without failing the type check.
 */
const MODES = ["light", "dark"] as const satisfies readonly ThemeMode[];

/** The two contrast levels, typed for the same reason as {@link MODES}. */
const CONTRASTS = ["normal", "high"] as const satisfies readonly ThemeContrast[];

/**
 * Read one axis from the query string.
 *
 * @param params the parsed query string
 * @param name the parameter name, which is also the word the error names
 * @param allowed the values the axis may hold
 * @param fallback the value an absent parameter means
 * @returns the requested value
 * @throws when the parameter carries a value outside `allowed`
 */
function readAxis<T extends string>(
  params: URLSearchParams,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = params.get(name);

  if (value === null) return fallback;

  const match = allowed.find((candidate) => candidate === value);

  if (match === undefined) {
    throw new Error(`unknown ${name} "${value}"; expected one of ${allowed.join(", ")}`);
  }

  return match;
}

/**
 * The props the page contract hands a mounted page.
 *
 * The gallery reads none of them: it is a reference sheet, not a workspace page.
 * They are supplied because this entry mounts a page through the contract a host
 * uses, rather than through a second and slightly different call shape that would
 * stop compiling the day the contract grows a field.
 */
const PAGE_PROPS: PageProps = Object.freeze({
  instanceId: "patterns-shots",
  params: Object.freeze({}),
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "",
  close: () => undefined,
});

const container = document.getElementById("root");

if (container === null) {
  throw new Error("the pattern gallery shot entry needs a #root element");
}

const params = new URLSearchParams(window.location.search);

const initialPrefs: DisplayPrefs = {
  theme: {
    mode: readAxis(params, "theme", MODES, DEFAULT_THEME.mode),
    contrast: readAxis(params, "contrast", CONTRASTS, DEFAULT_THEME.contrast),
  },
  fontScale: readAxis(params, "fontScale", FONT_SCALES, DEFAULT_FONT_SCALE),
};

// Before the first render: `installTokens` writes the stylesheet and the default
// attributes, and the two calls below replace them with what was asked for. Done
// after the render instead, the page would paint one combination and then the
// requested one, and a screenshot taken in between would be a picture of neither.
installTokens(document);
applyTheme(initialPrefs.theme);
applyFontScale(initialPrefs.fontScale);

const Gallery = patternsPage.component;

/**
 * The gallery over a local display-preference state.
 *
 * @returns the gallery inside the provider it requires
 */
function Shot(): ReactElement {
  const [prefs, setPrefs] = useState<DisplayPrefs>(initialPrefs);

  const onChange = useCallback((next: DisplayPrefs) => {
    applyTheme(next.theme);
    applyFontScale(next.fontScale);
    setPrefs(next);
  }, []);

  return (
    <DisplayPrefsProvider theme={prefs.theme} fontScale={prefs.fontScale} onChange={onChange}>
      <Gallery {...PAGE_PROPS} />
    </DisplayPrefsProvider>
  );
}

createRoot(container).render(<Shot />);
