/**
 * Idempotent document style injection shared by the component stylesheet.
 */

import { installTokens } from "../tokens/index.js";

/**
 * Install the token sheet and a stylesheet string into `doc` once each.
 */
export function injectComponentStyleSheet(
  styleId: string,
  css: string,
  doc?: Document,
): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(styleId);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = styleId;
  style.textContent = css;
  target.head.appendChild(style);

  return style;
}
