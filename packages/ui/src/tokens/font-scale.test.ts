// @vitest-environment jsdom
/**
 * Font-density tests.
 *
 * The density axis has two failure modes that a value assertion alone misses:
 * an override rule that is less specific than the theme rule it corrects (so the
 * attribute appears to do nothing), and a rule that moves a step it should not
 * have touched. Both are properties of the emitted CSS text, and jsdom does not
 * apply stylesheets, so the tests parse the text the way the other token tests
 * do.
 *
 * The runtime half is about the attribute contract: the default is written when
 * absent, an explicit value is never overwritten, and an unknown value reads as
 * the default rather than as an unstyled tree.
 */

import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_FONT_SCALE,
  FONT_SCALES,
  FONT_SCALE_ATTRIBUTE,
  FONT_SCALE_TOKENS,
  SCALE_TOKENS,
  THEME_COMBINATIONS,
  THEME_CONTRAST_ATTRIBUTE,
  THEME_MODE_ATTRIBUTE,
  applyFontScale,
  installTokens,
  readFontScale,
  themeCss,
  themeKey,
  type FontScale,
  type ThemeAttrs,
} from "./index.js";

/** The two steps the axis is allowed to move, and their value per scale. */
const EXPECTED: Record<FontScale, Record<string, string>> = {
  s: { "--ui-font-size-2": "12px", "--ui-font-size-4": "15px" },
  m: { "--ui-font-size-2": "13px", "--ui-font-size-4": "16px" },
  l: { "--ui-font-size-2": "14px", "--ui-font-size-4": "17px" },
};

/** The four size steps the axis may not touch. */
const FIXED_STEPS = [
  "--ui-font-size-1",
  "--ui-font-size-3",
  "--ui-font-size-5",
  "--ui-font-size-6",
] as const;

/** One flat rule lifted out of the stylesheet text. */
interface ParsedRule {
  selector: string;
  declarations: Map<string, string>;
}

/**
 * Parse the flat `:root` rules out of the emitted stylesheet.
 *
 * The regex skips the reduced-motion block's outer at-rule, which contains
 * braces, and keeps the inner `:root` rule. Only `:root` rules are interesting
 * here; the `body` rule reads variables and declares no token of its own.
 *
 * @param css stylesheet text
 * @returns the parsed rules, in source order
 */
function parseRootRules(css: string): ParsedRule[] {
  const rules: ParsedRule[] = [];

  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? "").trim();

    if (!selector.startsWith(":root")) continue;

    const declarations = new Map<string, string>();

    for (const entry of (match[2] ?? "").split(";")) {
      const colon = entry.indexOf(":");

      if (colon < 0) continue;

      declarations.set(entry.slice(0, colon).trim(), entry.slice(colon + 1).trim());
    }

    rules.push({ selector, declarations });
  }

  return rules;
}

/**
 * Resolve one token for a theme and density, following the cascade.
 *
 * The base theme rule matches too, so the last declaration wins, exactly as it
 * would in a browser at equal specificity. That is what makes the test fail if
 * an override rule is emitted before the theme rules or scoped too narrowly.
 *
 * @param css stylesheet text
 * @param attrs theme combination
 * @param scale density step
 * @param slot token name
 * @returns the winning value, or undefined when nothing declares it
 */
function resolve(
  css: string,
  attrs: ThemeAttrs,
  scale: FontScale,
  slot: string,
): string | undefined {
  const modeSelector = `[${THEME_MODE_ATTRIBUTE}="${attrs.mode}"]`;
  const contrastSelector = `[${THEME_CONTRAST_ATTRIBUTE}="${attrs.contrast}"]`;
  const scaleSelector = new RegExp(`\\[${FONT_SCALE_ATTRIBUTE}="([a-z]+)"\\]`);
  let value: string | undefined;

  for (const rule of parseRootRules(css)) {
    if (!rule.selector.includes(modeSelector)) continue;
    if (!rule.selector.includes(contrastSelector)) continue;

    const ruleScale = scaleSelector.exec(rule.selector);

    if (ruleScale !== null && ruleScale[1] !== scale) continue;

    const declaration = rule.declarations.get(slot);

    if (declaration !== undefined) value = declaration;
  }

  return value;
}

/**
 * List the override selectors in emitted order, as `mode/contrast/scale`.
 *
 * @param css stylesheet text
 * @returns the selector keys, in source order
 */
function scaleSelectorKeys(css: string): string[] {
  const pattern = new RegExp(
    `^:root\\[${THEME_MODE_ATTRIBUTE}="([a-z]+)"\\]` +
      `\\[${THEME_CONTRAST_ATTRIBUTE}="([a-z]+)"\\]` +
      `\\[${FONT_SCALE_ATTRIBUTE}="([a-z]+)"\\]$`,
  );
  const keys: string[] = [];

  for (const rule of parseRootRules(css)) {
    const match = pattern.exec(rule.selector);

    if (match === null) continue;

    keys.push(`${match[1] ?? ""}/${match[2] ?? ""}/${match[3] ?? ""}`);
  }

  return keys;
}

afterEach(() => {
  document.documentElement.removeAttribute(FONT_SCALE_ATTRIBUTE);
  document.documentElement.removeAttribute(THEME_MODE_ATTRIBUTE);
  document.documentElement.removeAttribute(THEME_CONTRAST_ATTRIBUTE);
  document.getElementById("haruyuki-ui-tokens")?.remove();
});

describe("every combination resolves the two moving steps", () => {
  it("matches the step table in all four themes", () => {
    const css = themeCss();

    for (const attrs of THEME_COMBINATIONS) {
      for (const scale of FONT_SCALES) {
        for (const slot of ["--ui-font-size-2", "--ui-font-size-4"]) {
          expect(resolve(css, attrs, scale, slot), `${themeKey(attrs)}/${scale} ${slot}`).toBe(
            EXPECTED[scale][slot],
          );
        }
      }
    }
  });

  it("leaves the four other size steps where the base declares them", () => {
    const css = themeCss();

    for (const attrs of THEME_COMBINATIONS) {
      for (const scale of FONT_SCALES) {
        for (const slot of FIXED_STEPS) {
          expect(resolve(css, attrs, scale, slot), `${themeKey(attrs)}/${scale} ${slot}`).toBe(
            SCALE_TOKENS[slot],
          );
        }
      }
    }
  });

  it("declares exactly the two moving steps in every override rule", () => {
    for (const rule of parseRootRules(themeCss())) {
      if (!rule.selector.includes(FONT_SCALE_ATTRIBUTE)) continue;

      expect([...rule.declarations.keys()].sort()).toEqual([
        "--ui-font-size-2",
        "--ui-font-size-4",
      ]);
    }
  });
});

describe("the medium step is the base, not a copy", () => {
  it("declares nothing for medium", () => {
    expect(FONT_SCALE_TOKENS.m).toEqual({});
    expect(themeCss()).not.toContain(`[${FONT_SCALE_ATTRIBUTE}="${DEFAULT_FONT_SCALE}"]`);
  });

  it("keeps the medium values identical to the base scale", () => {
    // The base and the medium step must not drift: medium is resolved by not
    // emitting an override, so the base values are the medium values.
    expect(SCALE_TOKENS["--ui-font-size-2"]).toBe(EXPECTED.m["--ui-font-size-2"]);
    expect(SCALE_TOKENS["--ui-font-size-4"]).toBe(EXPECTED.m["--ui-font-size-4"]);
  });
});

describe("override rules outrank the theme rules", () => {
  it("carries all three attributes on every override selector", () => {
    // The regression this locks down: a selector scoped only to the density
    // attribute loses to the two-attribute theme rule whatever the source order.
    const css = themeCss();

    for (const attrs of THEME_COMBINATIONS) {
      for (const scale of FONT_SCALES) {
        const selector =
          `:root[${THEME_MODE_ATTRIBUTE}="${attrs.mode}"]` +
          `[${THEME_CONTRAST_ATTRIBUTE}="${attrs.contrast}"]` +
          `[${FONT_SCALE_ATTRIBUTE}="${scale}"]`;

        if (scale === DEFAULT_FONT_SCALE) {
          expect(css).not.toContain(selector);
        } else {
          expect(css).toContain(selector);
        }
      }
    }
  });

  it("emits the override rules after every theme rule, in a stable order", () => {
    const css = themeCss();
    const expected = [...THEME_COMBINATIONS]
      .sort((left, right) => themeKey(left).localeCompare(themeKey(right)))
      .flatMap((attrs) =>
        FONT_SCALES.filter((scale) => scale !== DEFAULT_FONT_SCALE).map(
          (scale) => `${attrs.mode}/${attrs.contrast}/${scale}`,
        ),
      );

    expect(scaleSelectorKeys(css)).toEqual(expected);
    expect(themeCss()).toBe(css);
  });
});

describe("the attribute is the runtime interface", () => {
  it("writes the attribute and reads it back", () => {
    applyFontScale("l", document);

    expect(document.documentElement.getAttribute(FONT_SCALE_ATTRIBUTE)).toBe("l");
    expect(readFontScale(document)).toBe("l");
  });

  it("reads medium when the attribute is missing", () => {
    document.documentElement.removeAttribute(FONT_SCALE_ATTRIBUTE);

    expect(readFontScale(document)).toBe(DEFAULT_FONT_SCALE);
  });

  it("reads medium when the attribute holds an unknown value", () => {
    document.documentElement.setAttribute(FONT_SCALE_ATTRIBUTE, "xl");

    expect(readFontScale(document)).toBe(DEFAULT_FONT_SCALE);
  });

  it("declares the steps in scale order with medium as the default", () => {
    expect(FONT_SCALES).toEqual(["s", "m", "l"]);
    expect(DEFAULT_FONT_SCALE).toBe("m");
  });

  it("reads every declared step back", () => {
    for (const scale of FONT_SCALES) {
      applyFontScale(scale, document);

      expect(readFontScale(document)).toBe(scale);
    }
  });
});

describe("installation", () => {
  it("writes the default scale when the document has none", () => {
    installTokens(document);

    expect(document.documentElement.getAttribute(FONT_SCALE_ATTRIBUTE)).toBe(DEFAULT_FONT_SCALE);
  });

  it("does not overwrite a scale the host already chose", () => {
    applyFontScale("s", document);
    installTokens(document);

    expect(readFontScale(document)).toBe("s");
  });

  it("keeps the scale through a stylesheet restore", () => {
    installTokens(document).remove();
    installTokens(document);

    expect(document.documentElement.getAttribute(FONT_SCALE_ATTRIBUTE)).toBe(DEFAULT_FONT_SCALE);
  });
});
