/**
 * Styles for the shared topic page body.
 *
 * Same mechanism as the divider next door: one stylesheet emitted as a string and
 * injected once behind a fixed id, because the package ships TypeScript source and
 * cannot depend on a CSS loader. Every colour, font size, space and radius names
 * an existing `--ui-*` slot, and no reference carries a fallback -- a fallback
 * turns "this slot does not exist" into "this renders roughly right", which is the
 * case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **The page owns no scroll.** `PageSurface` decides which layer scrolls, and
 *   this sheet adds no `overflow` declaration at all. A row that could not fit
 *   would otherwise grow a second axis inside the page and the reader would move
 *   one list while the page stayed still. Long ids and long topic titles wrap
 *   instead (`overflow-wrap: anywhere`).
 * - **A row is a reading unit, not a control.** The row itself has no hover fill
 *   and no click handler; the only actions are the real buttons inside it, so a
 *   press lands on something that does something.
 * - **Narrow windows stack the head.** The label, the title and the metadata sit
 *   on one line when there is room and on separate lines when there is not. No
 *   horizontal scrollbar is introduced at any width.
 *
 * The classes are prefixed `hz-topic-` rather than `ui-`: `hz-` keeps the page
 * layer out of the component layer's namespace, so "is this class styled?" stays
 * answerable from the class alone. The divider's own sheet keeps its
 * `hz-topic-divider` class and its own element id; the two sheets never collide.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const TOPIC_PAGE_STYLE_ELEMENT_ID = "haruyuki-ui-page-topic-body";

/**
 * The page body's rules.
 *
 * Layout only: gaps, wrapping, and the two type steps the page needs. The rows
 * inside the list are boxes with a hairline, not cards with a shadow, because a
 * shadow would lift every row off the reading surface the page is drawn on.
 */
export const TOPIC_PAGE_CSS = `
@keyframes hz-topic-page-enter {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.hz-topic-page {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  gap: var(--ui-space-4);
  width: 100%;
  max-width: 56rem;
  margin-inline: auto;
  min-width: var(--ui-space-0);
  padding: var(--ui-space-5) var(--ui-space-6) var(--ui-space-8);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-topic-modes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  box-sizing: border-box;
  gap: var(--ui-space-2);
  width: 100%;
  max-width: 56rem;
  margin-inline: auto;
  padding-inline: var(--ui-space-2);
}

.hz-topic-modes__hint {
  margin: var(--ui-space-0);
  flex-basis: 100%;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-topic-section {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
}

.hz-topic-section__title {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-topic-section__note {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-topic-list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
  min-width: var(--ui-space-0);
}

.hz-topic-row {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  margin: var(--ui-space-0);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background: var(--ui-color-surface-2);
  animation: hz-topic-page-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-topic-row__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

.hz-topic-row__title {
  font-weight: var(--ui-font-weight-3);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-topic-row__chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-1);
}

.hz-topic-row__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-3);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-topic-row__meta-item {
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.hz-topic-row__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

/* The row the reader last jumped from, so returning here still names it. */
.hz-topic-row[data-topic-jump-landed="true"] {
  border-color: var(--ui-color-accent-1);
}

.hz-topic-jump {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-topic-degradation {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

.hz-topic-degradation__reasons,
.hz-topic-degradation__unreadable {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding-inline-start: var(--ui-space-4);
  overflow-wrap: anywhere;
}

.hz-topic-show {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
  animation: hz-topic-page-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-topic-show__preview {
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  margin: var(--ui-space-0);
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-topic-show__bytes {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  font-variant-numeric: tabular-nums;
}

.hz-topic-mark {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

section.hz-topic-mark {
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background: var(--ui-color-surface-2);
}

.hz-topic-mark__field {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-topic-mark__label {
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-topic-mark__error {
  margin: var(--ui-space-0);
  color: var(--ui-color-danger-1);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-topic-mark__count {
  align-self: flex-end;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  font-variant-numeric: tabular-nums;
}

.hz-topic-mark__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

@media (prefers-reduced-motion: reduce) {
  .hz-topic-row,
  .hz-topic-show {
    animation: none;
  }
}

@media (max-width: 560px) {
  .hz-topic-page {
    padding: var(--ui-space-3) var(--ui-space-4) var(--ui-space-6);
  }

  .hz-topic-modes {
    padding-inline: var(--ui-space-0);
  }

  .hz-topic-row {
    padding: var(--ui-space-3);
  }

  .hz-topic-row__head {
    flex-direction: column;
    gap: var(--ui-space-1);
  }
}
`;

/**
 * Install the token sheet and this page's sheet, once each.
 *
 * The tokens are installed here rather than borrowed from another sheet: a host
 * may mount this page alone, and its rules name tokens directly, so a page without
 * them would render as unstyled text.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the page rules
 */
export function ensureTopicPageStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureTopicPageStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(TOPIC_PAGE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = TOPIC_PAGE_STYLE_ELEMENT_ID;
  style.textContent = TOPIC_PAGE_CSS;
  target.head.appendChild(style);

  return style;
}
