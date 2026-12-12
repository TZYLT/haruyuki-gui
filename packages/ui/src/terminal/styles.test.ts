// @vitest-environment jsdom
/**
 * The terminal panel's layout stylesheet.
 */

import { describe, expect, it } from "vitest";

import { TERMINAL_CSS, TERMINAL_STYLE_ELEMENT_ID, ensureTerminalStyles } from "./styles.js";

describe("terminal panel styles", () => {
  it("defines flex column layout with a flexible screen", () => {
    expect(TERMINAL_CSS).toContain(".ui-terminal");
    expect(TERMINAL_CSS).toContain("height: 100%");
    expect(TERMINAL_CSS).toContain(".ui-terminal-toolbar");
    expect(TERMINAL_CSS).toContain(".ui-terminal__notice");
    expect(TERMINAL_CSS).toContain(".ui-terminal__screen");
    expect(TERMINAL_CSS).toContain("flex: 1 1 0");
  });

  it("injects one style element and reuses it", () => {
    const first = ensureTerminalStyles(document);
    const second = ensureTerminalStyles(document);

    expect(first.id).toBe(TERMINAL_STYLE_ELEMENT_ID);
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${TERMINAL_STYLE_ELEMENT_ID}`)).toHaveLength(1);
  });
});
