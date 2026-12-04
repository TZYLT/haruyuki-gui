/**
 * Styles for the composed settings page.
 *
 * ## Why this page has a stylesheet at all
 *
 * The bodies it draws already ship their own rules. What no one of them can own
 * is the composition: which surface the page sits on, how the routes are
 * separated, and which of them owns the scrollbar. Those are the page's
 * decisions, so they live here rather than in any body.
 *
 * ## One scroll region, whatever the panel shape
 *
 * The grouped layout owns the one scroll region and the delivered bodies switch
 * their own scrollers off inside it (`.hz-settings-layout__scroll`). A body
 * mounted on its own keeps its original behaviour. The narrow arrangement, which
 * the container query below selects for an editor panel, turns the navigation
 * column into a wrapping strip with no scroller of its own, so the content stays
 * the only region that scrolls.
 *
 * ## Why the same surface slot is painted
 *
 * The delivered bodies paint `surface-1`, and the recall panel documents that it
 * is a page body rather than a card, which means it expects the page to supply
 * the surface. Painting the same slot here is what keeps every route on the same
 * colour. No fallback is written into any value: a slot the theme fails to
 * provide should be visible, not approximately rendered.
 *
 * ## What is deliberately absent
 *
 * No elevation, no border radius and no shadow: this is a page, not a card. The
 * only separator between routes is the hairline the layout draws, in the neutral
 * family, which is the same device the delivered bodies use between sections.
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
.hz-settings-page .hz-settings-main,
.hz-settings-layout__content .hz-settings-main {
  height: auto;
  overflow-y: visible;
}

.hz-settings-page__section {
  box-sizing: border-box;
  padding: var(--ui-space-6);
  border-top: 1px solid var(--ui-color-neutral-3);
}

/* The container exists so the layout can query the space it is drawn in: a dock
   panel, a workbench tab and an editor panel all give it different widths while
   the window width stays the same. */
.hz-settings-layout-container {
  container-type: inline-size;
  box-sizing: border-box;
  height: 100%;
  min-height: 0;
}

.hz-settings-layout {
  display: grid;
  grid-template-columns: minmax(8rem, 11rem) minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  color: var(--ui-color-neutral-1);
  background: var(--ui-color-surface-1);
}

.hz-settings-layout__nav {
  display: flex;
  flex-direction: column;
  gap: 18px;
  overflow: auto;
  padding: 18px 10px;
  border-inline-end: 1px solid var(--ui-color-neutral-3);
  background: var(--ui-color-surface-2);
}

.hz-settings-layout__nav-title,
.hz-settings-layout__nav h2 {
  display: block;
  margin: 0 8px 4px;
}

.hz-settings-layout__nav h2,
.hz-settings-layout__path {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: 600;
}

.hz-settings-layout__nav button {
  display: block;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-1);
  color: inherit;
  background: transparent;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.hz-settings-layout__nav button:hover,
.hz-settings-layout__nav button[aria-current="page"] {
  background: var(--ui-color-surface-3);
}

.hz-settings-layout__nav button[aria-current="page"] {
  border-inline-start-color: var(--ui-color-accent-1);
  font-weight: 600;
}

.hz-settings-layout__scroll {
  min-width: 0;
  min-height: 0;
  overflow: auto;
}

.hz-settings-layout__content {
  max-width: 50rem;
  margin-inline: auto;
  padding: 22px clamp(14px, 3cqi, 32px) 32px;
}

.hz-settings-layout__path {
  display: flex;
  gap: 8px;
  align-items: center;
}

.hz-settings-layout__content h1 {
  margin: 5px 0 16px;
  font-size: var(--ui-font-size-5);
}

.hz-settings-layout__content h1:focus {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-settings-layout__subject {
  margin: -8px 0 16px;
  color: var(--ui-color-neutral-2);
  overflow-wrap: anywhere;
}

.hz-settings-layout__empty {
  margin: 0;
  color: var(--ui-color-neutral-2);
}

.hz-settings-layout__content .hz-settings-main {
  height: auto;
  overflow: visible;
  padding: 0;
  background: transparent;
}

.hz-settings-layout__content .hz-settings-page__section {
  padding: 0;
  border: 0;
}

.hz-settings-layout__provider-picker,
.hz-settings-layout__create-agent {
  margin-block: 12px;
}

.hz-settings-layout__provider-picker summary,
.hz-settings-layout__create-agent summary {
  padding-block: 7px;
  font-weight: 600;
  cursor: pointer;
}

.hz-settings-layout__provider-picker label:has(input[type="search"]),
.hz-settings-layout__select {
  display: grid;
  max-width: 32rem;
  gap: 5px;
  margin-block: 8px;
}

.hz-settings-layout__provider-picker input[type="search"],
.hz-settings-layout__select select {
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-1);
  background: var(--ui-color-surface-1);
  color: inherit;
  font: inherit;
}

.hz-settings-layout__provider-picker > ul {
  max-height: min(46vh, 24rem);
  overflow: auto;
}

/* A narrow panel cannot afford a navigation column: the two-column grid would
   leave the content a few characters wide. Below the width the column stops
   being usable the navigation becomes a wrapping strip above the content, with
   no scroller of its own, and the content stays the page's one scroll region. */
@container (max-width: 40rem) {
  .hz-settings-layout {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }

  .hz-settings-layout__nav {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    overflow: visible;
    padding: 8px 10px;
    border-inline-end: 0;
    border-block-end: 1px solid var(--ui-color-neutral-3);
  }

  /* The page heading and the breadcrumb already name this page and the group;
     the strip's title would take a whole line from the controls. */
  .hz-settings-layout__nav-title {
    display: none;
  }

  .hz-settings-layout__nav section {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  /* The group names stay in the accessibility tree through the section label. */
  .hz-settings-layout__nav h2 {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .hz-settings-layout__nav button {
    width: auto;
    padding-inline: 8px;
  }

  .hz-settings-layout__content {
    max-width: none;
    padding: 14px 12px 24px;
  }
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
