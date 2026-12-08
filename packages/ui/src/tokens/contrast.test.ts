/**
 * Contrast tests for the palette itself.
 *
 * This is the palette's own check, not the gate's. The gate (`tokens:check`)
 * exists to catch a future edit that breaks the contract; this test exists so the
 * contract is verified while the palette is being written, before any component
 * consumes it.
 *
 * Every pair asserted here is a pair a component will actually render. Measuring
 * a colour against a background nothing puts it on would be cargo-cult
 * compliance: the ratio would pass and the screen would still be unreadable.
 */

import { describe, expect, it } from "vitest";

import {
  FONT_SCALES,
  FONT_SCALE_TOKENS,
  MIN_RATIO_BODY_TEXT,
  MIN_RATIO_LARGE_TEXT_OR_ICON,
  SCALE_TOKENS,
  THEMES,
  THEME_COMBINATIONS,
  THEME_PRESETS,
  THEME_PRESET_TOKENS,
  contrastRatio,
  isHexColor,
  parseHex,
  relativeLuminance,
  themeKey,
} from "./index.js";
import type { FontScale, Palette } from "./index.js";

/** The three surface steps a foreground can land on. */
const SURFACES = ["--ui-color-surface-1", "--ui-color-surface-2", "--ui-color-surface-3"] as const;

/** Status families that pair a foreground with a subtle background. */
const STATUS_FAMILIES = ["danger", "warning", "success", "info"] as const;

/**
 * The eight normal ANSI colours, in SGR index order.
 *
 * A terminal program paints any of these as foreground text -- `ls --color`,
 * `git diff`, a compiler diagnostic -- so each one is body text on the terminal
 * background and takes the body-text threshold.
 */
const ANSI_NORMAL = [
  "--ui-terminal-ansi-black",
  "--ui-terminal-ansi-red",
  "--ui-terminal-ansi-green",
  "--ui-terminal-ansi-yellow",
  "--ui-terminal-ansi-blue",
  "--ui-terminal-ansi-magenta",
  "--ui-terminal-ansi-cyan",
  "--ui-terminal-ansi-white",
] as const;

/**
 * The eight bright ANSI colours, the SGR 90-97 range.
 *
 * Bright is the bold/high-intensity variant a program reaches for to add
 * emphasis, which is a non-text-level distinction rather than a second body
 * colour, so it takes the large-text threshold. It is asserted rather than
 * assumed: the values are ours, and a bright slot that sinks into the terminal
 * background is still a program whose bold text is invisible.
 */
const ANSI_BRIGHT = [
  "--ui-terminal-ansi-brightBlack",
  "--ui-terminal-ansi-brightRed",
  "--ui-terminal-ansi-brightGreen",
  "--ui-terminal-ansi-brightYellow",
  "--ui-terminal-ansi-brightBlue",
  "--ui-terminal-ansi-brightMagenta",
  "--ui-terminal-ansi-brightCyan",
  "--ui-terminal-ansi-brightWhite",
] as const;

/**
 * The background the ANSI colours are measured against.
 *
 * `--ui-code-bg` is the surface closest to a terminal background that already
 * exists, and it is the one a code block and a terminal panel actually share, so
 * measuring against it measures the pair that renders instead of a pair nothing
 * puts a colour on.
 */
const TERMINAL_BACKGROUND = "--ui-code-bg";

/**
 * The WCAG large-text boundaries, in CSS pixels.
 *
 * WCAG 2.1 section 1.4.3 allows 3:1 for "large text": at least 18pt, or at
 * least 14pt bold. At the 96dpi CSS reference resolution 18pt is exactly 24px
 * and 14pt is (14 / 72) * 96 = 18.666...px. The bold clause is deliberately the
 * 700 weight: this package's display step uses weight 600, which is heavier
 * than body text but is not the "bold" the exception is written for, and
 * reading 600 as bold would let a 20px title drop to 3:1 on the strength of a
 * weight nobody called bold.
 *
 * Both comparisons are inclusive because "at least 18 point" includes 18
 * point: 24px is exactly on the boundary and counts as large, so 23.99px takes
 * 4.5:1 where 24px takes 3:1. No component sets a 24px text size today; the
 * terminal is the one place the package can reach it, at its maximum zoom.
 */
const LARGE_TEXT_PX = 24;
const LARGE_BOLD_TEXT_PX = (14 / 72) * 96;
const BOLD_WEIGHT = 700;

/** The six size steps a component can set text at. */
type SizeStep =
  | "--ui-font-size-1"
  | "--ui-font-size-2"
  | "--ui-font-size-3"
  | "--ui-font-size-4"
  | "--ui-font-size-5"
  | "--ui-font-size-6";

/**
 * One size and weight a component sets text at.
 *
 * A step name rather than a px value, because the density axis resolves the
 * same step to a different size. Reading the token table is what makes the
 * matrix follow `data-font-scale` instead of a copy of today's px values.
 */
interface RenderedText {
  readonly step: SizeStep;
  readonly weight: number;
}

/** Caption and chip text: 12px at every density. */
const CAPTION: RenderedText = { step: "--ui-font-size-1", weight: 400 };

/** The compact control step: sm buttons, 12-14px depending on density. */
const COMPACT_CONTROL: RenderedText = { step: "--ui-font-size-2", weight: 500 };

/** Body copy: 14px at every density. */
const BODY: RenderedText = { step: "--ui-font-size-3", weight: 400 };

/** Default control labels: the body step at the control weight. */
const CONTROL_LABEL: RenderedText = { step: "--ui-font-size-3", weight: 500 };

/** Empty-state title: the reading step, 15-17px, at weight 600. */
const READING_TITLE: RenderedText = { step: "--ui-font-size-4", weight: 600 };

/** Page and dialog titles: 20px at weight 600. */
const DISPLAY_TITLE: RenderedText = { step: "--ui-font-size-5", weight: 600 };

/** A text pair, with every size and weight a component sets it at. */
interface TextPair {
  readonly foreground: string;
  readonly background: string;
  readonly renderedAt: readonly RenderedText[];
}

/** A pair that 1.4.11 measures: borders, dividers, icon strokes, switch parts. */
interface NonTextPair {
  readonly foreground: string;
  readonly background: string;
}

/**
 * Every text pair a component renders, with its sizes.
 *
 * Where a pair appears at several sizes, all of them are listed and the
 * strictest threshold wins: a colour that is body copy somewhere cannot take
 * the large-text allowance because it is a title somewhere else.
 */
const TEXT_PAIRS: readonly TextPair[] = [
  ...SURFACES.flatMap((surface) => [
    {
      foreground: "--ui-color-neutral-1",
      background: surface,
      renderedAt: [CAPTION, BODY, READING_TITLE, DISPLAY_TITLE],
    },
    {
      foreground: "--ui-color-neutral-2",
      background: surface,
      renderedAt: [CAPTION, BODY],
    },
  ]),
  {
    // The accent as text/icon colour on the page surface. The focus ring is the
    // visible instance today; a link will be the next one, so the assertion is
    // the text threshold rather than the 3:1 a ring alone would need.
    foreground: "--ui-color-accent-1",
    background: "--ui-color-surface-1",
    renderedAt: [BODY],
  },
  {
    // The selected option in a popup, on the popup's own surface.
    foreground: "--ui-color-accent-1",
    background: "--ui-color-surface-2",
    renderedAt: [CONTROL_LABEL],
  },
  {
    // The accent tag: accent text on its subtle accent fill.
    foreground: "--ui-color-accent-1",
    background: "--ui-color-accent-3",
    renderedAt: [CAPTION],
  },
  ...["--ui-color-accent-1", "--ui-color-accent-2", "--ui-color-danger-1"].flatMap((fill) => [
    {
      // The label on a filled control: primary, its hover state and danger.
      foreground: "--ui-color-static-1",
      background: fill,
      renderedAt: [COMPACT_CONTROL, CONTROL_LABEL],
    },
  ]),
  ...STATUS_FAMILIES.flatMap((family) => [
    {
      // The alert banner, the status tag and the danger button's hover, where
      // the fill inverts, all put family-1 on family-2.
      foreground: `--ui-color-${family}-1`,
      background: `--ui-color-${family}-2`,
      renderedAt: [CAPTION, BODY, CONTROL_LABEL],
    },
    {
      // The same status colour as inline text on the page surface.
      foreground: `--ui-color-${family}-1`,
      background: "--ui-color-surface-1",
      renderedAt: [BODY],
    },
  ]),
];

/** Every pair 1.4.11 measures, against the three surfaces it appears on. */
const NON_TEXT_PAIRS: readonly NonTextPair[] = [
  ...SURFACES.map((surface) => ({ foreground: "--ui-color-neutral-3", background: surface })),
  // The switch thumb against its off track and its on track.
  { foreground: "--ui-color-static-1", background: "--ui-color-neutral-3" },
  { foreground: "--ui-color-static-1", background: "--ui-color-accent-1" },
];

/**
 * @param sizePx rendered font size
 * @param weight rendered font weight
 * @returns the WCAG AA ratio that size and weight must reach
 */
function minimumRatio(sizePx: number, weight: number): number {
  if (sizePx >= LARGE_TEXT_PX) return MIN_RATIO_LARGE_TEXT_OR_ICON;

  if (weight >= BOLD_WEIGHT && sizePx >= LARGE_BOLD_TEXT_PX) {
    return MIN_RATIO_LARGE_TEXT_OR_ICON;
  }

  return MIN_RATIO_BODY_TEXT;
}

/**
 * Resolve a size step for a density, following the same base-then-override
 * order the emitted stylesheet uses.
 *
 * @param scale density step
 * @param step size token
 * @returns size in px
 */
function sizeAt(scale: FontScale, step: SizeStep): number {
  const value = FONT_SCALE_TOKENS[scale][step] ?? SCALE_TOKENS[step];

  // A missing step is a broken size table, not a pair to measure: failing here
  // names the step instead of comparing against NaN (every comparison against
  // NaN is false, so the matrix would pass while checking nothing).
  if (value === undefined) throw new Error(`${step} has no size in the ${scale} density`);

  return Number.parseFloat(value);
}

/**
 * The strictest threshold across the sizes a pair renders at.
 *
 * @param pair text pair
 * @param scale density step
 * @returns minimum ratio the pair must reach
 */
function thresholdFor(pair: TextPair, scale: FontScale): number {
  return Math.max(
    ...pair.renderedAt.map(({ step, weight }) => minimumRatio(sizeAt(scale, step), weight)),
  );
}

/**
 * @param key theme key
 * @returns the theme's tokens narrowed to palette entries
 */
function paletteOf(key: string): Record<string, string> {
  const theme = THEMES[key];

  if (theme === undefined) throw new Error(`no theme ${key}`);

  return theme.tokens as unknown as Record<string, string>;
}

describe("contrast primitives", () => {
  it("computes the documented extremes", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });

  it("is symmetric", () => {
    expect(contrastRatio("#1a5fd0", "#ffffff")).toBeCloseTo(
      contrastRatio("#ffffff", "#1a5fd0"),
      10,
    );
  });

  it("expands three-digit shorthand to the same colour", () => {
    expect(parseHex("#fff")).toEqual([255, 255, 255]);
    expect(parseHex("#0a0")).toEqual(parseHex("#00aa00"));
    expect(relativeLuminance("#fff")).toBeCloseTo(1, 10);
  });

  it("ignores the alpha channel of an eight-digit value", () => {
    expect(parseHex("#1a5fd080")).toEqual(parseHex("#1a5fd0"));
  });

  it("rejects a value that is not a hex colour", () => {
    expect(isHexColor("red")).toBe(false);
    expect(isHexColor("rgb(0 0 0)")).toBe(false);
    expect(() => parseHex("#12345")).toThrow();
  });
});

describe("palette contrast", () => {
  it("keeps every rendered text pair above the threshold for its size", () => {
    // The threshold is resolved from the size and weight the pair is actually
    // set at, through the density table, rather than from one global number.
    // Step 2 and step 4 are the only sizes the density axis moves, so those are
    // the two rows where a reader's choice can reach the assertion at all.
    for (const attrs of THEME_COMBINATIONS) {
      const tokens = paletteOf(themeKey(attrs));

      for (const scale of FONT_SCALES) {
        for (const pair of TEXT_PAIRS) {
          const minimum = thresholdFor(pair, scale);
          const ratio = contrastRatio(
            tokens[pair.foreground] as string,
            tokens[pair.background] as string,
          );

          expect(
            ratio,
            `${pair.foreground} on ${pair.background} at ${scale} in ${themeKey(attrs)} ` +
              `(needs ${minimum}:1 at this size)`,
          ).toBeGreaterThanOrEqual(minimum);
        }
      }
    }
  });

  it("keeps every component boundary and icon stroke at the non-text threshold", () => {
    // 1.4.11 has no size axis: a border, a divider or an icon stroke is 3:1 at
    // any text size, so the density loop changes nothing here. It is still
    // enumerated, so a pair that only rendered at one density could not hide.
    for (const attrs of THEME_COMBINATIONS) {
      const tokens = paletteOf(themeKey(attrs));

      for (const scale of FONT_SCALES) {
        for (const pair of NON_TEXT_PAIRS) {
          const ratio = contrastRatio(
            tokens[pair.foreground] as string,
            tokens[pair.background] as string,
          );

          expect(
            ratio,
            `${pair.foreground} on ${pair.background} at ${scale} in ${themeKey(attrs)}`,
          ).toBeGreaterThanOrEqual(MIN_RATIO_LARGE_TEXT_OR_ICON);
        }
      }
    }
  });

  it("moves the threshold exactly at the WCAG boundaries", () => {
    // Pinned on both sides of each boundary. The next person to change a size
    // token needs to see that one pixel across 24px, or a weight crossing 700,
    // changes which threshold the matrix above applies to.
    expect(minimumRatio(LARGE_TEXT_PX - 0.01, 400)).toBe(MIN_RATIO_BODY_TEXT);
    expect(minimumRatio(LARGE_TEXT_PX, 400)).toBe(MIN_RATIO_LARGE_TEXT_OR_ICON);

    expect(minimumRatio(LARGE_BOLD_TEXT_PX - 0.01, BOLD_WEIGHT)).toBe(MIN_RATIO_BODY_TEXT);
    expect(minimumRatio(LARGE_BOLD_TEXT_PX, BOLD_WEIGHT)).toBe(MIN_RATIO_LARGE_TEXT_OR_ICON);

    // Above the pixel boundary but at weight 600, which is not the bold clause.
    expect(minimumRatio(LARGE_BOLD_TEXT_PX + 1, 600)).toBe(MIN_RATIO_BODY_TEXT);
  });

  it("pins that no rendered pair is large at any density", () => {
    // This is the matrix's result, not an assumption: no component sets a pair
    // at 18pt normal or 14pt bold, so the density axis cannot relax a threshold
    // today. The closest cases are the reading step at `l` (17px, still below
    // the 14pt-bold boundary) and the display step (20px at weight 600, below
    // the bold clause). If a later size or weight change crosses a boundary,
    // this test fails and the change has to be reviewed as a threshold
    // decision instead of arriving as a silent relaxation.
    for (const scale of FONT_SCALES) {
      for (const pair of TEXT_PAIRS) {
        expect(
          thresholdFor(pair, scale),
          `${pair.foreground} on ${pair.background} at ${scale}`,
        ).toBe(MIN_RATIO_BODY_TEXT);
      }
    }
  });

  it("raises contrast in the high variants rather than changing hue", () => {
    // high contrast must be a strictly better or equal read on the pairs it is
    // meant to improve; otherwise it is just a different palette.
    const pairs: ReadonlyArray<[keyof Palette, keyof Palette]> = [
      ["--ui-color-neutral-1", "--ui-color-surface-1"],
      ["--ui-color-neutral-2", "--ui-color-surface-1"],
      ["--ui-color-neutral-3", "--ui-color-surface-1"],
      ["--ui-color-accent-1", "--ui-color-surface-1"],
    ];

    for (const mode of ["light", "dark"] as const) {
      const normal = paletteOf(`${mode}/normal`);
      const high = paletteOf(`${mode}/high`);

      for (const [foreground, background] of pairs) {
        const normalRatio = contrastRatio(
          normal[foreground] as string,
          normal[background] as string,
        );
        const highRatio = contrastRatio(high[foreground] as string, high[background] as string);

        expect(highRatio, `${mode}: ${foreground} on ${background}`).toBeGreaterThanOrEqual(
          normalRatio,
        );
      }
    }
  });

  it("keeps every normal ANSI colour readable as terminal text", () => {
    // A terminal does not choose its colours; the program inside does, by index.
    // Any of the eight may therefore end up as the foreground of ordinary text on
    // the terminal background, so each one has to clear the body-text threshold
    // there rather than only in a designer's preview.
    //
    // This pair is outside the density loop on purpose: the terminal sets its
    // own text size in px (9 to 24, default 13), so `data-font-scale` does not
    // reach it. The threshold is the body one because the same colour renders at
    // 9-13px, where 1.4.3 asks for 4.5:1. At the top of that range, 24px is
    // exactly 18pt -- dead on the large-text boundary, where a normal-weight
    // size would be allowed 3:1 -- but one token cannot carry two ratios, and
    // the strictest size it renders at wins.
    for (const key of Object.keys(THEMES)) {
      const tokens = paletteOf(key);

      for (const slot of ANSI_NORMAL) {
        const ratio = contrastRatio(tokens[slot] as string, tokens[TERMINAL_BACKGROUND] as string);

        expect(ratio, `${slot} on ${TERMINAL_BACKGROUND} in ${key}`).toBeGreaterThanOrEqual(
          MIN_RATIO_BODY_TEXT,
        );
      }
    }
  });

  it("keeps every bright ANSI colour above the non-text threshold", () => {
    // Bright is the high-intensity variant a program uses for emphasis. It is the
    // same text, so leaving it unmeasured would leave the emphasis case to
    // chance; the threshold is the non-text one because bright is a distinction
    // on top of readable, not a second body colour. That allowance is the
    // palette's documented emphasis contract, not a size claim, so the terminal's
    // own zoom range does not change it.
    for (const key of Object.keys(THEMES)) {
      const tokens = paletteOf(key);

      for (const slot of ANSI_BRIGHT) {
        const ratio = contrastRatio(tokens[slot] as string, tokens[TERMINAL_BACKGROUND] as string);

        expect(ratio, `${slot} on ${TERMINAL_BACKGROUND} in ${key}`).toBeGreaterThanOrEqual(
          MIN_RATIO_LARGE_TEXT_OR_ICON,
        );
      }
    }
  });

  it("keeps each ANSI colour apart from its bright variant", () => {
    // `\e[31m` and `\e[91m` are two different instructions for the same meaning.
    // If the two values are equal the program cannot express emphasis at all; if
    // bright is not the lighter of the pair it renders as de-emphasis, which is
    // the opposite of what a program asking for bright means.
    for (const key of Object.keys(THEMES)) {
      const tokens = paletteOf(key);

      for (let index = 0; index < ANSI_NORMAL.length; index += 1) {
        const normal = tokens[ANSI_NORMAL[index] as string] as string;
        const bright = tokens[ANSI_BRIGHT[index] as string] as string;

        expect(
          relativeLuminance(bright),
          `${ANSI_BRIGHT[index]} is not lighter than ${ANSI_NORMAL[index]} in ${key}`,
        ).toBeGreaterThan(relativeLuminance(normal));
      }
    }
  });

  it("uses opaque hex for every colour slot", () => {
    // The two overlay slots are the documented exception: they are translucent
    // *by definition* -- a scrim that is opaque is a black rectangle, and a
    // shadow that is opaque is a drop of paint. Every other colour slot has to
    // be an opaque hex so the contrast maths can measure it at all.
    const TRANSLUCENT = new Set([
      "--ui-color-scrim",
      "--ui-color-shadow",
      "--ui-color-shadow-subtle",
    ]);

    for (const attrs of THEME_COMBINATIONS) {
      const tokens = paletteOf(themeKey(attrs));

      for (const [name, value] of Object.entries(tokens)) {
        if (
          !name.startsWith("--ui-color-") &&
          !name.startsWith("--ui-code-") &&
          !name.startsWith("--ui-math-") &&
          !name.startsWith("--ui-diff-") &&
          !name.startsWith("--ui-terminal-")
        ) {
          continue;
        }

        if (TRANSLUCENT.has(name)) {
          // An overlay still has to be *parseable*: `rgb(r g b / a)` with a
          // percentage alpha, so a theme cannot quietly set it to `none`.
          expect(value, `${name} in ${themeKey(attrs)} must be a translucent rgb()`).toMatch(
            /^rgb\(\d+ \d+ \d+ \/ \d{1,3}%\)$/,
          );
          continue;
        }

        expect(isHexColor(value), `${name} in ${themeKey(attrs)} is ${value}`).toBe(true);
        expect(value.length, `${name} must be opaque`).not.toBe(9);
      }
    }
  });

  it("keeps every tone preset combination above all WCAG AA contrast thresholds", () => {
    for (const preset of THEME_PRESETS) {
      for (const attrs of THEME_COMBINATIONS) {
        const key = themeKey(attrs);
        const merged: Record<string, string> = { ...paletteOf(key) };
        const overrides = THEME_PRESET_TOKENS[preset][key];

        if (overrides !== undefined) {
          for (const [slot, value] of Object.entries(overrides)) {
            if (value !== undefined) merged[slot] = value;
          }
        }

        for (const scale of FONT_SCALES) {
          for (const pair of TEXT_PAIRS) {
            const minimum = thresholdFor(pair, scale);
            const ratio = contrastRatio(
              merged[pair.foreground] as string,
              merged[pair.background] as string,
            );

            expect(
              ratio,
              `${preset}:${key}/${scale} ${pair.foreground} on ${pair.background}`,
            ).toBeGreaterThanOrEqual(minimum);
          }

          for (const pair of NON_TEXT_PAIRS) {
            const ratio = contrastRatio(
              merged[pair.foreground] as string,
              merged[pair.background] as string,
            );

            expect(
              ratio,
              `${preset}:${key}/${scale} ${pair.foreground} on ${pair.background}`,
            ).toBeGreaterThanOrEqual(MIN_RATIO_LARGE_TEXT_OR_ICON);
          }
        }
      }
    }
  });
});
