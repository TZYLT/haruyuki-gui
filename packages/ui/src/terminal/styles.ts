/**
 * Styles for the terminal panel.
 *
 * One stylesheet emitted as a string and injected once behind a fixed id,
 * because the package ships TypeScript source and cannot depend on a CSS loader.
 */

/** Marks the style element these rules live in, so injection stays idempotent. */
export const TERMINAL_STYLE_ELEMENT_ID = "haruyuki-ui-terminal";

/** The terminal panel's layout rules so xterm fills its container height. */
export const TERMINAL_CSS = `
.ui-terminal {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.ui-terminal-toolbar,
.ui-terminal__notice {
  flex: 0 0 auto;
}

.ui-terminal__screen {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  overflow: hidden;
}
`;

/**
 * Install the terminal layout stylesheet, once per document.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the terminal's rules
 */
export function ensureTerminalStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureTerminalStyles needs a Document; none was passed and none is ambient");
  }

  const existing = target.getElementById(TERMINAL_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = TERMINAL_STYLE_ELEMENT_ID;
  style.textContent = TERMINAL_CSS;
  target.head.appendChild(style);

  return style;
}
