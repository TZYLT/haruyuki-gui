/**
 * The display preferences a page may read and change: density, theme mode, contrast.
 *
 * Why this lives in the page layer rather than in either shell: the gallery draws
 * controls for the three axes, and a control that imported the desktop's bridge, or
 * the editor's settings API, would be a page that only runs in one host. The seam
 * is a context, so the host decides where values come from and where a change goes;
 * the page only asks.
 *
 * Why the setters belong to the context rather than to the control: a control that
 * called a host function it imported would do something different depending on which
 * shell drew it, and every new axis would be a new host coupling. A page reads
 * `theme` and calls `setTheme`, and the host is where "apply it" and "remember it"
 * are decided.
 *
 * Why `useDisplayPrefs` throws instead of returning a default: a silent fallback
 * would let a page render three switches that change nothing, and the page would
 * look broken rather than misplaced. A host that mounts a page with display controls
 * must provide this context, and a thrown error names that fact at the mount, once,
 * instead of leaving a user clicking dead controls.
 */

import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";

import {
  DEFAULT_FONT_SCALE,
  DEFAULT_THEME,
  DEFAULT_THEME_PRESET,
  type FontScale,
  type ThemeAttrs,
  type ThemePreset,
} from "../tokens/index.js";

/** The display axes, as the token layer defines them. */
export interface DisplayPrefs {
  /** The theme combination currently painted. */
  readonly theme: ThemeAttrs;
  /** The density currently painted. */
  readonly fontScale: FontScale;
  /** The colour tone preset currently painted. */
  readonly themePreset?: ThemePreset;
}

/** What a page sees: the current values plus the axis setters. */
export interface DisplayPrefsContextValue extends DisplayPrefs {
  /** The active colour tone preset, defaulting to {@link DEFAULT_THEME_PRESET}. */
  readonly themePreset: ThemePreset;
  /** Ask the host to switch the theme combination. */
  readonly setTheme: (theme: ThemeAttrs) => void;
  /** Ask the host to switch the density. */
  readonly setFontScale: (fontScale: FontScale) => void;
  /** Ask the host to switch the colour tone preset. */
  readonly setThemePreset: (themePreset: ThemePreset) => void;
}

/**
 * The defaults a page can use when it draws a specimen rather than the live value.
 *
 * Taken from the token layer so there is one definition of "medium", "light"
 * and "neutral": a page that wrote them itself would be a second copy that drifts.
 */
export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = Object.freeze({
  theme: DEFAULT_THEME,
  fontScale: DEFAULT_FONT_SCALE,
  themePreset: DEFAULT_THEME_PRESET,
});

/** The context, private to this module so `useDisplayPrefs` is the only way in. */
const DisplayPrefsContext = createContext<DisplayPrefsContextValue | null>(null);

/** Props of {@link DisplayPrefsProvider}. */
export interface DisplayPrefsProviderProps extends DisplayPrefs {
  /**
   * Called with the next pair when either setter runs.
   *
   * One callback rather than two: the host applies the theme and the density to the
   * same document and remembers them together, so splitting the change in two would
   * let a stored file hold one axis from one moment and another from the next.
   */
  readonly onChange: (next: DisplayPrefs) => void;
  /** The subtree that may read the preferences. */
  readonly children: ReactNode;
}

/**
 * Provide the display preferences to a page subtree.
 *
 * Controlled on purpose: the host owns the value, because it is the host that can
 * persist it and the host whose first paint already happened. The provider only
 * turns a setter into "the current value with one axis replaced", which is the one
 * thing a consumer should not have to repeat per control.
 *
 * @param props the current values, the change callback and the subtree
 * @returns the provider element
 */
export function DisplayPrefsProvider({
  theme,
  fontScale,
  themePreset,
  onChange,
  children,
}: DisplayPrefsProviderProps): ReactElement {
  const value = useMemo<DisplayPrefsContextValue>(
    () => ({
      theme,
      fontScale,
      themePreset: themePreset ?? DEFAULT_THEME_PRESET,
      setTheme: (next) => {
        // A setter that names the axes it does not change keeps the preferences
        // from ever being written as a combination that was never on screen.
        // Omit `themePreset` when the host did not supply one so callers that
        // only track theme and fontScale keep their exact payload shape.
        onChange({
          theme: next,
          fontScale,
          ...(themePreset !== undefined ? { themePreset } : {}),
        });
      },
      setFontScale: (next) => {
        onChange({
          theme,
          fontScale: next,
          ...(themePreset !== undefined ? { themePreset } : {}),
        });
      },
      setThemePreset: (next) => {
        onChange({
          theme,
          fontScale,
          themePreset: next,
        });
      },
    }),
    [theme, fontScale, themePreset, onChange],
  );

  return <DisplayPrefsContext.Provider value={value}>{children}</DisplayPrefsContext.Provider>;
}

/**
 * Read the display preferences when a provider is mounted above, or `null`
 * otherwise.
 *
 * Used by surfaces such as Settings where hosts or isolated tests may mount the
 * page without a display-preferences provider.
 *
 * @returns the context value, or `null` when no provider is present
 */
export function useOptionalDisplayPrefs(): DisplayPrefsContextValue | null {
  return useContext(DisplayPrefsContext);
}

/**
 * Read the display preferences of the surrounding provider.
 *
 * @returns the current pair and the two setters
 * @throws when no provider is above the caller, because a control rendered from a
 *   default would look functional and do nothing
 */
export function useDisplayPrefs(): DisplayPrefsContextValue {
  const value = useContext(DisplayPrefsContext);

  if (value === null) {
    throw new Error(
      "useDisplayPrefs needs a DisplayPrefsProvider above it; a page with display controls cannot work out its host",
    );
  }

  return value;
}
