/**
 * Assembling a theme into CSS text, and the runtime injection that applies it.
 *
 * The output is a plain string, not a `?raw` CSS import and not a bundler
 * plugin. Two measured facts forced that choice:
 *
 * - `?inline` / `?raw` return an empty string under the default vitest config, so
 *   a test that asserts on token values would silently assert on nothing;
 * - the package ships TypeScript source with no bundler (the requirement rules
 *   one out), so anything that depends on a CSS loader is unusable downstream
 *   until the consuming app picks a bundler.
 *
 * A string works in jsdom, in a real browser and in a downstream static
 * stylesheet -- the host can serialise `themeCss()` to a file at build time if it
 * prefers, and the slot semantics do not change.
 */

import { FONT_SCALE_TOKENS, SCALE_TOKENS, REDUCED_MOTION_CSS } from "./scales.js";
import { DARK_HIGH, DARK_NORMAL, LIGHT_HIGH, LIGHT_NORMAL, type Palette } from "./palettes.js";
import { THEME_PRESET_TOKENS } from "./presets.js";
import {
  DEFAULT_FONT_SCALE,
  DEFAULT_THEME_PRESET,
  FONT_SCALES,
  FONT_SCALE_ATTRIBUTE,
  THEME_CONTRAST_ATTRIBUTE,
  THEME_MODE_ATTRIBUTE,
  THEME_PRESETS,
  THEME_PRESET_ATTRIBUTE,
  type FontScale,
  type ThemeAttrs,
  type ThemePreset,
  type TokenName,
  themeKey,
} from "./slots.js";

/** One theme: its palette plus the shared scales. */
export interface Theme {
  attrs: ThemeAttrs;
  tokens: Record<TokenName, string>;
}

/**
 * The four themes, keyed `mode/contrast`.
 *
 * Built by spreading the shared scales into each palette, so a theme can only be
 * wrong about colour: the scales are the same object values in all four.
 *
 * @returns all four themes
 */
function buildThemes(): Record<string, Theme> {
  /**
   * @param palette colour values
   * @param attrs theme combination
   * @returns the assembled theme
   */
  function assemble(palette: Palette, attrs: ThemeAttrs): Theme {
    return {
      attrs,
      tokens: { ...SCALE_TOKENS, ...palette } as Record<TokenName, string>,
    };
  }

  return {
    [themeKey({ mode: "light", contrast: "normal" })]: assemble(LIGHT_NORMAL, {
      mode: "light",
      contrast: "normal",
    }),
    [themeKey({ mode: "light", contrast: "high" })]: assemble(LIGHT_HIGH, {
      mode: "light",
      contrast: "high",
    }),
    [themeKey({ mode: "dark", contrast: "normal" })]: assemble(DARK_NORMAL, {
      mode: "dark",
      contrast: "normal",
    }),
    [themeKey({ mode: "dark", contrast: "high" })]: assemble(DARK_HIGH, {
      mode: "dark",
      contrast: "high",
    }),
  };
}

/** All four themes, keyed by `themeKey()`. */
export const THEMES: Readonly<Record<string, Theme>> = buildThemes();

/**
 * The default theme.
 *
 * Light/normal rather than following `prefers-color-scheme`: the host decides,
 * because the host owns the window chrome and follows the OS itself. A renderer
 * package guessing from a media query would disagree with its own shell.
 */
export const DEFAULT_THEME: ThemeAttrs = { mode: "light", contrast: "normal" };

/**
 * Render one theme as a CSS rule.
 *
 * The selector is the two attributes on `:root`. Both are required, so a tree
 * that sets only one gets no theme at all rather than a half-applied one -- a
 * loud failure in the form of unstyled content, which is easier to notice than a
 * silently wrong colour.
 *
 * @param theme theme to render
 * @returns a CSS rule
 */
export function themeRule(theme: Theme): string {
  const selector =
    `:root[${THEME_MODE_ATTRIBUTE}="${theme.attrs.mode}"]` +
    `[${THEME_CONTRAST_ATTRIBUTE}="${theme.attrs.contrast}"]`;

  const declarations = Object.entries(theme.tokens)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");

  return `${selector} {\n${declarations}\n}`;
}

/**
 * Render the density overrides for one theme combination.
 *
 * The selector repeats **all three** attributes, not just the density one. This
 * is the whole trap of the axis: a theme rule has `:root` plus two attribute
 * selectors, so `:root[data-font-scale="s"]` is less specific and loses to the
 * rule it is meant to correct regardless of source order -- the attribute would
 * appear to do nothing. Repeating the theme attributes gives the override a
 * higher specificity than the rule it layers on (three attributes against two),
 * and emitting it afterwards keeps the layering readable in the emitted text
 * rather than leaving the win to arithmetic a reader has to redo.
 *
 * @param theme theme combination the overrides are layered on
 * @returns one rule per non-medium step, in scale order
 */
function fontScaleRules(theme: Theme): string[] {
  const rules: string[] = [];

  for (const scale of FONT_SCALES) {
    const declarations = Object.entries(FONT_SCALE_TOKENS[scale])
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => `  ${name}: ${value};`);

    // Medium is the base, so it contributes no rule at all. An empty rule would
    // be dead CSS, and a rule that repeated the base values would be a copy that
    // can drift from the scale it is supposed to match.
    if (declarations.length === 0) continue;

    const selector =
      `:root[${THEME_MODE_ATTRIBUTE}="${theme.attrs.mode}"]` +
      `[${THEME_CONTRAST_ATTRIBUTE}="${theme.attrs.contrast}"]` +
      `[${FONT_SCALE_ATTRIBUTE}="${scale}"]`;

    rules.push(`${selector} {\n${declarations.join("\n")}\n}`);
  }

  return rules;
}

/**
 * Render tone-preset overrides for one theme combination.
 *
 * Uses the same three-attribute specificity pattern as {@link fontScaleRules}
 * so the preset wins over the two-attribute base theme rule without touching
 * the four base palettes.
 *
 * @param theme theme combination the preset layers on
 * @returns one rule per non-default preset, in preset order
 */
function themePresetRules(theme: Theme): string[] {
  const rules: string[] = [];
  const key = themeKey(theme.attrs);

  for (const preset of THEME_PRESETS) {
    const overrides = THEME_PRESET_TOKENS[preset][key];

    if (overrides === undefined) continue;

    const declarations = Object.entries(overrides)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => `  ${name}: ${value};`);

    if (declarations.length === 0) continue;

    const selector =
      `:root[${THEME_MODE_ATTRIBUTE}="${theme.attrs.mode}"]` +
      `[${THEME_CONTRAST_ATTRIBUTE}="${theme.attrs.contrast}"]` +
      `[${THEME_PRESET_ATTRIBUTE}="${preset}"]`;

    rules.push(`${selector} {\n${declarations.join("\n")}\n}`);
  }

  return rules;
}

/**
 * Base rules that make a theme actually visible.
 *
 * Tokens on their own only define variables. Nothing paints them, so a document
 * with `data-theme="dark"` and no base rule keeps a white page with dark
 * components -- which is what a screenshot of the four-combination page showed:
 * the *components* switched and the page did not, because `body` has a default
 * background from the user agent and none of our rules touched it.
 *
 * This is the minimum needed for a combination to be usable: the page surface, the
 * text colour, and the font. Everything else stays with the components, so a host
 * that wants its own page chrome can override these two rules and lose nothing.
 */
const BASE_CSS = `
body {
  margin: 0;
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  /* Unitless so line height follows each element's own font size, which is what
     makes the same control the same height in Chinese and in English. */
  line-height: var(--ui-font-lineHeight-2);
}
`;

/**
 * Render all four themes, the density overrides and the reduced-motion override
 * as one stylesheet.
 *
 * Sorted by theme key so the output is byte-stable: a snapshot test can then
 * detect an accidental palette edit, which a hash-ordered object would hide. The
 * density rules follow the same order, one scale at a time, so the whole text is
 * deterministic.
 *
 * @returns CSS text
 */
export function themeCss(): string {
  const themes = Object.keys(THEMES)
    .sort()
    .map((key) => {
      const theme = THEMES[key];

      if (theme === undefined) {
        throw new Error(`theme missing for key ${key}`);
      }

      return theme;
    });

  const rules = themes.map((theme) => themeRule(theme));

  const presetRules = themes.flatMap((theme) => themePresetRules(theme));

  // Density and preset overrides come after every theme rule: at equal
  // specificity the last matching declaration wins, and three attributes win
  // over two. Before the reduced-motion block, because that one only zeroes
  // motion durations and should stay the final word on them.
  const scaleRules = themes.flatMap((theme) => fontScaleRules(theme));

  // Base rules first: they read the variables, so they must come after the
  // declarations in cascade order at equal specificity -- and a `body` rule is
  // less specific than anything scoped to `:root`, so order does not matter for
  // correctness, only for readability.
  return [BASE_CSS, ...rules, ...presetRules, ...scaleRules, REDUCED_MOTION_CSS].join("\n\n");
}

/** Marks the style element this module owns, so injection stays idempotent. */
const STYLE_ELEMENT_ID = "haruyuki-ui-tokens";

/**
 * Insert the token stylesheet into a document, once.
 *
 * Idempotent by id: calling it twice must not append a second copy, because a
 * duplicate sheet doubles every declaration and makes the cascade order between
 * the two copies undefined. Re-calling after the host removed the element
 * restores it, which is why the check is for the element rather than a boolean.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element that holds the tokens
 */
export function installTokens(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("installTokens needs a Document; none was passed and none is ambient");
  }

  const existing = target.getElementById(STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = themeCss();
  target.head.appendChild(style);

  // Apply the default combination when the document does not already carry one.
  //
  // Without this the sheet installs but resolves to nothing: every rule is scoped
  // to `[data-theme][data-contrast]`, so a document with neither attribute matches
  // no rule and every token reads as an empty string. The failure is silent and
  // total -- components render with browser default fonts and zero padding, which
  // looks like "the CSS was never loaded" rather than "one attribute is missing".
  // Found in a real browser; jsdom cannot see it because it does not apply
  // stylesheets at all.
  //
  // A host that wants a different theme calls `applyTheme` afterwards, which
  // overwrites these; a host that wants none of this can remove the attributes.
  if (
    !target.documentElement.hasAttribute(THEME_MODE_ATTRIBUTE) &&
    !target.documentElement.hasAttribute(THEME_CONTRAST_ATTRIBUTE)
  ) {
    applyTheme(DEFAULT_THEME, target);
  }

  // The density axis needs the same treatment, for a quieter reason. No rule is
  // scoped to the attribute alone, so a document without it simply matches the
  // base declarations -- which happen to be the medium step today. Writing the
  // attribute makes that behaviour depend on the explicit default rather than on
  // the base values staying put, and it gives a later preference store something
  // to change instead of something to create.
  if (!target.documentElement.hasAttribute(FONT_SCALE_ATTRIBUTE)) {
    applyFontScale(DEFAULT_FONT_SCALE, target);
  }

  if (!target.documentElement.hasAttribute(THEME_PRESET_ATTRIBUTE)) {
    applyThemePreset(DEFAULT_THEME_PRESET, target);
  }

  return style;
}

/**
 * Select a theme by setting the two attributes on the document root.
 *
 * Switching does not rewrite the stylesheet: all four rules are already present
 * and the attribute selector picks one. That keeps a theme change to two
 * attribute writes, which is cheap enough to do on a keystroke and cannot leave
 * a half-written sheet behind.
 *
 * @param attrs theme to activate
 * @param doc target document, defaults to the ambient one
 */
export function applyTheme(attrs: ThemeAttrs, doc?: Document): void {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("applyTheme needs a Document; none was passed and none is ambient");
  }

  const root = target.documentElement;
  root.setAttribute(THEME_MODE_ATTRIBUTE, attrs.mode);
  root.setAttribute(THEME_CONTRAST_ATTRIBUTE, attrs.contrast);
}

/**
 * Read the theme currently applied to a document.
 *
 * Falls back to {@link DEFAULT_THEME} when an attribute is missing or holds an
 * unknown value, so a host that never calls `applyTheme` still renders in a
 * defined theme instead of an unstyled tree.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the active theme combination
 */
export function readTheme(doc?: Document): ThemeAttrs {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    return DEFAULT_THEME;
  }

  const mode = target.documentElement.getAttribute(THEME_MODE_ATTRIBUTE);
  const contrast = target.documentElement.getAttribute(THEME_CONTRAST_ATTRIBUTE);

  return {
    mode: mode === "dark" ? "dark" : "light",
    contrast: contrast === "high" ? "high" : "normal",
  };
}

/**
 * Select a font density by setting the attribute on the document root.
 *
 * Like theme switching, this writes one attribute and does not touch the
 * stylesheet: the override rules for every non-medium step are already present
 * and the selector picks one, so a density change cannot leave a half-written
 * sheet behind.
 *
 * @param scale step to activate
 * @param doc target document, defaults to the ambient one
 */
export function applyFontScale(scale: FontScale, doc?: Document): void {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("applyFontScale needs a Document; none was passed and none is ambient");
  }

  target.documentElement.setAttribute(FONT_SCALE_ATTRIBUTE, scale);
}

/**
 * Read the font density currently applied to a document.
 *
 * A missing attribute and an unrecognised value both read as
 * {@link DEFAULT_FONT_SCALE}: the base scale is medium, so this is the value the
 * stylesheet already resolves to, and a host that never calls `applyFontScale`
 * must not fall through to an unstyled tree.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the active density step
 */
export function readFontScale(doc?: Document): FontScale {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    return DEFAULT_FONT_SCALE;
  }

  const value = target.documentElement.getAttribute(FONT_SCALE_ATTRIBUTE);

  // A loop rather than a cast: the attribute is untyped input, and comparing it
  // against the declared list is what turns an unknown string into the default.
  for (const scale of FONT_SCALES) {
    if (scale === value) return scale;
  }

  return DEFAULT_FONT_SCALE;
}

/**
 * Select a tone preset by setting the attribute on the document root.
 *
 * @param preset tone preset to activate
 * @param doc target document, defaults to the ambient one
 */
export function applyThemePreset(preset: ThemePreset, doc?: Document): void {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("applyThemePreset needs a Document; none was passed and none is ambient");
  }

  target.documentElement.setAttribute(THEME_PRESET_ATTRIBUTE, preset);
}

/**
 * Read the tone preset currently applied to a document.
 *
 * Falls back to {@link DEFAULT_THEME_PRESET} when the attribute is missing or
 * holds an unrecognised value.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the active tone preset
 */
export function readThemePreset(doc?: Document): ThemePreset {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    return DEFAULT_THEME_PRESET;
  }

  const value = target.documentElement.getAttribute(THEME_PRESET_ATTRIBUTE);

  for (const preset of THEME_PRESETS) {
    if (preset === value) return preset;
  }

  return DEFAULT_THEME_PRESET;
}
