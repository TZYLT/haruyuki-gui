/**
 * The display-preference contract.
 *
 * Two things here cannot be checked by reading one file: that the value strings the
 * transport accepts are the ones the renderer's token layer defines, and that both
 * channels are in the one allowlist the preload compares against. A typo in either
 * is invisible until a user's density or theme silently stops surviving a restart,
 * so both are asserted against the real tables rather than copies.
 */

import {
  DEFAULT_FONT_SCALE,
  DEFAULT_THEME,
  DEFAULT_THEME_PRESET,
  FONT_SCALES,
  THEME_COMBINATIONS,
  THEME_PRESETS,
} from "@haruyuki/ui";
import { describe, expect, it } from "vitest";

import {
  BRIDGE_CHANNEL_NAMES,
  CHANNEL_ALLOWLIST,
  PREF_FONT_SCALES,
  PREF_FONT_SCALE_KEY,
  PREF_THEME_CONTRASTS,
  PREF_THEME_CONTRAST_KEY,
  PREF_THEME_MODES,
  PREF_THEME_MODE_KEY,
  PREF_THEME_PRESETS,
  PREF_THEME_PRESET_KEY,
  asPrefFontScale,
  asPrefTheme,
  asPrefThemeContrast,
  asPrefThemeMode,
  asPrefThemePreset,
  guardChannel,
  isPrefFontScale,
  isPrefThemeContrast,
  isPrefThemeMode,
  isPrefThemePreset,
} from "../bridge.js";

describe("the display-preference channels", () => {
  it("are allowlisted, so the preload will pass them through", () => {
    expect(CHANNEL_ALLOWLIST).toContain(BRIDGE_CHANNEL_NAMES.prefsState);
    expect(CHANNEL_ALLOWLIST).toContain(BRIDGE_CHANNEL_NAMES.prefsSave);
  });

  it("pass both the naming grammar and the allowlist guard", () => {
    for (const name of [BRIDGE_CHANNEL_NAMES.prefsState, BRIDGE_CHANNEL_NAMES.prefsSave]) {
      expect(guardChannel(name)).toEqual({ ok: true, channel: "control" });
    }
  });

  it("carry the preference keys the store writes", () => {
    expect(PREF_FONT_SCALE_KEY).toBe("ui.fontScale");
    expect(PREF_THEME_MODE_KEY).toBe("ui.theme.mode");
    expect(PREF_THEME_CONTRAST_KEY).toBe("ui.theme.contrast");
    expect(PREF_THEME_PRESET_KEY).toBe("ui.theme.preset");
  });

  it("use one open key namespace, so a value written by one build is readable by the next", () => {
    for (const key of [
      PREF_FONT_SCALE_KEY,
      PREF_THEME_MODE_KEY,
      PREF_THEME_CONTRAST_KEY,
      PREF_THEME_PRESET_KEY,
    ]) {
      expect(key.startsWith("ui.")).toBe(true);
    }
  });
});

describe("the density values the transport accepts", () => {
  it("are exactly the token layer's three", () => {
    // The renderer applies density through `applyFontScale` and nothing else; this
    // is the drift check that keeps the transport from accepting a string the
    // token layer has no step for.
    expect([...PREF_FONT_SCALES]).toEqual([...FONT_SCALES]);
    expect(PREF_FONT_SCALES).toContain(DEFAULT_FONT_SCALE);
  });

  it("are accepted, and nothing else is", () => {
    for (const value of ["s", "m", "l"]) {
      expect(isPrefFontScale(value)).toBe(true);
      expect(asPrefFontScale(value)).toBe(value);
    }

    for (const value of ["", "s ", "S", "xl", 1, null, undefined, ["s"], { scale: "s" }]) {
      expect(isPrefFontScale(value)).toBe(false);
      expect(asPrefFontScale(value)).toBeNull();
    }
  });
});

describe("the theme values the transport accepts", () => {
  it("are exactly the axes the token layer combines", () => {
    // The renderer applies a theme through `applyTheme` and nothing else. This is
    // the drift check that keeps the transport from accepting an axis value the
    // token layer has no rule for.
    expect([...PREF_THEME_MODES]).toEqual([
      ...new Set(THEME_COMBINATIONS.map((combination) => combination.mode)),
    ]);
    expect([...PREF_THEME_CONTRASTS]).toEqual([
      ...new Set(THEME_COMBINATIONS.map((combination) => combination.contrast)),
    ]);
    expect(PREF_THEME_MODES).toContain(DEFAULT_THEME.mode);
    expect(PREF_THEME_CONTRASTS).toContain(DEFAULT_THEME.contrast);
  });

  it("are accepted per field, and nothing else is", () => {
    for (const value of ["light", "dark"]) {
      expect(isPrefThemeMode(value)).toBe(true);
      expect(asPrefThemeMode(value)).toBe(value);
    }

    for (const value of ["normal", "high"]) {
      expect(isPrefThemeContrast(value)).toBe(true);
      expect(asPrefThemeContrast(value)).toBe(value);
    }

    // The two axes are not interchangeable: a contrast string is not a mode.
    expect(isPrefThemeMode("high")).toBe(false);
    expect(isPrefThemeContrast("dark")).toBe(false);

    for (const value of ["", "Dark", "auto", 1, null, undefined, ["dark"]]) {
      expect(isPrefThemeMode(value)).toBe(false);
      expect(asPrefThemeMode(value)).toBeNull();
      expect(isPrefThemeContrast(value)).toBe(false);
      expect(asPrefThemeContrast(value)).toBeNull();
    }
  });

  it("only reads a theme that names both fields, never a half one", () => {
    expect(asPrefTheme({ mode: "dark", contrast: "high" })).toEqual({
      mode: "dark",
      contrast: "high",
    });

    // A file with one key is "nothing stored", not "the stored half plus a guess":
    // the platform's own combination is the defined answer then.
    for (const value of [
      null,
      undefined,
      "dark",
      {},
      { mode: "dark" },
      { contrast: "high" },
      { mode: "sepia", contrast: "high" },
      { mode: "dark", contrast: 2 },
    ]) {
      expect(asPrefTheme(value)).toBeNull();
    }

    // An extra field is not a rejection: the store keeps keys this build does not
    // know, and refusing the pair because the object carries one would lose the
    // theme on a file a newer build wrote.
    expect(asPrefTheme({ mode: "dark", contrast: "high", extra: true })).toEqual({
      mode: "dark",
      contrast: "high",
    });
  });

  it("accepts only the token layer's tone presets", () => {
    expect([...PREF_THEME_PRESETS]).toEqual([...THEME_PRESETS]);
    expect(PREF_THEME_PRESETS).toContain(DEFAULT_THEME_PRESET);

    for (const value of ["neutral", "warm", "snow"]) {
      expect(isPrefThemePreset(value)).toBe(true);
      expect(asPrefThemePreset(value)).toBe(value);
    }

    for (const value of ["", "warm ", "Warm", "sepia", 1, null, undefined]) {
      expect(isPrefThemePreset(value)).toBe(false);
      expect(asPrefThemePreset(value)).toBeNull();
    }
  });
});
