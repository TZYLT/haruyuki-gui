/** @vitest-environment jsdom */
/**
 * The panel shell's page box, asserted from its stylesheets.
 *
 * jsdom performs no layout, so nothing here can measure the page area. What can
 * be asserted is the contract the two sheets make: the page's mount point is a
 * filled box with a definite height and `min-height: 0`, the shell root that
 * holds it adds no scroll area, and neither sheet removes a focus ring. Those
 * are the failures a screenshot does not catch either -- a page collapsed to its
 * content, a second scrollbar beside the page's own, and a control that takes
 * focus with no visible position.
 *
 * Why the frame stylesheet is read from disk here
 *   The renderer package may not import a Node builtin, and under this test run
 *   a CSS import (even `?raw`) resolves to the empty string, so the assertions
 *   on the frame sheet live next to the shell that loads it. This file reads
 *   the same text the webview build inlines. The sheet is shared with the
 *   desktop shell; the desktop entry is not part of this package, so one test
 *   of the shared rules is enough and the panel is the shell under test here.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SHELL_STYLESHEET = path.join(import.meta.dirname, "..", "shell.css");
const FRAME_STYLESHEET = path.join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "packages",
  "ui",
  "src",
  "frame",
  "styles.css",
);

/** One rule of a flat stylesheet: its selector and its declarations. */
interface Rule {
  readonly selector: string;
  readonly body: string;
}

/** @param file an absolute path @returns the file's text */
function read(file: string): string {
  return readFileSync(file, "utf8");
}

/**
 * Split a stylesheet into its rules.
 *
 * Both sheets are flat -- no at-rules and no nested blocks -- so a brace scan is
 * an honest parser here. Comments go first, so a brace in prose cannot close a
 * rule early.
 *
 * @param css the stylesheet text
 * @returns its rules in file order, whitespace-collapsed
 */
function rulesOf(css: string): Rule[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];

  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selector: (match[1] ?? "").replace(/\s+/g, " ").trim(),
      body: (match[2] ?? "").replace(/\s+/g, " ").trim(),
    });
  }

  return rules;
}

/**
 * Read one rule's declarations.
 *
 * @param file the stylesheet
 * @param selector the rule's selector, matched exactly
 * @returns its declarations
 */
function bodyOf(file: string, selector: string): string {
  const rule = rulesOf(read(file)).find((item) => item.selector === selector);

  if (rule === undefined) throw new Error(`${path.basename(file)} has no ${selector} rule`);

  return rule.body;
}

describe("the panel shell's page box", () => {
  it("fills the panel with a box the page cannot stretch", () => {
    const body = bodyOf(FRAME_STYLESHEET, ".hz-page-host");

    expect(body).toContain("height: 100%");
    expect(body).toContain("min-height: 0");
    // A scroll declaration here would be a second scroll area beside the one
    // the page's own surface owns; `height: 100%` is what makes the box
    // definite, and `min-height: 0` is what stops a long page from growing it.
    expect(body).not.toMatch(/\boverflow/);

    // One rule owns the box: a second one could reintroduce the growth the
    // first prevents.
    const pageRules = rulesOf(read(FRAME_STYLESHEET)).filter((rule) =>
      rule.selector.includes(".hz-page-host"),
    );

    expect(pageRules).toHaveLength(1);
  });

  it("gives the shell root a definite height and adds no scroll area", () => {
    const root = bodyOf(SHELL_STYLESHEET, "#root");

    expect(root).toContain("height: 100%");
    expect(root).toContain("min-height: 0");

    // Every rule in the shell sheet, not only the root: a scroll rule anywhere
    // in this document would sit beside the page's body as a second axis.
    for (const rule of rulesOf(read(SHELL_STYLESHEET))) {
      expect(rule.body, rule.selector).not.toMatch(/\boverflow(?:-[xy])?:\s*(?:auto|scroll)\b/);
    }
  });

  it("keeps the frame's page path free of a scroll container", () => {
    for (const selector of [".hz-frame", ".hz-frame__stack", ".hz-frame__dock", ".hz-page-host"]) {
      expect(bodyOf(FRAME_STYLESHEET, selector), selector).not.toMatch(
        /\boverflow(?:-[xy])?:\s*(?:auto|scroll)\b/,
      );
    }
  });

  it("removes no focus ring in the frame sheet and keeps one for the tabs", () => {
    const css = read(FRAME_STYLESHEET);

    // `outline: none` on a descendant would leave a control that takes focus
    // with no visible position anywhere on the frame. The positive half is
    // asserted too: an empty sheet would pass the negative.
    expect(css).not.toMatch(/outline\s*:\s*(?:none|0)\b/);
    expect(css).toMatch(
      /\.hz-tab(?:__close)?:focus-visible\s*\{[^}]*outline:\s*2px solid currentColor/,
    );
  });
});
