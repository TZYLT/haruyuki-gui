/**
 * Orthogonal colour tone presets layered over the four base themes.
 *
 * Kept separate from `palettes.ts` because the token gate enforces that
 * `palettes.ts` exports only the four `mode x contrast` base palettes.
 * Each preset only overrides the surface, neutral, border, code and accent
 * slots needed to shift the colour temperature while preserving WCAG AA
 * contrast ratios across every theme combination.
 */

import type { ThemePreset, TokenName } from "./slots.js";

/** Partial colour overrides keyed by `mode/contrast`. */
export type PresetOverrides = Readonly<
  Record<string, Readonly<Partial<Record<TokenName, string>>>>
>;

/**
 * Tone preset overrides.
 *
 * `neutral` is empty on purpose: it resolves directly to the base palettes
 * without emitting duplicate CSS rules.
 */
export const THEME_PRESET_TOKENS: Readonly<Record<ThemePreset, PresetOverrides>> = {
  neutral: {},
  warm: {
    "light/normal": {
      "--ui-color-surface-1": "#fcfaf6",
      "--ui-color-surface-2": "#f4f0e8",
      "--ui-color-surface-3": "#fffdf9",
      "--ui-color-surface-hover": "#eae4d8",
      "--ui-color-border-subtle": "#e3dcd0",
      "--ui-color-neutral-1": "#1f1c18",
      "--ui-color-neutral-2": "#5e574e",
      "--ui-color-neutral-3": "#837b70",
      "--ui-color-accent-1": "#1e5cb8",
      "--ui-color-accent-2": "#164a99",
      "--ui-color-accent-3": "#ebeef5",
      "--ui-code-fg": "#1f1c18",
      "--ui-code-bg": "#f4f0e8",
      "--ui-code-lineNumber": "#5e574e",
      "--ui-code-border": "#e3dcd0",
      "--ui-math-fg": "#1f1c18",
      "--ui-math-bg": "#f8f5ee",
      "--ui-diff-unchanged": "#f4f0e8",
      "--ui-diff-bg": "#fcfaf6",
    },
    "light/high": {
      "--ui-color-surface-1": "#fffdf9",
      "--ui-color-surface-2": "#f1ece2",
      "--ui-color-surface-3": "#fffdf9",
      "--ui-color-surface-hover": "#e6dfd2",
      "--ui-color-border-subtle": "#bfb6a6",
      "--ui-color-neutral-1": "#000000",
      "--ui-color-neutral-2": "#3d3831",
      "--ui-color-neutral-3": "#635c52",
      "--ui-code-bg": "#f1ece2",
      "--ui-code-lineNumber": "#3d3831",
      "--ui-code-border": "#635c52",
      "--ui-diff-unchanged": "#f1ece2",
      "--ui-diff-bg": "#fffdf9",
    },
    "dark/normal": {
      "--ui-color-surface-1": "#171513",
      "--ui-color-surface-2": "#201d1a",
      "--ui-color-surface-3": "#292521",
      "--ui-color-surface-hover": "#302b26",
      "--ui-color-border-subtle": "#332e29",
      "--ui-color-neutral-1": "#f2ede6",
      "--ui-color-neutral-2": "#b3aba0",
      "--ui-color-neutral-3": "#7d766d",
      "--ui-color-static-1": "#141210",
      "--ui-color-static-2": "#171513",
      "--ui-code-fg": "#f2ede6",
      "--ui-code-bg": "#201d1a",
      "--ui-code-lineNumber": "#b3aba0",
      "--ui-code-border": "#332e29",
      "--ui-math-fg": "#f2ede6",
      "--ui-math-bg": "#1c1916",
      "--ui-diff-unchanged": "#201d1a",
      "--ui-diff-bg": "#171513",
    },
    "dark/high": {
      "--ui-color-surface-1": "#0e0c0b",
      "--ui-color-surface-2": "#181512",
      "--ui-color-surface-3": "#211d1a",
      "--ui-color-surface-hover": "#2a2520",
      "--ui-color-border-subtle": "#554e46",
      "--ui-code-bg": "#181512",
      "--ui-code-border": "#8d857b",
      "--ui-diff-unchanged": "#181512",
      "--ui-diff-bg": "#0e0c0b",
    },
  },
  snow: {
    "light/normal": {
      "--ui-color-surface-1": "#f7f9fc",
      "--ui-color-surface-2": "#eef2f7",
      "--ui-color-surface-3": "#ffffff",
      "--ui-color-surface-hover": "#e3e9f2",
      "--ui-color-border-subtle": "#dce3ee",
      "--ui-color-neutral-1": "#141b24",
      "--ui-color-neutral-2": "#4e5b6e",
      "--ui-color-neutral-3": "#768396",
      "--ui-color-accent-1": "#1759c4",
      "--ui-color-accent-2": "#1148a3",
      "--ui-color-accent-3": "#e3ecfb",
      "--ui-code-fg": "#141b24",
      "--ui-code-bg": "#eef2f7",
      "--ui-code-lineNumber": "#4e5b6e",
      "--ui-code-border": "#dce3ee",
      "--ui-math-fg": "#141b24",
      "--ui-math-bg": "#f3f6fb",
      "--ui-diff-unchanged": "#eef2f7",
      "--ui-diff-bg": "#f7f9fc",
    },
    "light/high": {
      "--ui-color-surface-1": "#f9fbfe",
      "--ui-color-surface-2": "#ebf0f7",
      "--ui-color-surface-3": "#ffffff",
      "--ui-color-surface-hover": "#dde5f0",
      "--ui-color-border-subtle": "#aeb9ca",
      "--ui-color-neutral-1": "#000000",
      "--ui-color-neutral-2": "#2e3744",
      "--ui-color-neutral-3": "#576273",
      "--ui-code-bg": "#ebf0f7",
      "--ui-code-lineNumber": "#2e3744",
      "--ui-code-border": "#576273",
      "--ui-diff-unchanged": "#ebf0f7",
      "--ui-diff-bg": "#f9fbfe",
    },
    "dark/normal": {
      "--ui-color-surface-1": "#11161d",
      "--ui-color-surface-2": "#18202a",
      "--ui-color-surface-3": "#202a37",
      "--ui-color-surface-hover": "#253140",
      "--ui-color-border-subtle": "#283444",
      "--ui-color-neutral-1": "#ebf1f8",
      "--ui-color-neutral-2": "#9eacc0",
      "--ui-color-neutral-3": "#6d7d92",
      "--ui-color-static-1": "#0e1319",
      "--ui-color-static-2": "#11161d",
      "--ui-color-accent-1": "#80b3ff",
      "--ui-color-accent-2": "#a3c8ff",
      "--ui-color-accent-3": "#192b45",
      "--ui-code-fg": "#ebf1f8",
      "--ui-code-bg": "#18202a",
      "--ui-code-lineNumber": "#9eacc0",
      "--ui-code-border": "#283444",
      "--ui-math-fg": "#ebf1f8",
      "--ui-math-bg": "#151b24",
      "--ui-diff-unchanged": "#18202a",
      "--ui-diff-bg": "#11161d",
    },
    "dark/high": {
      "--ui-color-surface-1": "#090d12",
      "--ui-color-surface-2": "#121922",
      "--ui-color-surface-3": "#1a2330",
      "--ui-color-surface-hover": "#212c3c",
      "--ui-color-border-subtle": "#47566b",
      "--ui-code-bg": "#121922",
      "--ui-code-border": "#8898ae",
      "--ui-diff-unchanged": "#121922",
      "--ui-diff-bg": "#090d12",
    },
  },
};
