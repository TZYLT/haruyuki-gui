// @vitest-environment jsdom
/**
 * Tone-preset tests.
 *
 * Verifies that orthogonal tone presets (`neutral`, `warm`, `snow`) emit
 * three-attribute selectors that outrank the base theme rules, leave `neutral`
 * empty, and read/write `data-theme-preset` cleanly at runtime.
 */

import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_THEME_PRESET,
  THEME_COMBINATIONS,
  THEME_CONTRAST_ATTRIBUTE,
  THEME_MODE_ATTRIBUTE,
  THEME_PRESETS,
  THEME_PRESET_ATTRIBUTE,
  THEME_PRESET_TOKENS,
  applyThemePreset,
  installTokens,
  readThemePreset,
  themeCss,
  themeKey,
} from "./index.js";

afterEach(() => {
  document.documentElement.removeAttribute(THEME_PRESET_ATTRIBUTE);
  document.documentElement.removeAttribute(THEME_MODE_ATTRIBUTE);
  document.documentElement.removeAttribute(THEME_CONTRAST_ATTRIBUTE);
  document.getElementById("haruyuki-ui-tokens")?.remove();
});

describe("tone preset stylesheet", () => {
  it("keeps neutral as the base with no extra override rule", () => {
    expect(THEME_PRESET_TOKENS.neutral).toEqual({});
    expect(themeCss()).not.toContain(`[${THEME_PRESET_ATTRIBUTE}="${DEFAULT_THEME_PRESET}"]`);
  });

  it("emits three-attribute rules for warm and snow across all four themes", () => {
    const css = themeCss();

    for (const attrs of THEME_COMBINATIONS) {
      for (const preset of THEME_PRESETS) {
        const selector =
          `:root[${THEME_MODE_ATTRIBUTE}="${attrs.mode}"]` +
          `[${THEME_CONTRAST_ATTRIBUTE}="${attrs.contrast}"]` +
          `[${THEME_PRESET_ATTRIBUTE}="${preset}"]`;

        if (preset === DEFAULT_THEME_PRESET) {
          expect(css).not.toContain(selector);
        } else {
          expect(css).toContain(selector);
        }
      }
    }
  });

  it("defines overrides for all four theme combinations on warm and snow", () => {
    for (const preset of THEME_PRESETS) {
      if (preset === "neutral") continue;
      for (const attrs of THEME_COMBINATIONS) {
        const overrides = THEME_PRESET_TOKENS[preset][themeKey(attrs)];
        expect(overrides, `${preset} missing ${themeKey(attrs)}`).toBeDefined();
      }
    }
  });
});

describe("tone preset runtime", () => {
  it("writes the attribute and reads it back", () => {
    applyThemePreset("warm", document);

    expect(document.documentElement.getAttribute(THEME_PRESET_ATTRIBUTE)).toBe("warm");
    expect(readThemePreset(document)).toBe("warm");
  });

  it("falls back to neutral when missing or unrecognised", () => {
    expect(readThemePreset(document)).toBe(DEFAULT_THEME_PRESET);

    document.documentElement.setAttribute(THEME_PRESET_ATTRIBUTE, "sepia");
    expect(readThemePreset(document)).toBe(DEFAULT_THEME_PRESET);
  });

  it("installs default preset when absent without overwriting host choice", () => {
    installTokens(document);
    expect(document.documentElement.getAttribute(THEME_PRESET_ATTRIBUTE)).toBe(
      DEFAULT_THEME_PRESET,
    );

    document.getElementById("haruyuki-ui-tokens")?.remove();
    applyThemePreset("snow", document);
    installTokens(document);
    expect(readThemePreset(document)).toBe("snow");
  });
});
