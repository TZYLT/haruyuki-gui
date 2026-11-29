// @vitest-environment jsdom
/**
 * The stylesheet as text.
 *
 * jsdom applies no CSS, so the decisions that only exist in rules -- every
 * reference naming a declared slot, no fallback turning an absent slot into a
 * near-miss, no raw colour, and a visible focus ring on the one native button
 * this module draws itself -- are asserted against the emitted string.
 */

import { describe, expect, it } from "vitest";

import { ALL_TOKEN_SLOTS } from "../../tokens/index.js";

import {
  SETTINGS_RECALL_CSS,
  SETTINGS_RECALL_STYLE_ELEMENT_ID,
  ensureSettingsRecallStyles,
} from "./styles.js";

/**
 * Read every `--ui-*` name a stylesheet references.
 *
 * @param css the stylesheet text
 * @returns the referenced names
 */
function referencedTokens(css: string): Set<string> {
  const names = new Set<string>();

  for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
    const name = match[1];

    if (name !== undefined) names.add(name);
  }

  return names;
}

describe("settings recall styles", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(SETTINGS_RECALL_CSS)) {
      expect(known.has(name)).toBe(true);
    }

    expect(SETTINGS_RECALL_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(SETTINGS_RECALL_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("gives every control this module draws itself a visible focus ring", () => {
    expect(SETTINGS_RECALL_CSS).toContain(".hz-hidden-records__item:focus-visible");
    expect(SETTINGS_RECALL_CSS).toContain("outline: 2px solid var(--ui-color-accent-1)");
  });

  it("stacks the hidden-record columns on a narrow window", () => {
    expect(SETTINGS_RECALL_CSS).toContain("@media (min-width: 720px)");
    expect(SETTINGS_RECALL_CSS).toContain("grid-template-columns: minmax(0, 1fr)");
  });

  it("injects the stylesheet once behind a fixed id", () => {
    ensureSettingsRecallStyles();
    ensureSettingsRecallStyles();

    expect(document.querySelectorAll(`#${SETTINGS_RECALL_STYLE_ELEMENT_ID}`)).toHaveLength(1);
    expect(document.getElementById(SETTINGS_RECALL_STYLE_ELEMENT_ID)?.textContent).toBe(
      SETTINGS_RECALL_CSS,
    );
  });
});
