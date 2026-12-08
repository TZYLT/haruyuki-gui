/**
 * Window chrome colours and Windows titlebar-overlay synchronisation.
 *
 * Kept out of `main.ts` so the composition root stays under the file-size
 * gate and so the token-to-Electron colour mapping is unit-testable without a
 * running Electron window.
 */

import {
  DEFAULT_THEME,
  DEFAULT_THEME_PRESET,
  THEMES,
  THEME_PRESET_TOKENS,
  themeKey,
  type ThemeAttrs,
  type ThemePreset,
} from "../../../../packages/ui/src/tokens/index.js";
import type { BrowserWindowConstructorOptions } from "electron";

/** Height of the workspace top bar and native Windows caption-button overlay, in DIP. */
export const TITLEBAR_OVERLAY_HEIGHT = 40;

/** Resolved hex colours for the window background and native Windows caption overlay. */
export interface WindowChromeColors {
  readonly backgroundColor: string;
  readonly overlayColor: string;
  readonly symbolColor: string;
}

/** Minimal window surface required to update the Windows titlebar overlay. */
export interface TitleBarOverlayWindow {
  isDestroyed(): boolean;
  setTitleBarOverlay?(options: { color: string; symbolColor: string; height: number }): void;
}

/**
 * Resolve the Electron window background and titlebar-overlay colours for one
 * theme combination and tone preset.
 *
 * Falls back to the default theme palette if an unknown key is supplied so the
 * window always opens with opaque, legible colours.
 */
export function resolveWindowChromeColors(
  theme: ThemeAttrs,
  preset: ThemePreset | null | undefined = DEFAULT_THEME_PRESET,
): WindowChromeColors {
  const resolvedPreset = preset ?? DEFAULT_THEME_PRESET;
  const key = themeKey(theme);
  const baseTokens = THEMES[key]?.tokens ?? THEMES[themeKey(DEFAULT_THEME)]?.tokens;
  const presetTokens = THEME_PRESET_TOKENS[resolvedPreset]?.[key] ?? {};

  return {
    backgroundColor:
      presetTokens["--ui-color-surface-1"] ?? baseTokens?.["--ui-color-surface-1"] ?? "#ffffff",
    overlayColor:
      presetTokens["--ui-color-surface-2"] ?? baseTokens?.["--ui-color-surface-2"] ?? "#f6f7f9",
    symbolColor:
      presetTokens["--ui-color-neutral-1"] ?? baseTokens?.["--ui-color-neutral-1"] ?? "#181a1f",
  };
}

/**
 * Build the `BrowserWindow` chrome options for the initial theme and platform.
 *
 * Hides the native menu bar by default on all desktop platforms (`Alt` still
 * reveals it and menu accelerators remain active), and enables the integrated
 * titlebar overlay on Windows.
 */
export function windowChromeOptions(
  theme: ThemeAttrs,
  preset: ThemePreset | null | undefined = DEFAULT_THEME_PRESET,
  platform: NodeJS.Platform = process.platform,
): Pick<
  BrowserWindowConstructorOptions,
  "autoHideMenuBar" | "backgroundColor" | "titleBarStyle" | "titleBarOverlay"
> {
  const colors = resolveWindowChromeColors(theme, preset);

  return {
    autoHideMenuBar: true,
    backgroundColor: colors.backgroundColor,
    ...(platform === "win32"
      ? {
          titleBarStyle: "hidden" as const,
          titleBarOverlay: {
            color: colors.overlayColor,
            symbolColor: colors.symbolColor,
            height: TITLEBAR_OVERLAY_HEIGHT,
          },
        }
      : {}),
  };
}

/**
 * Resolve `BrowserWindow` chrome options from live preferences wiring with
 * a fallback to boot settings.
 */
export function shellWindowChrome(
  prefs: { theme(): ThemeAttrs | null; themePreset?(): ThemePreset | null } | null,
  settings: { readonly theme: ThemeAttrs["mode"]; readonly contrast: ThemeAttrs["contrast"] },
  platform: NodeJS.Platform = process.platform,
): ReturnType<typeof windowChromeOptions> {
  const initialTheme = prefs?.theme() ?? { mode: settings.theme, contrast: settings.contrast };

  return windowChromeOptions(initialTheme, prefs?.themePreset?.(), platform);
}

/**
 * Update the Windows titlebar-overlay colours when theme mode, contrast, or tone
 * preset changes at runtime.
 */
export function syncTitleBarOverlay(
  window: TitleBarOverlayWindow | null,
  theme: ThemeAttrs,
  preset: ThemePreset | null | undefined = DEFAULT_THEME_PRESET,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== "win32" || window === null || window.isDestroyed()) return;
  if (typeof window.setTitleBarOverlay !== "function") return;

  const colors = resolveWindowChromeColors(theme, preset);

  window.setTitleBarOverlay({
    color: colors.overlayColor,
    symbolColor: colors.symbolColor,
    height: TITLEBAR_OVERLAY_HEIGHT,
  });
}

/** Boot URL query parameters describing platform window-chrome capabilities. */
export function bootPlatformParams(
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  return platform === "win32" ? { titlebarOverlay: "1" } : {};
}
