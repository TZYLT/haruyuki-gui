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
  border-top: 1px solid var(--ui-color-border-subtle);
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
  grid-template-columns: minmax(9.5rem, 12.5rem) minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  color: var(--ui-color-neutral-1);
  background: var(--ui-color-surface-1);
}

.hz-settings-layout__nav {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  overflow: auto;
  padding: var(--ui-space-5) var(--ui-space-3);
  border-inline-end: 1px solid var(--ui-color-border-subtle);
  background: var(--ui-color-surface-2);
}

.hz-settings-layout__nav-title {
  display: block;
  margin: var(--ui-space-0) var(--ui-space-3) var(--ui-space-1);
  padding-bottom: var(--ui-space-2);
  border-bottom: 1px solid var(--ui-color-border-subtle);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  letter-spacing: var(--ui-font-letterSpacing-1);
  color: var(--ui-color-neutral-1);
}

.hz-settings-layout__nav section {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
}

.hz-settings-layout__nav section + section {
  padding-top: var(--ui-space-4);
  border-top: 1px solid var(--ui-color-border-subtle);
}

.hz-settings-layout__nav h2 {
  display: block;
  margin: var(--ui-space-0) var(--ui-space-3) var(--ui-space-1);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  letter-spacing: 0.06em;
  opacity: 0.78;
  text-transform: uppercase;
}

.hz-settings-layout__path {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-settings-layout__nav button {
  display: block;
  width: 100%;
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid transparent;
  border-radius: var(--ui-radius-2);
  color: var(--ui-color-neutral-1);
  background: transparent;
  font-family: inherit;
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  text-align: start;
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-settings-segmented__option:active {
  transform: scale(0.98);
}

.hz-settings-layout__nav button:hover {
  background: var(--ui-color-surface-hover);
}

.hz-settings-layout__nav button:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-settings-layout__nav button[aria-current="page"] {
  background: var(--ui-color-accent-3);
  color: var(--ui-color-accent-1);
  font-weight: var(--ui-font-weight-3);
}

.hz-settings-layout__scroll {
  min-width: 0;
  min-height: 0;
  overflow: auto;
}

.hz-settings-layout__content {
  max-width: 50rem;
  margin-inline: auto;
  padding: var(--ui-space-6) clamp(14px, 3cqi, 32px) var(--ui-space-9);
}

.hz-settings-layout__content > header {
  padding-bottom: var(--ui-space-4);
  margin-bottom: var(--ui-space-5);
  border-bottom: 1px solid var(--ui-color-border-subtle);
}

.hz-settings-layout__path {
  display: flex;
  gap: var(--ui-space-2);
  align-items: center;
}

.hz-settings-layout__content h1 {
  margin: var(--ui-space-1) var(--ui-space-0) var(--ui-space-0);
  font-size: var(--ui-font-size-5);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-1);
  letter-spacing: var(--ui-font-letterSpacing-1);
}

.hz-settings-layout__content h1:focus {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-settings-layout__subject {
  margin: var(--ui-space-1) var(--ui-space-0) var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  overflow-wrap: anywhere;
}

@keyframes hz-settings-enter {
  from {
    opacity: 0;
    transform: translateY(var(--ui-space-1));
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.hz-settings-layout__route {
  animation: hz-settings-enter var(--ui-motion-duration-2) var(--ui-motion-easing-3) both;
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
  margin-block: var(--ui-space-3);
  padding-top: var(--ui-space-3);
  border-top: 1px solid var(--ui-color-border-subtle);
}

.hz-settings-layout__provider-picker summary,
.hz-settings-layout__create-agent summary {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2);
  list-style: none;
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
  transition: background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-settings-layout__provider-picker summary::-webkit-details-marker,
.hz-settings-layout__create-agent summary::-webkit-details-marker {
  display: none;
}

.hz-settings-layout__provider-picker summary:hover,
.hz-settings-layout__create-agent summary:hover {
  background: var(--ui-color-surface-hover);
}

.hz-settings-layout__provider-picker summary:focus-visible,
.hz-settings-layout__create-agent summary:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-settings-disclosure-chevron {
  color: var(--ui-color-neutral-2);
  transform: rotate(-90deg);
  transition: transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

details[open] > summary .hz-settings-disclosure-chevron {
  color: var(--ui-color-neutral-1);
  transform: rotate(0deg);
}

.hz-settings-layout__provider-picker[open] > :not(summary),
.hz-settings-layout__create-agent[open] > :not(summary) {
  animation: hz-settings-enter var(--ui-motion-duration-2) var(--ui-motion-easing-3) both;
}

.hz-settings-layout__provider-picker label:has(input[type="search"]),
.hz-settings-layout__select {
  display: grid;
  max-width: 32rem;
  gap: var(--ui-space-2);
  margin-block: var(--ui-space-3);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
}

.hz-settings-layout__provider-picker input[type="search"],
.hz-settings-layout__select select {
  min-width: 0;
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: inherit;
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-layout__provider-picker input[type="search"]:focus-visible,
.hz-settings-layout__select select:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-settings-layout__provider-picker > ul {
  max-height: min(46vh, 24rem);
  overflow: auto;
}

.hz-settings-display {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-5);
}

.hz-settings-display__card {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  padding: var(--ui-space-5);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background: var(--ui-color-surface-2);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
}

.hz-settings-display__section-title {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-1);
}

.hz-settings-display__rows {
  display: flex;
  flex-direction: column;
}

.hz-settings-display__row {
  display: grid;
  grid-template-columns: minmax(var(--ui-space-0), 9rem) minmax(var(--ui-space-0), 1fr);
  gap: var(--ui-space-4);
  align-items: center;
  min-width: var(--ui-space-0);
  padding-block: var(--ui-space-3);
}

.hz-settings-display__row:first-child {
  padding-top: var(--ui-space-0);
}

.hz-settings-display__row:last-child {
  padding-bottom: var(--ui-space-0);
}

.hz-settings-display__row + .hz-settings-display__row {
  border-top: 1px solid var(--ui-color-border-subtle);
}

.hz-settings-display__label {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  justify-self: start;
  gap: var(--ui-space-1);
  padding: var(--ui-space-1);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
}

.hz-settings-segmented__option {
  padding: var(--ui-space-1) var(--ui-space-3);
  border: 1px solid transparent;
  border-radius: var(--ui-radius-1);
  background: transparent;
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-settings-segmented__option:active {
  transform: scale(0.98);
}

.hz-settings-segmented__option:hover {
  background: var(--ui-color-surface-hover);
  color: var(--ui-color-neutral-1);
}

.hz-settings-segmented__option[aria-pressed="true"] {
  background: var(--ui-color-accent-3);
  color: var(--ui-color-accent-1);
  font-weight: var(--ui-font-weight-3);
}

.hz-settings-segmented__option:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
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
    gap: var(--ui-space-1) var(--ui-space-3);
    overflow: visible;
    padding: var(--ui-space-2) var(--ui-space-3);
    border-inline-end: 0;
    border-block-end: 1px solid var(--ui-color-border-subtle);
  }

  /* The page heading and the breadcrumb already name this page and the group;
     the strip's title would take a whole line from the controls. */
  .hz-settings-layout__nav-title {
    display: none;
  }

  .hz-settings-layout__nav section {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    gap: var(--ui-space-1);
  }

  .hz-settings-layout__nav section + section {
    padding-top: var(--ui-space-0);
    border-top: 0;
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
    padding-inline: var(--ui-space-3);
  }

  .hz-settings-layout__content {
    max-width: none;
    padding: var(--ui-space-4) var(--ui-space-3) var(--ui-space-7);
  }

  .hz-settings-display__row {
    grid-template-columns: minmax(var(--ui-space-0), 1fr);
    gap: var(--ui-space-2);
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
