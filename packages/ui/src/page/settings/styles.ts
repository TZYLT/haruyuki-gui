/**
 * Styles for the composed settings page.
 *
 * ## Why this page has a stylesheet at all
 *
 * The three bodies it draws already ship their own rules. What no one of them
 * can own is the composition: which surface the three sit on, how they are
 * separated, and which of them owns the scrollbar. Those are the page's
 * decisions, so they live here rather than in any body.
 *
 * ## Why the settings body's own scroller is switched off
 *
 * The settings body was written to be the whole of a page body: it fills the
 * box and scrolls itself. On this page it is only the first of several
 * sections, so a second scroller inside the first would trap the recall and
 * hidden-record sections below a scrollbar the reader cannot leave. The
 * override is scoped to `.hz-settings-page`, so a host that mounts the body on
 * its own keeps the original behaviour.
 *
 * ## Why the same surface slot is painted
 *
 * The settings body paints `surface-1`, and the recall panel documents that it
 * is a page body rather than a card, which means it expects the page to supply
 * the surface. Painting the same slot here is what keeps the two recall
 * sections from sitting on a different colour than the settings sections above
 * them. No fallback is written into any value: a slot the theme fails to
 * provide should be visible, not approximately rendered.
 *
 * ## What is deliberately absent
 *
 * No elevation, no border radius and no shadow: this is a page, not a card.
 * The only separator is the hairline between sections, in the neutral family,
 * which is the same device the settings body uses between its own sections.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SETTINGS_PAGE_STYLE_ELEMENT_ID = "haruyuki-ui-page-settings";

/** The composition's rules. */
export const SETTINGS_PAGE_CSS = `
.hz-settings-page {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  /* Fills the surface body so the painted slot reaches the bottom edge even
     when the page is shorter than the window. */
  min-height: 100%;
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  background-color: var(--ui-color-surface-1);
}

/* One page, one scroller: the composed page scrolls, the section bodies do
   not. Scoped by the page class so a host mounting a body alone is unaffected. */
.hz-settings-page .hz-settings-main {
  height: auto;
  overflow-y: visible;
}

.hz-settings-page__section {
  box-sizing: border-box;
  padding: var(--ui-space-6);
  border-top: 1px solid var(--ui-color-neutral-3);
}
`;

/**
 * Install the token sheet and the composition sheet, once each.
 *
 * Called from the page's render. Repeating the call is one `getElementById`
 * after the first, which is cheaper than requiring every host to remember a
 * setup call -- and a host that forgot it would draw an unstyled page.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the composition rules
 */
export function ensureSettingsPageStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error(
      "ensureSettingsPageStyles needs a Document; none was passed and none is ambient",
    );
  }

  installTokens(target);

  const existing = target.getElementById(SETTINGS_PAGE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = SETTINGS_PAGE_STYLE_ELEMENT_ID;
  style.textContent = SETTINGS_PAGE_CSS;
  target.head.appendChild(style);

  return style;
}
