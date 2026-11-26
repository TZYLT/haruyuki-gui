/**
 * The message stylesheet as text.
 *
 * jsdom applies no CSS, so the decisions that only exist in rules -- the tool
 * row staying one line, the code block wrapping, every reference naming a slot
 * that exists -- are asserted against the emitted string. That is the same
 * approach the surface and component layers use, and it keeps a token typo from
 * becoming a silently empty declaration.
 */

import { describe, expect, it } from "vitest";

import { ALL_TOKEN_SLOTS } from "../../tokens/index.js";

import { MESSAGE_CSS } from "./styles.js";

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

/** The token names the stylesheet references. */
function referencedTokens(css: string): Set<string> {
  const names = new Set<string>();

  for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
    const name = match[1];

    if (name !== undefined) names.add(name);
  }

  return names;
}

describe("message block styles", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(MESSAGE_CSS)) {
      expect(known.has(name)).toBe(true);
    }

    expect(MESSAGE_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(MESSAGE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("reads the code slots rather than the neutral family for fenced code", () => {
    const referenced = referencedTokens(MESSAGE_CSS);

    expect(referenced.has("--ui-code-fg")).toBe(true);
    expect(referenced.has("--ui-code-bg")).toBe(true);
    expect(referenced.has("--ui-code-border")).toBe(true);
    expect(referenced.has("--ui-code-selection")).toBe(true);
  });

  it("separates a user turn from an agent turn without a second type scale", () => {
    const agent = ruleOf(MESSAGE_CSS, ".hz-message-text");
    const user = ruleOf(MESSAGE_CSS, '.hz-message-text[data-role="user"]');

    // Both roles read at the body step; only placement and weight differ.
    expect(agent).toContain("font-size: var(--ui-font-size-3)");
    expect(agent).toContain("font-weight: var(--ui-font-weight-1)");
    expect(user).toContain("font-weight: var(--ui-font-weight-2)");
    expect(user).toContain("margin-inline-start: auto");
  });

  it("no longer carries tool-row rules of its own", () => {
    // The tool card owns its sheet now, so a rule for it here would be a second
    // source of truth that nothing renders. The one-line claim moved with it and
    // is asserted against that sheet in the card's own suite.
    expect(MESSAGE_CSS).not.toContain("hz-message-tool");
  });

  it("wraps fenced code instead of forcing horizontal scroll", () => {
    const pre = ruleOf(MESSAGE_CSS, ".hz-message-code__pre");

    expect(pre).toContain("white-space: pre-wrap");
    expect(pre).toContain("overflow-wrap: anywhere");
  });

  it("draws the compaction boundary as a heavier rule than a topic divider", () => {
    const boundary = ruleOf(MESSAGE_CSS, ".hz-message-boundary");

    // A fold removed content; a mark that receded like a topic name would
    // understate what happened above it.
    expect(boundary).toContain("border-block-start: 2px solid var(--ui-color-neutral-3)");
    expect(boundary).toContain("font-size: var(--ui-font-size-2)");
  });
});
