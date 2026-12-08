/**
 * The Markdown, formula and highlighting stylesheets as text.
 *
 * jsdom applies no CSS, so the rules that carry a decision are asserted against
 * the emitted strings: which slots the prose and syntax colours name, and whether
 * any of them reached for a raw colour. That is the same approach the message
 * sheet uses, and for the same reason -- a token name typo becomes a silently
 * empty declaration otherwise, and nothing in a rendered DOM would show it.
 *
 * The slot assertions are positive rather than merely "exists". A rule that named
 * a declared but unrelated slot would pass an existence check while drawing the
 * wrong thing, so the tests below name the family each rule is allowed to use.
 */

import { describe, expect, it } from "vitest";

import { ALL_TOKEN_SLOTS } from "../../../tokens/index.js";

import { HIGHLIGHT_CSS } from "./highlight.js";
import { MATH_CSS } from "./math.js";
import { MARKDOWN_CSS } from "./renderer.js";

/**
 * Read one rule's declarations out of a stylesheet.
 *
 * @param css the stylesheet text
 * @param selector the rule's selector, matched exactly
 * @returns the declarations between the rule's braces
 */
function ruleOf(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);

  if (match === null) throw new Error(`the stylesheet has no ${selector} rule`);

  return (match[1] ?? "").replace(/\s+/g, " ").trim();
}

/** The token names a stylesheet references. */
function referencedTokens(css: string): Set<string> {
  const names = new Set<string>();

  for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
    const name = match[1];

    if (name !== undefined) names.add(name);
  }

  return names;
}

describe("markdown prose styles", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(MARKDOWN_CSS)) {
      expect(known.has(name), name).toBe(true);
    }

    expect(MARKDOWN_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(MARKDOWN_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("resets the whitespace rule the plain-text path needs and Markdown does not", () => {
    // The plain text block preserves newlines; Markdown treats one as a soft wrap
    // and can only force a break through a hardbreak token. Sharing the scale is
    // fine, sharing that rule is not.
    expect(ruleOf(MARKDOWN_CSS, ".hz-message-md")).toContain("white-space: normal");
    expect(ruleOf(MARKDOWN_CSS, ".hz-message-md__code")).toContain("white-space: pre-wrap");
  });

  it("keeps prose at the body step with a heading step of its own", () => {
    expect(ruleOf(MARKDOWN_CSS, ".hz-message-md")).toContain("font-size: var(--ui-font-size-3)");
    expect(ruleOf(MARKDOWN_CSS, ".hz-message-md__heading")).toContain(
      "font-size: var(--ui-font-size-4)",
    );
  });

  it("gives long words and long URLs somewhere to wrap", () => {
    expect(ruleOf(MARKDOWN_CSS, ".hz-message-md")).toContain("overflow-wrap: anywhere");
  });

  it("explicitly paints inline code foreground and quote background so host defaults cannot leak", () => {
    expect(ruleOf(MARKDOWN_CSS, ".hz-message-md__code")).toContain(
      "color: var(--ui-color-neutral-1)",
    );
    expect(ruleOf(MARKDOWN_CSS, ".hz-message-md__quote")).toContain(
      "background-color: transparent",
    );
  });
});

describe("highlight styles", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(HIGHLIGHT_CSS)) {
      expect(known.has(name), name).toBe(true);
    }

    expect(HIGHLIGHT_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(HIGHLIGHT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("takes every syntax colour from the terminal family", () => {
    // The normal ANSI steps are the only colour family measured against the code
    // surface at body-text contrast in all four themes, which is exactly the pair
    // a highlighted span renders. The bright steps are held to the non-text
    // threshold only, so a rule reaching for one would be emphasis that fails as
    // text.
    const referenced = [...referencedTokens(HIGHLIGHT_CSS)];

    expect(referenced.length).toBeGreaterThan(0);

    for (const name of referenced) {
      expect(name.startsWith("--ui-terminal-ansi-") || name.startsWith("--ui-font-"), name).toBe(
        true,
      );
      expect(name.endsWith("-bright"), name).toBe(false);
    }
  });

  it("scopes every rule under the code element it colours", () => {
    // A bare `.hljs-*` selector would leak the block's colours onto anything else
    // that used the same scope name, so every rule names its container.
    for (const match of HIGHLIGHT_CSS.matchAll(/^\s*\.hljs-[^{]*\{/gm)) {
      expect(match[0]).toContain("hz-message-code__text");
    }
  });
});

describe("math styles", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(MATH_CSS)) {
      expect(known.has(name), name).toBe(true);
    }

    expect(MATH_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(MATH_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("takes the three maths colours from their own slots", () => {
    // The formula foreground, the display surface and the fallback colour are
    // the three slots the token layer reserves for this feature. Naming any
    // other family here would paint math with the prose palette while claiming
    // to have a maths palette.
    expect(ruleOf(MATH_CSS, ".hz-message-md__math")).toContain("color: var(--ui-math-fg)");
    expect(ruleOf(MATH_CSS, ".hz-message-md__math--block")).toContain(
      "background-color: var(--ui-math-bg)",
    );
    expect(ruleOf(MATH_CSS, ".hz-message-md__math--error")).toContain(
      "color: var(--ui-math-error)",
    );
  });

  it("scopes every rule under the prose container", () => {
    // A bare `.katex` rule would restyle any other copy of KaTeX in the page,
    // including one a future surface owns; every selector names the container.
    for (const match of MATH_CSS.matchAll(/^\s*([^{}]+)\{/gm)) {
      const selector = match[1] ?? "";

      for (const part of selector.split(",")) {
        expect(part.trim().startsWith(".hz-message-md")).toBe(true);
      }
    }
  });
});
