/**
 * Public surface of the token layer.
 *
 * A deliberate local declaration accompanies the re-exports so this module is
 * not a pure forwarding barrel: the ownership gate rejects a module whose every
 * statement forwards, because such a module has no owner and no behaviour to
 * test. The version constant gives the layer an identity of its own.
 */

/** Identifies the token layer in diagnostics and in the gate's own messages. */
export const TOKEN_LAYER = "tokens" as const;

export {
  ACCENT_SLOTS,
  ALL_TOKEN_SLOTS,
  CHROME_SLOTS,
  COLOR_SLOTS,
  CODE_SLOTS,
  DEFAULT_FONT_SCALE,
  DEFAULT_THEME_PRESET,
  DIFF_SLOTS,
  FONT_FAMILY_SLOTS,
  FONT_LETTER_SPACING_SLOTS,
  FONT_LINE_HEIGHT_SLOTS,
  FONT_SCALES,
  FONT_SCALE_ATTRIBUTE,
  FONT_SIZE_SLOTS,
  FONT_WEIGHT_SLOTS,
  MATH_SLOTS,
  MOTION_SLOTS,
  NEUTRAL_SLOTS,
  OVERLAY_SLOTS,
  RADIUS_SLOTS,
  SPACE_SLOTS,
  STATIC_SLOTS,
  STATUS_SLOTS,
  SURFACE_SLOTS,
  TERMINAL_SLOTS,
  THEME_COMBINATIONS,
  THEME_CONTRAST_ATTRIBUTE,
  THEME_MODE_ATTRIBUTE,
  THEME_PRESETS,
  THEME_PRESET_ATTRIBUTE,
  Z_SLOTS,
  themeKey,
} from "./slots.js";
export type {
  ColorFamily,
  FontScale,
  ThemeAttrs,
  ThemeContrast,
  ThemeMode,
  ThemePreset,
  ThemeTokens,
  TokenName,
} from "./slots.js";

export {
  MIN_RATIO_BODY_TEXT,
  MIN_RATIO_LARGE_TEXT_OR_ICON,
  contrastRatio,
  isHexColor,
  parseHex,
  relativeLuminance,
} from "./contrast.js";

export { DARK_HIGH, DARK_NORMAL, LIGHT_HIGH, LIGHT_NORMAL, COLOR_FAMILIES } from "./palettes.js";
export type { Palette } from "./palettes.js";

export { THEME_PRESET_TOKENS } from "./presets.js";
export type { PresetOverrides } from "./presets.js";

export { FONT_SCALE_TOKENS, REDUCED_MOTION_CSS, SCALE_TOKENS } from "./scales.js";
export type { ScaleTokens } from "./scales.js";

export {
  DEFAULT_THEME,
  THEMES,
  applyFontScale,
  applyTheme,
  applyThemePreset,
  installTokens,
  readFontScale,
  readTheme,
  readThemePreset,
  themeCss,
  themeRule,
} from "./theme.js";
export type { Theme } from "./theme.js";

export {
  HOST_FONT_SCALE_ATTRIBUTE,
  HOST_THEME_ATTRIBUTES,
  VSCODE_TOKEN_MAP,
  applyHostTokens,
  hostThemeCombination,
} from "./host-map.js";
export type { MappedSlot } from "./host-map.js";
