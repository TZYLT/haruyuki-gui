/**
 * Styles for the queued line.
 *
 * One stylesheet emitted as a string and injected once behind a fixed id, the
 * same mechanism as the composer and the approval bar: this package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, font size
 * and space names an existing `--ui-*` slot, and no reference carries a fallback
 * -- a fallback turns "this slot does not exist" into "this renders roughly
 * right", which is the case the token system exists to surface.
 *
 * The line is deliberately the quietest thing in the footer. It reports a fact
 * the reader did not have before -- how many turns are waiting -- and it sits
 * beside a box they are about to use again, so it must not compete with the
 * composer, the approval bars, or the turn's own text. Secondary ink, the small
 * size step and the tight line height are the whole treatment; there is no
 * frame, no fill and no status colour, because "three waiting" is not an alarm.
 *
 * The class is prefixed `hz-queued-line`. `hz-` keeps the page layer out of the
 * component layer's `ui-` namespace, and the second word keeps it apart from
 * `hz-composer__hint`, which is the other small grey line in this footer: the
 * two have different lifetimes (a notice disappears when the timer runs out, a
 * queue drains when the engine starts the turn) and one class for both would
 * make "which rule moved this text?" unanswerable.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const QUEUED_LINE_STYLE_ELEMENT_ID = "haruyuki-ui-page-queued-line";

/** The queued line's rules. */
export const QUEUED_LINE_CSS = `
.hz-queued-line {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}
`;

/**
 * Inject the queued line's rules once per document.
 *
 * @param doc the document to write into; the ambient one when omitted
 * @returns the style element, whether it was just created or already there
 */
export function ensureQueuedLineStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureQueuedLineStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(QUEUED_LINE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = QUEUED_LINE_STYLE_ELEMENT_ID;
  style.textContent = QUEUED_LINE_CSS;
  target.head.appendChild(style);

  return style;
}
