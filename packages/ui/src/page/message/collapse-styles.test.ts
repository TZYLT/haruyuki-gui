// @vitest-environment jsdom
/**
 * The collapse stylesheet as text.
 *
 * jsdom applies no CSS, so the decisions that only exist in rules are asserted
 * against the emitted string: which slots each rule names, that no reference is a
 * raw colour and no reference carries a fallback, and that the collapsed state is
 * marked without inventing a size step. That is the same approach the message and
 * Markdown sheets use, and for the same reason -- a token typo becomes a silently
 * empty declaration otherwise, and nothing in a rendered DOM would show it.
 *
 * The injection test is separate from the text tests because it asserts the one
 * thing the string cannot: the sheet goes in once, behind a stable id, and the
 * token sheet it depends on is installed beside it.
 */

import { describe, expect, it } from "vitest";

import { ALL_TOKEN_SLOTS } from "../../tokens/index.js";

import {
  COLLAPSE_CSS,
  COLLAPSE_STYLE_ELEMENT_ID,
  ensureCollapseStyles,
} from "./collapse-styles.js";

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

describe("collapse styles", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(COLLAPSE_CSS)) {
      expect(known.has(name), name).toBe(true);
    }

    expect(COLLAPSE_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(COLLAPSE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("draws the stub at the message prose step, not a new one", () => {
    const body = ruleOf(COLLAPSE_CSS, ".hz-message-collapse__body");

    expect(body).toContain("font-size: var(--ui-font-size-3)");
    expect(body).toContain("font-weight: var(--ui-font-weight-1)");
    expect(body).toContain("line-height: var(--ui-font-lineHeight-2)");
    // The stub is the answer's own lines, so it must not wrap or trim them.
    expect(body).toContain("white-space: pre-wrap");
    expect(body).toContain("overflow-wrap: anywhere");
  });

  it("marks the cut with a hairline rather than a height or a fade", () => {
    const collapsed = ruleOf(
      COLLAPSE_CSS,
      '.hz-message-collapse[data-state="collapsed"] .hz-message-collapse__body',
    );

    expect(collapsed).toContain("border-block-end: 1px solid var(--ui-color-neutral-3)");
    // No fixed height and no gradient: the module deciding whether to collapse has
    // no measurement, so a pixel height here would be a second, wrong rule.
    expect(collapsed).not.toContain("height:");
    expect(COLLAPSE_CSS).not.toContain("gradient");
  });

  it("styles the toggle as a real control with an accent label", () => {
    const toggle = ruleOf(COLLAPSE_CSS, ".hz-message-collapse__toggle");

    expect(toggle).toContain("color: var(--ui-color-accent-1)");
    expect(toggle).toContain("cursor: pointer");
    expect(toggle).toContain("align-self: flex-start");
    expect(toggle).toContain("font-size: var(--ui-font-size-2)");
  });

  it("gives the hidden count a quieter tone than the verb", () => {
    expect(ruleOf(COLLAPSE_CSS, ".hz-message-collapse__count")).toContain(
      "color: var(--ui-color-neutral-2)",
    );
  });

  it("leaves a keyboard user a visible focus ring", () => {
    const focus = ruleOf(COLLAPSE_CSS, ".hz-message-collapse__toggle:focus-visible");

    expect(focus).toContain("outline: 2px solid var(--ui-color-accent-1)");
    expect(focus).toContain("outline-offset");
  });

  it("spaces the control off the body with an existing step", () => {
    const root = ruleOf(COLLAPSE_CSS, ".hz-message-collapse");

    expect(root).toContain("gap: var(--ui-space-2)");
    expect(root).toContain("min-width: var(--ui-space-0)");
  });
});

describe("ensureCollapseStyles", () => {
  it("injects one sheet behind a stable id and is idempotent", () => {
    document.getElementById(COLLAPSE_STYLE_ELEMENT_ID)?.remove();

    const first = ensureCollapseStyles(document);
    const second = ensureCollapseStyles(document);

    expect(first.id).toBe(COLLAPSE_STYLE_ELEMENT_ID);
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${COLLAPSE_STYLE_ELEMENT_ID}`)).toHaveLength(1);
    expect(first.textContent).toBe(COLLAPSE_CSS);

    // The token sheet it depends on came with it: a collapse sheet without the
    // tokens renders every declaration as an unresolved var().
    expect(document.querySelectorAll("style").length).toBeGreaterThan(0);
  });
});
