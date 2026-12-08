import { describe, expect, it, vi } from "vitest";

import { THEMES, THEME_PRESET_TOKENS } from "@haruyuki/ui";

import {
  TITLEBAR_OVERLAY_HEIGHT,
  bootPlatformParams,
  resolveWindowChromeColors,
  syncTitleBarOverlay,
  windowChromeOptions,
} from "../window-chrome.js";

describe("window chrome colour resolution and titlebar overlay", () => {
  it("resolves base theme surface-1, surface-2 and neutral-1 for neutral preset", () => {
    const dark = THEMES["dark/normal"]!.tokens;

    expect(resolveWindowChromeColors({ mode: "dark", contrast: "normal" }, "neutral")).toEqual({
      backgroundColor: dark["--ui-color-surface-1"],
      overlayColor: dark["--ui-color-surface-2"],
      symbolColor: dark["--ui-color-neutral-1"],
    });
  });

  it("layers tone preset overrides over base palette slots", () => {
    const warmLight = THEME_PRESET_TOKENS.warm["light/normal"]!;

    expect(resolveWindowChromeColors({ mode: "light", contrast: "normal" }, "warm")).toEqual({
      backgroundColor: warmLight["--ui-color-surface-1"],
      overlayColor: warmLight["--ui-color-surface-2"],
      symbolColor: warmLight["--ui-color-neutral-1"],
    });

    // dark/high warm inherits neutral-1 from the base palette because the preset leaves it unset.
    const darkHighBase = THEMES["dark/high"]!.tokens;
    const warmDarkHigh = THEME_PRESET_TOKENS.warm["dark/high"]!;
    expect(resolveWindowChromeColors({ mode: "dark", contrast: "high" }, "warm")).toEqual({
      backgroundColor: warmDarkHigh["--ui-color-surface-1"],
      overlayColor: warmDarkHigh["--ui-color-surface-2"],
      symbolColor: darkHighBase["--ui-color-neutral-1"],
    });
  });

  it("enables hidden titlebar and overlay on win32 and autoHideMenuBar everywhere", () => {
    const winOptions = windowChromeOptions({ mode: "light", contrast: "normal" }, "snow", "win32");
    const snowLight = THEME_PRESET_TOKENS.snow["light/normal"]!;

    expect(winOptions).toEqual({
      autoHideMenuBar: true,
      backgroundColor: snowLight["--ui-color-surface-1"],
      titleBarStyle: "hidden",
      titleBarOverlay: {
        color: snowLight["--ui-color-surface-2"],
        symbolColor: snowLight["--ui-color-neutral-1"],
        height: TITLEBAR_OVERLAY_HEIGHT,
      },
    });

    const macOptions = windowChromeOptions({ mode: "dark", contrast: "normal" }, "snow", "darwin");
    expect(macOptions).toEqual({
      autoHideMenuBar: true,
      backgroundColor: THEME_PRESET_TOKENS.snow["dark/normal"]!["--ui-color-surface-1"],
    });
    expect("titleBarStyle" in macOptions).toBe(false);
    expect("titleBarOverlay" in macOptions).toBe(false);
  });

  it("updates win32 titleBarOverlay when theme or preset changes at runtime", () => {
    const setTitleBarOverlay = vi.fn();
    const fakeWindow = { isDestroyed: () => false, setTitleBarOverlay };

    syncTitleBarOverlay(fakeWindow, { mode: "dark", contrast: "normal" }, "warm", "win32");
    expect(setTitleBarOverlay).toHaveBeenCalledWith({
      color: THEME_PRESET_TOKENS.warm["dark/normal"]!["--ui-color-surface-2"],
      symbolColor: THEME_PRESET_TOKENS.warm["dark/normal"]!["--ui-color-neutral-1"],
      height: TITLEBAR_OVERLAY_HEIGHT,
    });

    setTitleBarOverlay.mockClear();
    syncTitleBarOverlay(fakeWindow, { mode: "light", contrast: "normal" }, "neutral", "linux");
    expect(setTitleBarOverlay).not.toHaveBeenCalled();

    syncTitleBarOverlay(
      { isDestroyed: () => true, setTitleBarOverlay },
      { mode: "light", contrast: "normal" },
      "neutral",
      "win32",
    );
    expect(setTitleBarOverlay).not.toHaveBeenCalled();
  });

  it("emits titlebarOverlay boot param only on win32", () => {
    expect(bootPlatformParams("win32")).toEqual({ titlebarOverlay: "1" });
    expect(bootPlatformParams("darwin")).toEqual({});
    expect(bootPlatformParams("linux")).toEqual({});
  });
});
